import {
  plannedEventOccurrences,
  type PlannedEventOccurrence,
  addDays,
  daysBetween,
  accountLiquidityForecast,
  addMonths,
  changeBp,
  freeUntilBoundary,
  freeUntilPayday,
  emergencyCoverage,
  investableAmount,
  PARAM_SCHEMAS,
  type InvestableAmount,
  dailyBudget,
  heuteWindow,
  lastDayOfMonth,
  balanceForecast,
  monthOf,
  netWorthDays,
  netWorthParts,
  netWorthSides,
  PriceUnavailableError,
  ExchangeRateUnavailableError,
  nextPayday,
  paceForecastCurve,
  paceSources,
  paceModel,
  paymentCoverage,
  overspentEnvelopes,
  summarizeMonth,
  type BudgetMonth,
  type FreeUntilPayday,
  type LeadBoundary,
  type HeutePeriod,
  type LowPoint,
  type NetWorthParts,
  type PaceModel,
  type PaceSpending,
  type Payday,
} from '@budget/domain';
import { and, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import {
  booking,
  bookingSplit,
  contact,
  expectedOccurrence,
  INCOME_TYPES,
  payee,
  rule,
  SYSTEM_PAYEE_IDS,
} from '../schema';
import { budget as readBudget } from './queries';
import { queryBookings } from './ledger-queries';
import { cashSeries, netWorthAsOf, netWorthValuationAsOf } from './portfolio';
import { isLiquidityAccount } from './liquidity-account';
import {
  forecastInputs,
  healthBudgetInputs,
  loadFacts,
  scheduled,
  type RuleFacts,
} from './rule-inputs';
import { readInboxCount } from './inbox';
import { financeCheck, type FinanceCheck } from './rules';
import { MissingFxRateError } from './errors';
import type { Executor } from './types';
import { overviewData } from './report-ledger';
import { monthResultRead } from './month-reports';
import { wholePicture } from './whole-picture';
import { listGoals } from './goals';
import { accountReminders } from './account-reminders';

/**
 * The read model of Heute (concept §7.1, SPEC §3): one call, every figure from the domain
 * (`freeUntilPayday`, `paceModel`, `liquidityForecast`, `financeCheck`, `netWorthAsOf`). It only
 * reads. Occurrences come from the payment schedule (as for rule R07) and their status from the
 * stored occurrences; a past occurrence without a stored row counts as settled.
 */

type OccurrenceStatus = 'expected' | 'received' | 'deviating' | 'missed';

export interface HeuteOccurrence {
  /** `null` until the occurrence was materialised (`POST /api/expected/refresh`). */
  occurrenceId: string | null;
  paymentId: string;
  name: string;
  kind: 'outflow' | 'inflow';
  dueDate: string;
  status: OccurrenceStatus;
  /** Signed cents in EUR. */
  amountCents: number;
  accountId: string | null;
  accountName: string | null;
  contactName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  categoryClass: string | null;
  /** Outflow: the envelope holds enough for it ("Rücklage voll"); inflow or no envelope: `null`. */
  covered: boolean | null;
}

export interface HeutePinned {
  id: string;
  name: string;
  icon: string | null;
  class: string | null;
  /** Verfügbar. */
  availableCents: number;
  assignedCents: number;
  /** Carry plus assigned: what the envelope may spend this month. */
  budgetedCents: number;
  /** Positive spending (refunds net). */
  spentCents: number;
  /** Where spending stands if it followed the month evenly: `budgetedCents` × day / days. */
  paceMarkCents: number;
  overspentCents: number;
}

export interface NextStep {
  kind: 'overspent' | 'uncategorized';
  urgent: boolean;
  categoryId: string | null;
  categoryName: string | null;
  /** Overspent: the amount to cover. Uncategorised: the summed amounts of the bookings. */
  cents: number;
  /** Overspent: 1. Uncategorised: the number of bookings. */
  count: number;
}

export interface HeuteLastBooking {
  transferId: string | null;
  transferAccountName: string | null;
  id: string;
  date: string;
  payeeName: string | null;
  /** `null` for a split booking. */
  categoryName: string | null;
  categoryClass: string | null;
  memo: string | null;
  amountCents: number;
  status: string;
  accountName: string;
}

export interface HeuteUnavailable {
  unavailable: { reason: 'missing_price' | 'missing_fx'; message: string; asOf: string };
}

/** Only missing valuation inputs are isolated; unrelated failures remain errors. */
export function availableSection<T>(read: () => T): T | HeuteUnavailable {
  try {
    return read();
  } catch (error) {
    if (error instanceof PriceUnavailableError)
      return {
        unavailable: {
          reason: 'missing_price',
          asOf: error.asOf,
          message: `Ein benötigter Wertpapierkurs fehlt bis einschließlich ${error.asOf}.`,
        },
      };
    if (error instanceof MissingFxRateError || error instanceof ExchangeRateUnavailableError)
      return {
        unavailable: {
          reason: 'missing_fx',
          asOf: error.asOf,
          message: `Für ${error.currency} fehlt ein benötigter Wechselkurs bis einschließlich ${error.asOf}.`,
        },
      };
    throw error;
  }
}

export interface Heute {
  accountLiquidity: ReturnType<typeof accountLiquidityForecast> | null;
  monthResult: ReturnType<typeof monthResultRead>;
  budgetAnswer: {
    spentCents: number;
    plannedCents: number;
    remainingCents: number;
    day: number;
    daysInMonth: number;
  };
  nearestGoal: { id: string; name: string; savedCents: number; remainingCents: number } | null;
  stand: {
    today: string;
    month: string;
    period: HeutePeriod;
    from: string;
    to: string;
    payday: Payday & { daysToPayday: number };
    /** Sum of the budget accounts. */
    budgetBalanceCents: number;
  };
  /**
   * Lead variant and horizon. Period `payday`: "Frei bis Gehalt" until the payday. Period `month`:
   * "Frei bis Monatsende" until the last day of the current month (Stand heute, whatever month
   * the chart shows). `lead.daysToPayday` always stays the days to the payday.
   */
  leadBoundary: LeadBoundary & { daysToBoundary: number };
  lead: FreeUntilPayday;
  dailyBudget: ReturnType<typeof dailyBudget>;
  balance: {
    /** End-of-day balance of the budget accounts from the window start up to today. */
    actual: { day: string; balanceCents: number }[];
    /** From today (the start balance) to the end of the window; empty for a past month. */
    forecast: {
      day: string;
      balanceCents: number;
      variableCents: number;
      items: { cents: number; label?: string }[];
    }[];
    /** The salary on the payday when it falls into the forecast window. */
    salary: { day: string; cents: number } | null;
    low: LowPoint | null;
  };
  pace: PaceModel & {
    forecast: number[];
    previousMonth: string;
    income: number[];
    /** The bookings behind the Pace line; absent in responses saved before this field. */
    bookings?: PaceBooking[];
  };
  pinned: HeutePinned[];
  upcoming14: HeuteOccurrence[];
  upcomingEvents: PlannedEventOccurrence[];
  accountReminders: ReturnType<typeof accountReminders>;
  financeCheck:
    | {
        counts: FinanceCheck['counts'];
        keyRules: FinanceCheck['keyRules'];
        actionRules: FinanceCheck['actionRules'];
      }
    | HeuteUnavailable;
  netWorth:
    | (NetWorthParts & {
        assetsCents: number;
        liabilitiesCents: number;
        monthChange:
          | { deltaCents: number; investmentsInCents: number; marketCents: number }
          | HeuteUnavailable;
        asOf: string;
        previousMonthEndCents: number | null;
        yearAgoCents: number | null;
        yearAgoDay: string;
        yearDeltaCents: number | null;
        deltaCents: number | null;
        /** Change against the previous month end in basis points; `null` from 0. */
        deltaBp: number | null;
        /** The 11 previous month ends and today, oldest first. */
        series: {
          day: string;
          cents: number | null;
          unavailable?: HeuteUnavailable['unavailable'];
        }[];
      })
    | HeuteUnavailable;
  attention: {
    inboxCount: number;
    pendingCount: number;
    pendingBefore: string;
    /** An open loan lacks its installment or interest rate; the owner enters them. */
    loanTermsMissing: boolean;
  };
  lastBookings: HeuteLastBooking[];
  nextSteps: { items: NextStep[]; count: number };
}

export interface HeuteQuery {
  today: string;
  period?: HeutePeriod;
  /** `YYYY-MM`; default the month of today. */
  month?: string;
}

const UPCOMING_DAYS = 14;
const OPEN_LOOKBACK_DAYS = 31;

const roundDiv = (a: number, b: number): number => Math.floor((2 * a + b) / (2 * b));
const earliest = (a: string, b: string): string => (a < b ? a : b);
const latest = (a: string, b: string): string => (a > b ? a : b);

/** Scheduled occurrences of the budget accounts in `from..to` with their status and labels. */
export function occurrencesBetween(
  db: Executor,
  f: RuleFacts,
  from: string,
  to: string,
  today: string,
  budget: BudgetMonth | undefined,
): HeuteOccurrence[] {
  const stored = new Map(
    db
      .select()
      .from(expectedOccurrence)
      .where(
        and(
          isNull(expectedOccurrence.deletedAt),
          gte(expectedOccurrence.dueDate, from),
          lte(expectedOccurrence.dueDate, to),
        ),
      )
      .all()
      .map((o) => [`${o.expectedPaymentId}|${o.dueDate}`, o]),
  );
  const accounts = new Map(f.accounts.map((a) => [a.id, a.name]));
  const contacts = new Map(
    db
      .select()
      .from(contact)
      .all()
      .map((c) => [c.id, c.name]),
  );
  return scheduled(f, from, to, today, { keepMissed: true })
    .filter((o) => o.onBudget)
    .map((o): HeuteOccurrence => {
      const row = stored.get(`${o.payment.id}|${o.dueDate}`);
      const envelope = o.category ? budget?.envelopes[o.category.id] : undefined;
      return {
        occurrenceId: row?.id ?? null,
        paymentId: o.payment.id,
        name: o.payment.name,
        kind: o.payment.kind,
        dueDate: o.dueDate,
        // `scheduled` leaves skipped (gestrichen) occurrences out, so a stored row never is one.
        status:
          typeof f.planMarks.get(`${o.payment.id}|${o.dueDate}`) === 'object' && !row?.bookingId
            ? // Already booked, the link is missing: neither open nor missed (#1456).
              'received'
            : row && row.status !== 'skipped'
              ? row.status
              : o.dueDate >= today
                ? 'expected'
                : 'received',
        amountCents: o.cents,
        accountId: o.payment.accountId,
        accountName: o.payment.accountId ? (accounts.get(o.payment.accountId) ?? null) : null,
        contactName: o.payment.contactId ? (contacts.get(o.payment.contactId) ?? null) : null,
        categoryId: o.category?.id ?? null,
        categoryName: o.category?.name ?? null,
        categoryClass: o.category?.class ?? null,
        covered:
          o.payment.kind === 'outflow' && envelope ? envelope.availableCents >= -o.cents : null,
      };
    })
    .sort(
      (a, b) =>
        a.dueDate.localeCompare(b.dueDate) ||
        a.name.localeCompare(b.name) ||
        a.paymentId.localeCompare(b.paymentId),
    );
}

/**
 * Heute attention: the shared overspent envelopes of the month (largest first) and
 * uncategorised bookings on budget accounts. The UI keeps overspending out of Next steps.
 */
export function nextSteps(
  db: Executor,
  today: string,
  facts: RuleFacts = loadFacts(db, today),
): Heute['nextSteps'] {
  const month = facts.budgetByMonth.get(monthOf(today));
  const items: NextStep[] = [];
  for (const e of overspentEnvelopes({
    envelopes: month ? summarizeMonth(month, facts.categories).envelopes : [],
  })) {
    const c = facts.categories.find((c) => c.id === e.categoryId)!;
    items.push({
      kind: 'overspent',
      urgent: true,
      categoryId: c.id,
      categoryName: c.name,
      cents: -e.availableCents,
      count: 1,
    });
  }
  items.sort(
    (a, b) => b.cents - a.cents || (a.categoryName ?? '').localeCompare(b.categoryName ?? ''),
  );

  const onBudget = new Set(facts.accounts.filter((a) => a.onBudget).map((a) => a.id));
  const uncategorized = db
    .select({ cents: bookingSplit.amountCents, accountId: booking.accountId })
    .from(bookingSplit)
    .innerJoin(booking, eq(booking.id, bookingSplit.bookingId))
    .where(
      and(
        isNull(booking.deletedAt),
        isNull(booking.transferId),
        isNull(bookingSplit.transferId),
        isNull(bookingSplit.categoryId),
        isNull(bookingSplit.incomeTypeId),
        lte(booking.date, today),
      ),
    )
    .all()
    .filter((s) => onBudget.has(s.accountId));
  if (uncategorized.length > 0)
    items.push({
      kind: 'uncategorized',
      urgent: false,
      categoryId: null,
      categoryName: null,
      cents: uncategorized.reduce((a, s) => a + s.cents, 0),
      count: uncategorized.length,
    });
  return { items, count: items.reduce((a, i) => a + i.count, 0) };
}

/** The ledger splits that make up the Pace line: Bedarf and Wunsch outflows of budget accounts. */
function paceSpendingSplits(facts: RuleFacts) {
  const categories = new Map(facts.categories.map((c) => [c.id, c]));
  const budgetSet = new Set(
    facts.accounts.filter((a) => a.onBudget && a.role === 'budget').map((a) => a.id),
  );
  return facts.ledgerSplits.filter((s) => {
    const c = s.categoryId ? categories.get(s.categoryId) : undefined;
    return (
      !Object.values(SYSTEM_PAYEE_IDS).some((p) => p.id === s.payeeId) &&
      (c?.class === 'need' || c?.class === 'want') &&
      budgetSet.has(s.accountId) &&
      !(
        s.transferAccountId != null &&
        facts.accounts.some((a) => a.id === s.transferAccountId && a.onBudget)
      ) &&
      s.date >= (facts.accounts.find((a) => a.id === s.accountId)?.openingDate ?? '')
    );
  });
}

/** One row of the Pace booking list; the amounts add up to `figures.spentCents`. */
export interface PaceBooking {
  bookingId: string | null;
  day: string;
  name: string;
  categoryName: string | null;
  /** Positive = spending, negative = refund. */
  cents: number;
}

/** Bookings behind the Pace line of `month` up to `today`, newest first. */
export function paceBookings(
  db: Executor,
  facts: RuleFacts,
  month: string,
  today: string,
): PaceBooking[] {
  const splits = paceSpendingSplits(facts).filter(
    (s) => monthOf(s.date) === month && s.date <= today,
  );
  const ids = [...new Set(splits.flatMap((s) => (s.bookingId ? [s.bookingId] : [])))];
  const names = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 500) {
    for (const row of db
      .select({ id: booking.id, memo: booking.memo, payee: payee.name })
      .from(booking)
      .leftJoin(payee, eq(payee.id, booking.payeeId))
      .where(inArray(booking.id, ids.slice(i, i + 500)))
      .all())
      names.set(row.id, row.payee ?? row.memo ?? '');
  }
  const categories = new Map(facts.categories.map((c) => [c.id, c.name]));
  return splits
    .map((s) => ({
      bookingId: s.bookingId ?? null,
      day: s.date,
      name: (s.bookingId ? names.get(s.bookingId) : undefined) || 'Buchung',
      categoryName: (s.categoryId && categories.get(s.categoryId)) || null,
      cents: -s.amountCents,
    }))
    .sort((a, b) => b.day.localeCompare(a.day) || b.cents - a.cents);
}

/**
 * Pace of Bedarf and Wunsch for one month (Heute and the Monats-One-Pager): the plan is what was
 * assigned to those categories, fixed costs fall on their due day, spending comes from the
 * ledger. `occurrences` are the scheduled occurrences that cover the month.
 */
export function paceOfMonth(
  facts: RuleFacts,
  month: string,
  today: string,
  occurrences: HeuteOccurrence[],
): Heute['pace'] {
  const categories = new Map(facts.categories.map((c) => [c.id, c]));
  const monthBudget = facts.budgetByMonth.get(month);
  const paceCategory = (id: string | null) => {
    const c = id ? categories.get(id) : undefined;
    return c?.class === 'need' || c?.class === 'want';
  };
  const spendingSplits = paceSpendingSplits(facts);
  const spending: PaceSpending[] = spendingSplits.map((s) => ({
    day: s.date,
    cents: -s.amountCents,
  }));
  const actualOf = (id: string) =>
    spendingSplits
      .filter((s) => s.categoryId === id && monthOf(s.date) === month && s.date <= today)
      .reduce((sum, s) => sum - s.amountCents, 0);
  const plannedOf = (id: string) => {
    const assigned = monthBudget?.envelopes[id]?.assignedCents ?? 0;
    const target = facts.targets
      .filter((t) => t.categoryId === id && t.validFrom <= month)
      .sort((a, b) => b.validFrom.localeCompare(a.validFrom))[0];
    return assigned > 0
      ? assigned
      : Math.max(
          0,
          target?.kind === 'monthly' && target.everyMonths === 1 ? target.amountCents : 0,
        );
  };
  const { fixed, fixedSpentCents, limitCents } = paceSources(
    month,
    today,
    facts.categories
      .filter((c) => paceCategory(c.id))
      .map((c) => ({
        kind: c.kind,
        planCents: plannedOf(c.id),
        actualCents: actualOf(c.id),
        dueDay:
          facts.targets
            .filter((t) => t.categoryId === c.id && t.validFrom <= month)
            .sort((a, b) => b.validFrom.localeCompare(a.validFrom))[0]?.dueDay ?? null,
        scheduled: occurrences
          .filter(
            (o) =>
              o.kind === 'outflow' &&
              monthOf(o.dueDate) === month &&
              o.categoryId === c.id &&
              o.status !== 'missed',
          )
          .map((o) => ({
            day: o.dueDate,
            cents: -o.amountCents,
            settled: o.status === 'received' || o.status === 'deviating',
          })),
      })),
  );
  const model = paceModel({
    month,
    today,
    limitCents,
    fixedSpentCents,
    fixed,
    spending: spending.filter((s) => monthOf(s.day) === month),
    previousSpending: spending.filter((s) => monthOf(s.day) === addMonths(month, -1)),
  });
  const incomes = overviewData(facts.db).splits.filter(
    (s) =>
      s.kind === 'income' &&
      s.incomeGroup === 'household' &&
      monthOf(s.date) === month &&
      s.date <= today,
  );
  return {
    ...model,
    income: model.actual.map((_, day) =>
      incomes
        .filter((s) => Number(s.date.slice(8)) <= day)
        .reduce((sum, s) => sum + s.amountCents, 0),
    ),
    forecast: paceForecastCurve(model, fixed),
    previousMonth: addMonths(month, -1),
    bookings: paceBookings(facts.db, facts, month, today),
  };
}

function liquidityPlanningInputs(
  facts: RuleFacts,
  today: string,
  valuation = netWorthValuationAsOf(facts.db, today),
) {
  const byAccount = Object.fromEntries(
    facts.accounts
      .filter((a) => isLiquidityAccount(a, today))
      .map(({ id }) => [id, requiredAccountValue(valuation, id, today)]),
  );
  return forecastInputs(facts, today, { byAccount });
}

function requiredAccountValue(
  valuation: ReturnType<typeof netWorthValuationAsOf>,
  id: string,
  today: string,
): number {
  const value = valuation.byAccount[id];
  if (value !== null) return value ?? 0;
  const currency = valuation.missingFxByAccount[id]?.[0];
  if (currency) throw new MissingFxRateError(currency, today);
  throw new PriceUnavailableError(id, valuation.missingPriceByAccount[id]![0]!, today);
}

/** The canonical Heute lead, with incomplete outflows withheld for reference comparisons. */
export function freeUntilPaydayAsOf(
  db: Executor,
  today: string,
): FreeUntilPayday | HeuteUnavailable {
  return availableSection(() => {
    const facts = loadFacts(db, lastDayOfMonth(monthOf(today)));
    const inputs = liquidityPlanningInputs(facts, today);
    const payday = nextPayday(today).day;
    const missing = inputs.missingFx.find(
      (item) =>
        item.dueDate < payday &&
        facts.payments.some(
          (payment) => payment.id === item.paymentId && payment.kind === 'outflow',
        ),
    );
    if (missing) throw new MissingFxRateError(missing.currency, today);
    return freeUntilPayday({
      accounts: inputs.cashAccounts,
      openOutflows: inputs.openOutflows,
      payday,
      today,
    });
  });
}

export function investableAmountAsOf(
  db: Executor,
  today: string,
  loaded?: {
    facts: RuleFacts;
    valuation: ReturnType<typeof netWorthValuationAsOf>;
    forecast: ReturnType<typeof forecastInputs>;
  },
):
  | InvestableAmount
  | HeuteUnavailable
  | { unavailable: { reason: 'invalid_source'; message: string; asOf: string } } {
  return availableSection(() => {
    const facts = loaded?.facts ?? loadFacts(db, today);
    const valuation = loaded?.valuation ?? netWorthValuationAsOf(db, today);
    const { cashAccounts, openOutflows, missingFx } =
      loaded?.forecast ?? liquidityPlanningInputs(facts, today, valuation);
    const payday = nextPayday(today).day;
    const missing = missingFx.find(
      (item) =>
        item.dueDate <= addDays(payday, 30) &&
        facts.payments.some((p) => p.id === item.paymentId && p.kind === 'outflow'),
    );
    if (missing) throw new MissingFxRateError(missing.currency, today);
    const cashIds = new Set(cashAccounts.map((a) => a.id));
    const envelopes = facts.budgetByMonth.get(monthOf(today))?.envelopes ?? {};
    const { refMonth, firstMonth, needSpending } = healthBudgetInputs(facts, today);
    const { averageNeedCents } = emergencyCoverage({
      reserveCents: 0,
      currentMonth: addMonths(refMonth, 1),
      firstMonth,
      needSpending,
    });
    const stored = db
      .select({ paramsJson: rule.paramsJson })
      .from(rule)
      .where(and(eq(rule.kind, 'rule'), eq(rule.code, 'R02'), isNull(rule.deletedAt)))
      .get();
    let params: unknown;
    try {
      params = JSON.parse(stored?.paramsJson ?? '{}');
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    const r02 = PARAM_SCHEMAS.R02.safeParse(params);
    if (!r02.success) {
      return {
        unavailable: {
          reason: 'invalid_source' as const,
          message: 'Die Einstellungen für das Notgroschen-Ziel sind nicht lesbar.',
          asOf: today,
        },
      };
    }
    return investableAmount({
      accounts: cashAccounts,
      openOutflows,
      payday,
      reserves: {
        futureEnvelopeAvailableCents: facts.categories
          .filter((c) => c.class === 'future')
          .map((c) => envelopes[c.id]?.availableCents ?? 0),
        reserveAccounts: facts.accounts
          .filter((a) => a.role === 'reserve' && a.openingDate <= today)
          .map((a) => ({
            balanceCents: requiredAccountValue(valuation, a.id, today),
            onBudget: a.onBudget,
            inCash: cashIds.has(a.id),
          })),
        emergency: { averageNeedCents, targetMonths: r02.data.targetMonths },
      },
      needWantEnvelopeAvailableCents: facts.categories
        .filter((c) => c.class === 'need' || c.class === 'want')
        .map((c) => envelopes[c.id]?.availableCents ?? 0),
    });
  });
}

export function heute(db: Executor, query: HeuteQuery): Heute {
  const today = query.today;
  const month = query.month ?? monthOf(today);
  const facts = loadFacts(db, latest(lastDayOfMonth(month), today));
  const todayBudget = facts.budgetByMonth.get(monthOf(today));
  const monthBudget = facts.budgetByMonth.get(month);
  const categories = new Map(facts.categories.map((c) => [c.id, c]));
  const inputs = liquidityPlanningInputs(facts, today);
  const budgetIds = inputs.cashAccounts.map((a) => a.id);
  const sumBudget = (balanceOf: (id: string) => number) =>
    budgetIds.reduce((s, id) => s + balanceOf(id), 0);

  // ---- occurrences, payday, window ----
  const all = occurrencesBetween(
    db,
    facts,
    earliest(`${month}-01`, addDays(today, -OPEN_LOOKBACK_DAYS)),
    latest(lastDayOfMonth(month), addDays(today, 400)),
    today,
    todayBudget,
  );
  const pausedCashSchedule = scheduled(
    facts,
    earliest(`${month}-01`, addDays(today, -OPEN_LOOKBACK_DAYS)),
    latest(lastDayOfMonth(month), addDays(today, 400)),
    today,
    { applyIncomePauses: true },
  );
  const pausedSalaryDates = new Set(
    pausedCashSchedule
      .filter(
        (o) =>
          o.payment.kind === 'inflow' &&
          o.cents === 0 &&
          o.payment.incomeTypeId === INCOME_TYPES.salary.id,
      )
      .map((o) => `${o.payment.id}|${o.dueDate}`),
  );
  const isSalary = (paymentId: string) =>
    facts.payments.find((p) => p.id === paymentId)?.incomeTypeId === INCOME_TYPES.salary.id;
  const salary = all.filter(
    (o) =>
      o.kind === 'inflow' &&
      o.status === 'expected' &&
      o.amountCents > 0 &&
      isSalary(o.paymentId) &&
      !pausedSalaryDates.has(`${o.paymentId}|${o.dueDate}`),
  );
  const payday = nextPayday(today);
  const window = heuteWindow(query.period ?? 'month', month, today, payday.day);

  // ---- lead: free until payday (period payday) or until month end (period month) ----
  const paydayLead = freeUntilPayday({
    accounts: inputs.cashAccounts,
    openOutflows: inputs.openOutflows,
    payday: payday.day,
    today,
  });
  const monthEndLead =
    window.period === 'month'
      ? freeUntilBoundary({
          accounts: inputs.cashAccounts,
          openOutflows: inputs.openOutflows,
          today,
          boundary: { day: lastDayOfMonth(monthOf(today)), kind: 'monthEnd' },
        })
      : null;
  const lead: FreeUntilPayday = monthEndLead
    ? {
        balanceCents: monthEndLead.balanceCents,
        openCents: monthEndLead.openCents,
        lastResortCents: monthEndLead.lastResortCents,
        freeCents: monthEndLead.freeCents,
        daysToPayday: paydayLead.daysToPayday,
        chain: monthEndLead.chain,
        items: monthEndLead.items,
      }
    : paydayLead;
  const leadBoundary = monthEndLead
    ? { ...monthEndLead.boundary, daysToBoundary: monthEndLead.daysToBoundary }
    : { day: payday.day, kind: 'payday' as const, daysToBoundary: paydayLead.daysToPayday };

  // ---- balance: actual up to today, forecast after ----
  const actualDays: string[] = [];
  for (let d = window.from; d <= window.to && d <= today; d = addDays(d, 1)) actualDays.push(d);
  // Actual transit-aware cash; the projection separately deducts unpaid overdue obligations.
  const series = cashSeries(db, actualDays, budgetIds, true);
  const history = actualDays.map((day, i) => ({
    day,
    balanceCents: sumBudget((id) => series.get(id)?.[i] ?? 0),
  }));
  const { actual, forecast: projected, low } = balanceForecast(inputs, window, history);
  const forecast: Heute['balance']['forecast'] = budgetIds.length > 0 ? projected : [];
  let salaryJump: Heute['balance']['salary'] = null;
  if (window.to > today && budgetIds.length > 0) {
    // A planning boundary must never invent or move a salary receipt in the cash forecast.
    const salaryDay = salary.find((o) => o.dueDate > today && o.dueDate <= window.to)?.dueDate;
    if (salaryDay) {
      const jump = salary.filter((o) => o.dueDate === salaryDay);
      salaryJump = { day: salaryDay, cents: jump.reduce((a, o) => a + o.amountCents, 0) };
    }
  }

  // ---- pace of Bedarf and Wunsch ----
  const {
    forecast: paceForecast,
    previousMonth: paceMonthBefore,
    ...model
  } = paceOfMonth(facts, month, today, all);

  // ---- pinned envelopes, in the order they were pinned ----
  const pinned: HeutePinned[] = facts.categories
    .filter((c) => c.pinnedAt !== null)
    .sort(
      (a, b) =>
        (a.pinnedAt as string).localeCompare(b.pinnedAt as string) || a.name.localeCompare(b.name),
    )
    .map((c) => {
      const e = monthBudget?.envelopes[c.id];
      const budgetedCents = (e?.carryCents ?? 0) + (e?.assignedCents ?? 0);
      return {
        id: c.id,
        name: c.name,
        icon: c.icon,
        class: c.class,
        availableCents: e?.availableCents ?? 0,
        assignedCents: e?.assignedCents ?? 0,
        budgetedCents,
        spentCents: -(e?.activityCents ?? 0),
        paceMarkCents: roundDiv(Math.max(0, budgetedCents) * model.todayDay, model.daysInMonth),
        overspentCents: e?.overspentCents ?? 0,
      };
    });

  // ---- upcoming, Finanz-Check, net worth, bookings, next steps ----
  const upcomingRows = all.filter(
    (o) => o.dueDate >= today && o.dueDate <= addDays(today, UPCOMING_DAYS),
  );
  const upcomingMonths = [...new Set(upcomingRows.map((o) => monthOf(o.dueDate)))];
  const available = Object.fromEntries(
    readBudget(db, upcomingMonths).map((m) => [
      m.month,
      Object.fromEntries(Object.entries(m.envelopes).map(([id, e]) => [id, e.availableCents])),
    ]),
  );
  const upcoming14 = paymentCoverage(upcomingRows, available);
  const check = availableSection(() => {
    const result = financeCheck(db, today, facts);
    return { counts: result.counts, keyRules: result.keyRules, actionRules: result.actionRules };
  });
  const netWorth = availableSection(() => {
    const nw = netWorthAsOf(db, today);
    const { assetsCents, liabilitiesCents } = netWorthSides(Object.values(nw.byAccount));
    const monthChange = availableSection(() => {
      const currentMonth = monthOf(today);
      const { totals } = wholePicture(db, today, `${currentMonth}..${currentMonth}`);
      return {
        deltaCents: totals.deltaCents,
        investmentsInCents: totals.investmentsInCents,
        marketCents: totals.marketCents,
      };
    });

    const roles = new Map(facts.accounts.map((a) => [a.id, a.role]));
    const parts = netWorthParts(
      Object.entries(nw.byAccount).map(([id, valueCents]) => ({
        role: roles.get(id) ?? null,
        valueCents,
      })),
    );
    const nwSeries = netWorthDays(today).map((day) => {
      if (day === today) return { day, cents: nw.totalCents };
      const historical = availableSection(() => netWorthAsOf(db, day));
      return 'unavailable' in historical
        ? { day, cents: null, unavailable: historical.unavailable }
        : { day, cents: historical.totalCents };
    });
    const previousMonthEndCents = nwSeries[nwSeries.length - 2]?.cents ?? null;

    const yearAgoMonth = addMonths(monthOf(today), -12);
    const yearAgoDay = earliest(`${yearAgoMonth}-${today.slice(8)}`, lastDayOfMonth(yearAgoMonth));
    const yearAgo = availableSection(() => netWorthAsOf(db, yearAgoDay));
    const yearAgoCents = 'unavailable' in yearAgo ? null : yearAgo.totalCents;
    return {
      ...parts,
      assetsCents,
      liabilitiesCents,
      monthChange,
      totalCents: nw.totalCents,
      yearAgoDay,
      yearAgoCents,
      yearDeltaCents: yearAgoCents === null ? null : nw.totalCents - yearAgoCents,
      asOf: today,
      previousMonthEndCents,
      deltaCents: previousMonthEndCents === null ? null : nw.totalCents - previousMonthEndCents,
      deltaBp:
        previousMonthEndCents === null ? null : changeBp(nw.totalCents, previousMonthEndCents),
      series: nwSeries,
    };
  });

  const lastBookings: HeuteLastBooking[] = queryBookings(db, { limit: 5, to: today }).items.map(
    (b) => {
      const first = b.splits[0];
      const single = b.splits.length === 1 ? first : undefined;
      const categoryId = single?.categoryId ?? null;
      return {
        id: b.id,
        date: b.date,
        payeeName: b.payeeName,
        transferId: b.transferId,
        transferAccountName: b.transferAccountName,
        categoryName: single?.categoryName ?? null,
        categoryClass: (categoryId ? categories.get(categoryId)?.class : null) ?? null,
        memo: b.memo ?? first?.memo ?? null,
        amountCents: b.amountCents,
        status: b.status,
        accountName: b.accountName,
      };
    },
  );

  const currentPace =
    month === monthOf(today) ? model : paceOfMonth(facts, monthOf(today), today, all);
  const goal = listGoals(db, monthOf(today)).find((g) => g.remainingCents > 0);
  return {
    monthResult: monthResultRead(db, today, monthOf(today)),
    accountLiquidity: inputs.accountLiquidity.accounts.some((a) => a.paymentAccount)
      ? accountLiquidityForecast(
          inputs.accountLiquidity,
          daysBetween(today, addDays(payday.day, 30)),
        )
      : null,
    budgetAnswer: {
      spentCents: currentPace.figures.spentCents,
      plannedCents: currentPace.figures.limitCents,
      remainingCents: currentPace.figures.limitCents - currentPace.figures.spentCents,
      day: currentPace.todayDay,
      daysInMonth: currentPace.daysInMonth,
    },
    nearestGoal: goal
      ? {
          id: goal.id,
          name: goal.name,
          savedCents: goal.savedCents,
          remainingCents: goal.remainingCents,
        }
      : null,
    stand: {
      today,
      month,
      period: window.period,
      from: window.from,
      to: window.to,
      payday: { ...payday, daysToPayday: lead.daysToPayday },
      budgetBalanceCents: lead.balanceCents,
    },
    leadBoundary,
    lead,
    dailyBudget: dailyBudget({
      freeCents: lead.freeCents,
      daysToPayday: leadBoundary.daysToBoundary,
    }),
    balance: { actual, forecast, salary: salaryJump, low },
    pace: { ...model, forecast: paceForecast, previousMonth: paceMonthBefore },
    pinned,
    upcoming14,
    upcomingEvents: facts.plannedEvents
      .filter((e) => e.recurrence === 'once')
      .flatMap((e) => plannedEventOccurrences(e, today, addDays(today, 35)))
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          a.name.localeCompare(b.name) ||
          a.eventId.localeCompare(b.eventId),
      ),
    accountReminders: accountReminders(db, today),
    financeCheck: check,
    netWorth,
    attention: {
      // Same rule as the header pill and `/inbox/count`: overspent envelopes are counted in
      // `nextSteps` (own "N überzogen" row), not here.
      inboxCount: readInboxCount(db, today, { excludeOverspent: true }).count,
      pendingCount: queryBookings(db, { status: 'pending', to: addDays(today, -7), limit: 1 })
        .total,
      pendingBefore: addDays(today, -7),
      loanTermsMissing: facts.accounts.some(
        (a) =>
          a.type === 'loan' &&
          a.closedAt === null &&
          (a.installmentCents === null || a.interestRateBp === null),
      ),
    },
    lastBookings,
    nextSteps: nextSteps(db, today, facts),
  };
}
