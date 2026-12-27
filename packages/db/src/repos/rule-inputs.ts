import { isLiquidityAccount, isPaymentAccount } from './liquidity-account';
import { readPaymentLifecycles, type PaymentLifecycle } from './expected-lifecycle-invariants';
import { allocationInputsAsOf } from './allocation-inputs';
import { cashlessContactBookingIds } from './contact-invariants';
import { resolvePortfolioRiskPolicy } from './portfolio-risk-policy';
import { bookInputs } from './book-inputs';
import {
  addDays,
  dueDates,
  addMonths,
  averageCents,
  roundDivCents,
  mulDivRound,
  BOOK_RULE_CODES,
  freedomProgressBp,
  freedomTargetCents,
  incomePauseAmount,
  lastDayOfMonth,
  monthlyEquivalent,
  monthOf,
  nextPayday,
  monthsBetween,
  occurrences,
  plannedEventOccurrences,
  PriceUnavailableError,
  targetNeed,
  todayInVienna,
  toEurCents,
  contractVersionOn,
  contractBinding,
  versionOn,
  yearlyEquivalent,
  type AllocMonth,
  type AccountLiquidityInput,
  type AssignmentEvent,
  type BudgetMonth,
  type CardBalance,
  type CategoryTarget,
  type DebtLoan,
  overdraftLastResort,
  type ForecastItem,
  type Snapshot,
  type FreeAccount,
  type MoneyEvent,
  type OpenOutflow,
  type MonthFlow,
  type RuleInputs,
  type SinkingFund,
  type Rhythm,
} from '@budget/domain';
import { and, asc, eq, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm';
import {
  account,
  assetClass,
  auditLog,
  booking,
  bookingSplit,
  category,
  categoryTarget,
  envelopeMonth,
  expectedOccurrence,
  expectedPayment,
  expectedPaymentVersion,
  incomePause,
  INCOME_TYPES,
  institution,
  plannedEvent,
  security,
  rule,
} from '../schema';
import { allocationMonth, isIncomeCategorySplit } from './allocation';
import { scheduleVersion, schedulePayment } from './expected';
import { linkedOccurrenceShares } from './expected-links';
import { unlinkedPayments, unlinkedTransferCredits } from './unlinked-payments';
import { netWorthAsOf, netWorthValuationAsOf, type NetWorth } from './portfolio';
import { MissingFxRateError } from './errors';
import { fxRateOnOrBefore } from './prices';
import { memoizedShared } from './request-memo';
import { budgetLedger, budgetOfLedger } from './queries';
import type { Executor } from './types';
import { freedomExpenses } from './freedom-inputs';
import { statementForecastLegs, statementLegacyKeys } from './statement-settlement-read';

/**
 * `ruleInputs` is the single place that assembles what the rules read (SPEC §4): the budget
 * months, the 50/30/20 read model, scheduled payments, the liquidity forecast items, the
 * positions with their kind and platform, and the account terms. It only reads; the engine in
 * `@budget/domain` decides. Loading is split in two: `loadFacts` reads what does not depend on
 * the day once, `ruleInputs` narrows it to one day, so evaluating a day and twelve month ends
 * stays cheap.
 */

type AccountRow = typeof account.$inferSelect;
type CategoryRow = typeof category.$inferSelect;
type PaymentRow = typeof expectedPayment.$inferSelect;
/** A marked occurrence: taken out of the plan, or settled by a booking dated `settledOn`. */
type PlanMark =
  | 'skipped'
  | 'missed'
  | { settledOn: string; bookingId: string | null; accountId: string | null; cents: number | null };
type VersionRow = typeof expectedPaymentVersion.$inferSelect;

interface IncomeSplit {
  /** Cash (booking) date: rules about paydays and windfalls keep reading this. */
  day: string;
  /** Decision 42: budget income of this booking is assigned to the following month. */
  incomeNextMonth: boolean;
  cents: number;
  incomeTypeId: string;
}

/** What does not depend on the evaluated day. */
export interface RuleFacts {
  accounts: AccountRow[];
  categories: CategoryRow[];
  targets: (typeof categoryTarget.$inferSelect)[];
  payments: PaymentRow[];
  paymentLifecycles?: Map<string, PaymentLifecycle>;
  versions: Map<string, VersionRow[]>;
  incomePauses: (typeof incomePause.$inferSelect)[];
  /**
   * Live occurrences taken out of the plan, by `paymentId|dueDate`: `skipped` (gestrichen, a
   * deliberate plan change) and `missed` (ausgefallen). See `isPlannedOccurrence`.
   */
  planMarks: Map<string, PlanMark>;
  /**
   * Open dates that differ from the rule, by payment and rule date: a date the owner moved (#1360)
   * and the amount of a card settlement (`cents`, #1499).
   */
  planChanges?: Map<string, Map<string, { dueDate: string; cents: number | null }>>;
  plannedEvents: (typeof plannedEvent.$inferSelect)[];
  securities: Map<string, typeof security.$inferSelect>;
  classNames: Record<string, string>;
  platformNames: Record<string, string>;
  incomeSplits: IncomeSplit[];
  ledgerSplits: ReturnType<typeof budgetLedger>['splits'];
  /** Assigned per (category, month) with the audit deltas summed per day. */
  assignedRows: { categoryId: string; month: string; cents: number }[];
  assignmentAudit: { categoryId: string; month: string; day: string; cents: number }[];
  budgetByMonth: Map<string, BudgetMonth>;
  allocByMonth: Map<string, AllocMonth>;
  firstMonth: string;
  db: Executor;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

function auditDeltas(db: Executor): RuleFacts['assignmentAudit'] {
  const rows = db
    .select()
    .from(auditLog)
    .where(eq(auditLog.entityType, 'envelope_month'))
    .orderBy(asc(auditLog.ts))
    .all();
  const out: RuleFacts['assignmentAudit'] = [];
  for (const r of rows) {
    const before = r.beforeJson ? (JSON.parse(r.beforeJson) as Record<string, unknown>) : null;
    const after = r.afterJson ? (JSON.parse(r.afterJson) as Record<string, unknown>) : null;
    const key = r.entityId.split(':');
    const categoryId = key[0];
    const month = key[1];
    if (!categoryId || !month) continue;
    const delta = num(after?.['assigned_cents']) - num(before?.['assigned_cents']);
    if (delta !== 0)
      out.push({ categoryId, month, day: todayInVienna(new Date(r.ts)), cents: delta });
  }
  return out;
}

/**
 * Reads the facts that hold for every day up to `upTo`. A caller that read the budget ledger
 * already passes it in (one read per request instead of one per budget).
 */
export function loadFacts(
  db: Executor,
  upTo: string,
  ledger?: ReturnType<typeof budgetLedger>,
): RuleFacts {
  // Without a ledger of the caller the facts only depend on the day: one read per request and
  // database state (the cache of allocations inside the facts only ever fills with the same values).
  if (ledger === undefined)
    return memoizedShared(db, `ruleFacts|${upTo}`, () => readFacts(db, upTo, budgetLedger(db)));
  return readFacts(db, upTo, ledger);
}

function readFacts(db: Executor, upTo: string, ledger: ReturnType<typeof budgetLedger>): RuleFacts {
  const accounts = db.select().from(account).where(isNull(account.deletedAt)).all();
  const categories = db.select().from(category).where(isNull(category.deletedAt)).all();
  const budgetStarts = accounts.filter((a) => a.onBudget).map((a) => monthOf(a.openingDate));
  const firstMonth = budgetStarts.reduce((a, m) => (m < a ? m : a), monthOf(upTo));
  const budgetByMonth = new Map<string, BudgetMonth>();
  if (budgetStarts.length > 0)
    for (const m of budgetOfLedger(ledger, monthsBetween(firstMonth, monthOf(upTo))))
      budgetByMonth.set(m.month, m);

  const versions = new Map<string, VersionRow[]>();
  for (const v of db
    .select()
    .from(expectedPaymentVersion)
    .where(isNull(expectedPaymentVersion.deletedAt))
    .orderBy(asc(expectedPaymentVersion.validFrom))
    .all())
    versions.set(v.expectedPaymentId, [...(versions.get(v.expectedPaymentId) ?? []), v]);

  const incomePauses = db.select().from(incomePause).where(isNull(incomePause.deletedAt)).all();
  const planMarks = new Map<string, PlanMark>();
  const markRows = db
    .select({
      occurrenceId: expectedOccurrence.id,
      paymentId: expectedOccurrence.expectedPaymentId,
      dueDate: expectedOccurrence.dueDate,
      status: expectedOccurrence.status,
      bookedOn: booking.date,
      bookingId: booking.id,
      bookedAccountId: booking.accountId,
      bookedCents: booking.amountCents,
    })
    .from(expectedOccurrence)
    .leftJoin(booking, eq(booking.id, expectedOccurrence.bookingId))
    .where(
      and(
        isNull(expectedOccurrence.deletedAt),
        inArray(expectedOccurrence.status, ['skipped', 'missed', 'received', 'deviating']),
      ),
    )
    .all();
  const planChanges: NonNullable<RuleFacts['planChanges']> = new Map();
  for (const o of db
    .select({
      paymentId: expectedOccurrence.expectedPaymentId,
      ruleDate: expectedOccurrence.plannedDueDate,
      dueDate: expectedOccurrence.dueDate,
      cents: expectedOccurrence.expectedAmountCents,
      source: expectedPayment.amountSource,
    })
    .from(expectedOccurrence)
    .innerJoin(expectedPayment, eq(expectedPayment.id, expectedOccurrence.expectedPaymentId))
    .where(
      and(
        isNull(expectedOccurrence.deletedAt),
        or(isNotNull(expectedOccurrence.plannedDueDate), ne(expectedPayment.amountSource, 'fixed')),
      ),
    )
    .all()) {
    const changes = planChanges.get(o.paymentId) ?? new Map();
    changes.set(o.ruleDate ?? o.dueDate, {
      dueDate: o.dueDate,
      cents: o.source === 'fixed' ? null : o.cents,
    });
    planChanges.set(o.paymentId, changes);
  }
  // A booking linked to several occurrences (#1336) forecasts its cash once: every occurrence gets
  // its own share (see linkedOccurrenceShares), the first one also the unattributed rest.
  const linkCount = new Map<string, number>();
  for (const o of markRows)
    if (o.bookingId && (o.status === 'received' || o.status === 'deviating'))
      linkCount.set(o.bookingId, (linkCount.get(o.bookingId) ?? 0) + 1);
  const shareCache = new Map<string, Map<string, number> | null>();
  const forecastCents = (o: (typeof markRows)[number]): number => {
    if (!o.bookingId || (linkCount.get(o.bookingId) ?? 0) < 2) return o.bookedCents ?? 0;
    if (!shareCache.has(o.bookingId))
      shareCache.set(o.bookingId, linkedOccurrenceShares(db, o.bookingId));
    const shares = shareCache.get(o.bookingId);
    const share = shares?.get(o.occurrenceId);
    if (!shares || share === undefined) return o.bookedCents ?? 0;
    const first = shares.keys().next().value === o.occurrenceId;
    const rest = (o.bookedCents ?? 0) - [...shares.values()].reduce((a, b) => a + b, 0);
    return share + (first ? rest : 0);
  };
  for (const o of markRows)
    planMarks.set(
      `${o.paymentId}|${o.dueDate}`,
      o.status === 'received' || o.status === 'deviating'
        ? {
            settledOn: o.bookedOn ?? o.dueDate,
            bookingId: o.bookingId,
            accountId: o.bookedAccountId,
            cents: o.bookedCents === null ? null : forecastCents(o),
          }
        : (o.status as 'skipped' | 'missed'),
    );

  for (const [key, mark] of unlinkedPayments(db)) planMarks.set(key, mark);

  const categoryKindById = new Map(categories.map((c) => [c.id, c.kind]));
  const cashless = cashlessContactBookingIds(db);
  const incomeSplits = db
    .select({
      bookingId: booking.id,
      day: booking.date,
      incomeNextMonth: booking.incomeNextMonth,
      cents: bookingSplit.amountCents,
      incomeTypeId: bookingSplit.incomeTypeId,
      categoryId: bookingSplit.categoryId,
    })
    .from(bookingSplit)
    .innerJoin(booking, eq(booking.id, bookingSplit.bookingId))
    .innerJoin(account, eq(account.id, booking.accountId))
    .where(
      and(
        isNull(booking.deletedAt),
        isNull(account.deletedAt),
        eq(account.onBudget, true),
        isNull(booking.transferId),
        isNull(bookingSplit.transferId),
      ),
    )
    .all()
    .flatMap((s) => {
      const kind = s.categoryId === null ? null : (categoryKindById.get(s.categoryId) ?? null);
      return !cashless.has(s.bookingId) &&
        isIncomeCategorySplit(s.categoryId, kind) &&
        s.incomeTypeId !== null &&
        s.cents !== 0
        ? [
            {
              day: s.day,
              incomeNextMonth: s.incomeNextMonth,
              cents: s.cents,
              incomeTypeId: s.incomeTypeId,
            },
          ]
        : [];
    });

  const payments = db.select().from(expectedPayment).where(isNull(expectedPayment.deletedAt)).all();
  const paymentLifecycles = readPaymentLifecycles(
    db,
    payments.map((p) => p.id),
  );
  return {
    accounts,
    categories,
    targets: db.select().from(categoryTarget).where(isNull(categoryTarget.deletedAt)).all(),
    payments,
    paymentLifecycles,
    versions,
    incomePauses,
    planMarks,
    planChanges,
    plannedEvents: db
      .select()
      .from(plannedEvent)
      .where(and(isNull(plannedEvent.deletedAt), eq(plannedEvent.enabled, true)))
      .all(),
    securities: new Map(
      db
        .select()
        .from(security)
        .where(isNull(security.deletedAt))
        .all()
        .map((s) => [s.id, s]),
    ),
    classNames: Object.fromEntries(
      db
        .select()
        .from(assetClass)
        .where(isNull(assetClass.deletedAt))
        .all()
        .map((c) => [c.id, c.name]),
    ),
    platformNames: Object.fromEntries(
      db
        .select()
        .from(institution)
        .where(isNull(institution.deletedAt))
        .all()
        .map((i) => [i.id, i.name]),
    ),
    incomeSplits,
    ledgerSplits: ledger.splits,
    assignedRows: db
      .select()
      .from(envelopeMonth)
      .where(isNull(envelopeMonth.deletedAt))
      .all()
      .map((r) => ({ categoryId: r.categoryId, month: r.month, cents: r.assignedCents })),
    assignmentAudit: auditDeltas(db),
    budgetByMonth,
    allocByMonth: new Map(),
    firstMonth,
    db,
  };
}

// ---- helpers over the facts ----

const catById = (f: RuleFacts) => new Map(f.categories.map((c) => [c.id, c]));

/** Spending of a month in the categories picked by `pick`, positive cents (refunds net). */
function spent(f: RuleFacts, month: string, pick: (c: CategoryRow) => boolean): number {
  const envelopes = f.budgetByMonth.get(month)?.envelopes ?? {};
  let total = 0;
  for (const c of f.categories) if (pick(c)) total -= envelopes[c.id]?.activityCents ?? 0;
  return total;
}

function allocOf(f: RuleFacts, month: string): AllocMonth | null {
  const cached = f.allocByMonth.get(month);
  if (cached) return cached;
  const envelopes = f.budgetByMonth.get(month)?.envelopes;
  if (!envelopes) return null;
  const alloc = allocationMonth(f.db, month, envelopes);
  f.allocByMonth.set(month, alloc);
  return alloc;
}

const netIncomeOf = (a: AllocMonth): number =>
  a.incomeCents + roundDivCents(a.annualIncomeCents, 12);

/** The target of a category valid in `month` (latest `valid_from` not after it). */
function targetOf(f: RuleFacts, categoryId: string, month: string): CategoryTarget | null {
  const hit = f.targets
    .filter((t) => t.categoryId === categoryId && t.validFrom <= month)
    .sort((a, b) => b.validFrom.localeCompare(a.validFrom))[0];
  return hit
    ? {
        kind: hit.kind,
        amountCents: hit.amountCents,
        everyMonths: hit.everyMonths,
        targetDate: hit.targetDate,
      }
    : null;
}

/**
 * Is this occurrence of the rule still part of the plan? The one shared answer for the liquidity
 * forecast, the Heute chart, R07, the reports and the cover limits. A `skipped` (gestrichen)
 * occurrence never is. A `missed` (ausgefallen) one is not either, unless `keepMissed`: Heute
 * still lists a missed payment of the past as a gap. A settled one (`received`/`deviating`, linked
 * to a booking) stays planned, except with `skipSettledBy` (the forecast's start day) when its
 * booking is dated on or before that day: the balance already contains it, so counting the
 * occurrence again would pay it twice (#1102). A booking dated later is not in the balance yet.
 */
export function isPlannedOccurrence(
  f: Pick<RuleFacts, 'planMarks'>,
  paymentId: string,
  dueDate: string,
  options: { keepMissed?: boolean; skipSettledBy?: string | undefined } = {},
): boolean {
  const mark = f.planMarks.get(`${paymentId}|${dueDate}`);
  if (typeof mark === 'object')
    return options.skipSettledBy === undefined || mark.settledOn > options.skipSettledBy;
  return mark === undefined || (mark === 'missed' && options.keepMissed === true);
}

/** Translate a scheduled or materialized occurrence to the same forecast EUR basis. */
function forecastOccurrenceCents(
  f: RuleFacts,
  payment: PaymentRow,
  dueDate: string,
  amountCents: number,
  asOf: string,
  applyIncomePauses: boolean,
): number | null {
  const currency = versionOn(f.versions.get(payment.id) ?? [], dueDate)?.currency ?? 'EUR';
  const pause =
    applyIncomePauses && payment.kind === 'inflow'
      ? f.incomePauses.find(
          (row) =>
            row.expectedPaymentId === payment.id &&
            row.startDate <= dueDate &&
            dueDate <= row.endDate,
        )
      : undefined;
  const amount = pause
    ? incomePauseAmount(
        { expectedPaymentId: payment.id, dueDate, kind: payment.kind, currency, amountCents },
        pause,
      )
    : amountCents;
  if (currency === 'EUR') return amount;
  const rate = fxRateOnOrBefore(f.db, currency, asOf);
  return rate ? toEurCents(amount, rate.rateMicro) : null;
}

/**
 * Scheduled occurrences (EUR cents) of the live payments between two days, both included: the
 * rule's occurrences minus the skipped (and, unless `keepMissed`, the missed) ones.
 */
export function scheduled(
  f: RuleFacts,
  from: string,
  to: string,
  asOf: string,
  options: {
    applyIncomePauses?: boolean;
    keepMissed?: boolean;
    skipSettledBy?: string;
    onMissingFx?: (payment: PaymentRow, dueDate: string, currency: string) => void;
  } = {},
) {
  const out: {
    payment: PaymentRow;
    dueDate: string;
    cents: number;
    onBudget: boolean;
    category: CategoryRow | undefined;
  }[] = [];
  const cats = catById(f);
  const accounts = new Map(f.accounts.map((a) => [a.id, a]));
  const replaced = statementLegacyKeys(f.db);
  for (const p of f.payments) {
    const versions = f.versions.get(p.id) ?? [];
    const changes = f.planChanges?.get(p.id);
    const ruleDays = [from, to, ...(changes?.keys() ?? [])].sort();
    for (const planned of occurrences(
      schedulePayment(p, f.paymentLifecycles?.get(p.id)),
      versions.map(scheduleVersion),
      ruleDays[0]!,
      ruleDays.at(-1)!,
    )) {
      const change = changes?.get(planned.dueDate);
      const occ = {
        dueDate: change?.dueDate ?? planned.dueDate,
        amountCents: change?.cents ?? planned.amountCents,
      };
      if (occ.dueDate < from || occ.dueDate > to) continue;
      if (replaced.has(p.id + '|' + occ.dueDate)) continue;
      // One predicate for income and outflows: a settled occurrence already in the balance leaves.
      if (!isPlannedOccurrence(f, p.id, occ.dueDate, options)) continue;
      const cents = forecastOccurrenceCents(
        f,
        p,
        occ.dueDate,
        occ.amountCents,
        asOf,
        options.applyIncomePauses === true,
      );
      if (cents === null) {
        options.onMissingFx?.(p, occ.dueDate, versionOn(versions, occ.dueDate)!.currency);
        continue;
      }
      const acct = p.accountId ? accounts.get(p.accountId) : undefined;
      out.push({
        payment: p,
        dueDate: occ.dueDate,
        cents,
        onBudget: acct ? isLiquidityAccount(acct, asOf) : !p.accountId,
        category: p.categoryId ? cats.get(p.categoryId) : undefined,
      });
    }
  }
  return out;
}

/** One occurrence's amount of a payment in force on `day` (EUR cents, positive), or 0. */
function unitAmount(f: RuleFacts, p: PaymentRow, day: string): number {
  // Same valuation as report 2.3: a payment whose first due date is ahead counts from setup.
  const v = contractVersionOn(
    {
      rhythm: p.rhythm as Rhythm,
      intervalWeeks: p.intervalWeeks,
      intervalMonths: p.intervalMonths,
      startDate: p.startDate,
      endDate: p.endDate,
    },
    f.versions.get(p.id) ?? [],
    day,
  );
  if (!v) return 0;
  if (v.currency === 'EUR') return v.amountCents;
  const rate = fxRateOnOrBefore(f.db, v.currency, day);
  return rate ? toEurCents(v.amountCents, rate.rateMicro) : 0;
}

const monthlyAmount = (f: RuleFacts, p: PaymentRow, day: string): number =>
  monthlyEquivalent(p.rhythm as Rhythm, unitAmount(f, p, day), p.intervalWeeks, p.intervalMonths);
const yearlyAmount = (f: RuleFacts, p: PaymentRow, day: string): number =>
  yearlyEquivalent(p.rhythm as Rhythm, unitAmount(f, p, day), p.intervalWeeks, p.intervalMonths);

// ---- the inputs ----

/** Last full month: the month itself when `asOf` is its last day. */
export function referenceMonth(asOf: string): string {
  const month = monthOf(asOf);
  return asOf === lastDayOfMonth(month) ? month : addMonths(month, -1);
}

/**
 * The liquidity forecast inputs of the budget accounts on `asOf` (rule R07 and the Heute chart):
 * start balance, scheduled payments and planned events of the next 365 days, and the planned
 * variable spending per month.
 */
export function forecastBudgetValues(db: Executor, today: string, budgetIds: string[]) {
  const valuation = netWorthValuationAsOf(db, today);
  return Object.fromEntries(
    budgetIds.map((id) => {
      const value = valuation.byAccount[id];
      if (value !== null) return [id, value ?? 0];
      const currency = valuation.missingFxByAccount[id]?.[0];
      if (currency) throw new MissingFxRateError(currency, today);
      throw new PriceUnavailableError(id, valuation.missingPriceByAccount[id]![0]!, today);
    }),
  );
}

type SourcedForecastItem = ForecastItem & {
  accountId: string | null;
  source: NonNullable<Snapshot['items'][number]['source']>;
  expected: boolean;
  /** One leg of a planned transfer between two budget accounts. */
  internalTransfer?: true;
  linkedBookingMismatch?: boolean;
};

export function forecastInputs(
  f: RuleFacts,
  asOf: string,
  nw: Pick<NetWorth, 'byAccount'>,
): Omit<NonNullable<RuleInputs['forecast']>, 'items'> & {
  accountLiquidity: AccountLiquidityInput;
  items: SourcedForecastItem[];
  accountItems: SourcedForecastItem[];
  dayZeroItems: SourcedForecastItem[];
  through: string;
  cashAccounts: FreeAccount[];
  variableByMonth: Record<string, number>;
  variableByDay: Record<string, number>;
  /** Per month: the monthly targets in force, or the average of the last three full months. */
  variableBasis: Record<string, 'targets' | 'average'>;
  openOutflows: OpenOutflow[];
  missingFx: { paymentId: string; dueDate: string; currency: string }[];
} {
  const cur = monthOf(asOf);
  const ref = referenceMonth(asOf);
  const budgetAccounts = f.accounts.filter((a) => isLiquidityAccount(a, asOf));
  const to = addDays(asOf, 365);
  const toItem = (
    payment: PaymentRow,
    dueDate: string,
    cents: number,
    day = dueDate,
  ): SourcedForecastItem => {
    const group = payment.categoryId ? categories.get(payment.categoryId)?.class : undefined;
    const key = `${payment.id}|${dueDate}`;
    const row = byKey.get(key);
    const mark = f.planMarks.get(key);
    const linked = typeof mark === 'object';
    return {
      accountId: linked ? mark.accountId : payment.accountId,
      source: {
        kind: 'expectedOccurrence',
        id: row?.id ?? key,
        dueDay: dueDate,
        ...(linked && mark.bookingId ? { bookingId: mark.bookingId } : {}),
      },
      expected: !linked && cents > 0,
      ...(linked && mark.cents !== row?.cents ? { linkedBookingMismatch: true } : {}),
      day,
      cents,
      kind: cents >= 0 ? 'income' : 'fixed',
      label: payment.name,
      ref: { paymentId: payment.id, dueDate },
      ...(group ? { group } : {}),
    };
  };
  /** A planned transfer between two budget accounts: both legs, so the household stays neutral. */
  const credits = unlinkedTransferCredits(f.db);
  const withTarget = (payment: PaymentRow, item: SourcedForecastItem): SourcedForecastItem[] => {
    const target = payment.targetAccountId;
    if (!target || !payment.accountId || !cashIds.has(payment.accountId) || !cashIds.has(target))
      return [item];
    const credit = credits.get(`${payment.id}|${item.ref!.dueDate}`);
    // The receiving account already holds the money: only the debit is still to come.
    if (credit && credit.date <= asOf) return [item];
    const day = credit?.date ?? item.day;
    // Same-day legs cancel out for the household; legs on different days move its balance.
    const internal = day === item.day ? { internalTransfer: true as const } : {};
    return [
      { ...item, ...internal, expected: false },
      {
        ...item,
        ...internal,
        expected: false,
        accountId: target,
        day,
        cents: -item.cents,
        kind: 'event',
        source: {
          kind: item.source.kind,
          id: `${item.source.id}|target`,
          dueDay: item.source.dueDay,
          ...(credit ? { bookingId: credit.bookingId } : {}),
        },
      },
    ];
  };
  const categories = catById(f);
  const payments = new Map(f.payments.map((p) => [p.id, p]));
  const cashIds = new Set(budgetAccounts.map((a) => a.id));
  const onCashAccount = (id: string | null) => id === null || cashIds.has(id);
  const missingFx: { paymentId: string; dueDate: string; currency: string }[] = [];
  const recordMissingFx = (payment: PaymentRow, dueDate: string, currency: string) => {
    if (onCashAccount(payment.accountId))
      missingFx.push({ paymentId: payment.id, dueDate, currency });
  };
  const internalTransferCents = new Map<string, number>();
  for (const split of f.ledgerSplits) {
    if (
      split.bookingId &&
      split.transferAccountId &&
      cashIds.has(split.accountId) &&
      cashIds.has(split.transferAccountId)
    ) {
      internalTransferCents.set(
        split.bookingId,
        (internalTransferCents.get(split.bookingId) ?? 0) + split.amountCents,
      );
    }
  }
  const replaced = statementLegacyKeys(f.db);
  const stored = f.db
    .select({
      id: expectedOccurrence.id,
      paymentId: expectedOccurrence.expectedPaymentId,
      dueDate: expectedOccurrence.dueDate,
      status: expectedOccurrence.status,
      cents: expectedOccurrence.expectedAmountCents,
    })
    .from(expectedOccurrence)
    .where(isNull(expectedOccurrence.deletedAt))
    .all();
  const byKey = new Map(stored.map((o) => [`${o.paymentId}|${o.dueDate}`, o]));
  // Retain proven transfer identities, never pair legs by matching amounts alone.
  const transferPairs = new Map<
    string,
    { bookingId: string; accountId: string; day: string; cents: number; whole: boolean }[]
  >();
  for (const leg of f.db
    .select({
      bookingId: booking.id,
      accountId: booking.accountId,
      day: booking.date,
      cents: bookingSplit.amountCents,
      wholeId: booking.transferId,
      splitId: bookingSplit.transferId,
    })
    .from(bookingSplit)
    .innerJoin(booking, eq(booking.id, bookingSplit.bookingId))
    .where(isNull(booking.deletedAt))
    .all()) {
    const id = leg.wholeId ?? leg.splitId;
    if (!id) continue;
    const pair = transferPairs.get(id) ?? [];
    const existing = pair.find((entry) => entry.bookingId === leg.bookingId);
    if (existing) existing.cents += leg.cents;
    else pair.push({ ...leg, whole: leg.wholeId !== null });
    transferPairs.set(id, pair);
  }
  // Lookups by booking, in `transferPairs` order, so `find`/`for` over all pairs stay O(1) per booking.
  type TransferPair = NonNullable<ReturnType<typeof transferPairs.get>>;
  const pairsByBooking = new Map<string, [string, TransferPair][]>();
  const wholePairByBooking = new Map<string, TransferPair>();
  for (const [id, pair] of transferPairs) {
    const seen = new Set<string>();
    for (const leg of pair) {
      if (!seen.has(leg.bookingId)) {
        seen.add(leg.bookingId);
        const list = pairsByBooking.get(leg.bookingId) ?? [];
        list.push([id, pair]);
        pairsByBooking.set(leg.bookingId, list);
      }
      if (leg.whole && !wholePairByBooking.has(leg.bookingId))
        wholePairByBooking.set(leg.bookingId, pair);
    }
  }
  const linkedTransferItems: SourcedForecastItem[] = [];
  const includedTransfers = new Set<string>();
  const transitDebitDay = (pair: NonNullable<ReturnType<typeof transferPairs.get>>) => {
    if (pair.length !== 2 || pair[0]!.cents !== -pair[1]!.cents) return null;
    const debit = pair.find((leg) => leg.cents < 0);
    const receipt = pair.find((leg) => leg.cents > 0);
    if (!debit || !receipt || !pair.every((leg) => leg.whole)) return null;
    const from = f.accounts.find((a) => a.id === debit.accountId);
    const to = f.accounts.find((a) => a.id === receipt.accountId);
    const bank = (a: AccountRow | undefined) => a?.type === 'checking' || a?.type === 'savings';
    return from &&
      to &&
      bank(from) &&
      bank(to) &&
      from.currency === to.currency &&
      debit.day >= from.openingDate &&
      receipt.day >= to.openingDate &&
      debit.day >= to.openingDate
      ? debit.day
      : null;
  };
  const addLinkedTransfers = (payment: PaymentRow, dueDate: string, bookingId: string) => {
    for (const [id, pair] of pairsByBooking.get(bookingId) ?? []) {
      if (includedTransfers.has(id)) continue;
      if (!pair.every((leg) => cashIds.has(leg.accountId))) continue;
      if (pair.length !== 2 || pair[0]!.cents !== -pair[1]!.cents)
        throw new RangeError('Ambiguous linked internal transfer');
      includedTransfers.add(id);
      const transitDay = transitDebitDay(pair);
      for (const leg of pair) {
        const day = transitDay ?? leg.day;
        if (day <= asOf || day > to) continue;
        const item = toItem(payment, dueDate, leg.cents, day);
        linkedTransferItems.push({
          ...item,
          accountId: leg.accountId,
          expected: false,
          linkedBookingMismatch: false,
          source: { ...item.source, id: `${id}|${leg.bookingId}`, bookingId: leg.bookingId },
        });
      }
    }
  };
  // Stored obligations survive changes to the recurring schedule. A future-dated linked debit
  // uses the actual booking's date, account and amount until it is included in cash.
  const storedItems = stored.flatMap((o): SourcedForecastItem[] => {
    const payment = payments.get(o.paymentId);
    const key = `${o.paymentId}|${o.dueDate}`;
    if (!payment || replaced.has(key)) return [];
    const mark = f.planMarks.get(key);
    if (typeof mark === 'object') {
      if (mark.bookingId) addLinkedTransfers(payment, o.dueDate, mark.bookingId);
      const wholePair = mark.bookingId ? wholePairByBooking.get(mark.bookingId) : undefined;
      const cashDay = (wholePair && transitDebitDay(wholePair)) ?? mark.settledOn;
      if (cashDay <= asOf || cashDay > to) return [];
      if (mark.accountId === null || !cashIds.has(mark.accountId) || mark.cents === null) return [];
      const externalCents =
        mark.cents - (mark.bookingId ? (internalTransferCents.get(mark.bookingId) ?? 0) : 0);
      if (externalCents === 0) return [];
      const item = toItem(payment, o.dueDate, externalCents, cashDay);
      // A future debit without its other leg yet; a recorded pair was added above.
      return externalCents === mark.cents && !wholePair ? withTarget(payment, item) : [item];
    }
    if (
      payment.kind !== 'outflow' ||
      o.status !== 'expected' ||
      o.dueDate > asOf ||
      !onCashAccount(payment.accountId)
    )
      return [];
    const amount = forecastOccurrenceCents(f, payment, o.dueDate, o.cents, asOf, false);
    if (amount === null)
      recordMissingFx(
        payment,
        o.dueDate,
        versionOn(f.versions.get(payment.id) ?? [], o.dueDate)!.currency,
      );
    return amount === null ? [] : withTarget(payment, toItem(payment, o.dueDate, amount));
  });
  const scheduledItems = scheduled(f, asOf, to, asOf, {
    applyIncomePauses: true,
    onMissingFx: (payment, dueDate, currency) => {
      if (dueDate === asOf && payment.kind === 'inflow') return;
      if (typeof f.planMarks.get(`${payment.id}|${dueDate}`) !== 'object')
        recordMissingFx(payment, dueDate, currency);
    },
  });
  const recurringIncomeIds = new Set(
    f.payments
      .filter((payment) => {
        if (payment.kind !== 'inflow') return false;
        if (!payment.endDate) return true;
        const from = payment.startDate ?? f.versions.get(payment.id)?.[0]?.validFrom ?? asOf;
        return (
          dueDates(
            schedulePayment(payment, f.paymentLifecycles?.get(payment.id)),
            from,
            payment.endDate,
          ).length > 1
        );
      })
      .map((payment) => payment.id),
  );
  const previews = scheduledItems.flatMap((o): SourcedForecastItem[] => {
    const key = `${o.payment.id}|${o.dueDate}`;
    if (!o.onBudget || typeof f.planMarks.get(key) === 'object') return [];
    if (o.dueDate === asOf && (o.payment.kind === 'inflow' || byKey.has(key))) return [];
    return withTarget(o.payment, toItem(o.payment, o.dueDate, o.cents));
  });
  const statementItems: { item: SourcedForecastItem; internal: boolean }[] = statementForecastLegs(
    f.db,
    null,
    to,
    cashIds,
  ).flatMap((leg) => {
    const internal =
      leg.counterpartyAccountId !== undefined && cashIds.has(leg.counterpartyAccountId);
    if (leg.day <= asOf && (leg.bookingId !== null || (!internal && leg.cents >= 0))) return [];
    return [
      {
        item: {
          accountId: leg.accountId,
          source: {
            kind: leg.kind === 'settlement' ? 'cardPayment' : 'cardCredit',
            id: leg.id,
            dueDay: leg.day,
            ...(leg.bookingId ? { bookingId: leg.bookingId } : {}),
          },
          expected: false,
          day: leg.day,
          cents: leg.cents,
          kind: 'event' as const,
          label: leg.kind === 'settlement' ? 'Abrechnungsausgleich' : 'Ausgabengutschrift',
        },
        internal,
      },
    ];
  });
  // Future cash already recorded in the ledger is a payment too. Linked expectations,
  // statement settlements and paired transfers below already represent their booking IDs.
  const representedBookingIds = new Set(
    [
      ...previews,
      ...storedItems,
      ...linkedTransferItems,
      ...statementItems.map(({ item }) => item),
    ].flatMap((item) => (item.source.bookingId ? [item.source.bookingId] : [])),
  );
  const futureBookings = f.db
    .select()
    .from(booking)
    .where(isNull(booking.deletedAt))
    .all()
    .flatMap((row): SourcedForecastItem[] => {
      if (!cashIds.has(row.accountId) || representedBookingIds.has(row.id)) return [];
      const pair = pairsByBooking.get(row.id)?.[0]?.[1];
      const day = (pair && transitDebitDay(pair)) ?? row.date;
      if (day <= asOf || day > to || row.amountCents === 0) return [];
      return [
        {
          accountId: row.accountId,
          source: { kind: 'booking', id: row.id, dueDay: row.date, bookingId: row.id },
          expected: false,
          day,
          cents: row.amountCents,
          kind: row.amountCents > 0 ? 'income' : 'fixed',
          label: row.memo ?? 'Buchung',
        },
      ];
    });
  const datedItems: SourcedForecastItem[] = [
    ...previews,
    ...storedItems,
    ...futureBookings,
    ...f.plannedEvents
      .filter((e) => {
        const a = e.accountId ? f.accounts.find((x) => x.id === e.accountId) : undefined;
        return e.enabled && (e.accountId === null || (a && isLiquidityAccount(a, asOf)));
      })
      .flatMap((event) =>
        plannedEventOccurrences(event, addDays(asOf, 1), to).map((e) => ({
          accountId: event.accountId,
          source: { kind: 'plannedEvent' as const, id: e.eventId, dueDay: e.date },
          expected: e.amountCents > 0,
          day: e.date,
          cents: e.amountCents,
          kind: 'event' as const,
          label: e.name,
        })),
      ),
  ];
  const last3 = monthsBetween(addMonths(ref, -2), ref);
  // The plan: the targets in force in each month; months without targets use the last 3 months.
  const variable = f.categories.filter((c) => c.kind === 'variable');
  const targetsIn = (month: string) =>
    variable.flatMap((c) => {
      const t = targetOf(f, c.id, month);
      return t?.kind === 'monthly' && t.amountCents > 0 ? [{ id: c.id, ...t }] : [];
    });
  // Payments the forecast deducts by date leave the variable rate, or they would count twice (#1456).
  const datedAhead = scheduledItems.filter(
    (o) =>
      o.onBudget &&
      o.category?.kind === 'variable' &&
      o.cents < 0 &&
      // A transfer inside the budget spends nothing.
      !(o.payment.targetAccountId && cashIds.has(o.payment.targetAccountId)),
  );
  const datedPayments = [...new Set(datedAhead.map((o) => o.payment))].map((payment) => {
    const dates = datedAhead.filter((o) => o.payment === payment);
    return { payment, dates, categoryId: dates[0]!.category!.id };
  });
  /** What dated payments take from a target of `cycle` months that applies in `month`. */
  const datedShare = (categoryId: string, month: string, cycle = 1) => {
    let twelfths = 0;
    for (const { payment, dates } of datedPayments.filter((p) => p.categoryId === categoryId)) {
      const ended = payment.endDate !== null && payment.endDate <= to;
      const [first, last] = [monthOf(dates[0]!.dueDate), monthOf(dates.at(-1)!.dueDate)];
      if (ended && dates.length === 1) {
        if (first <= month && first > addMonths(month, -cycle)) twelfths -= dates[0]!.cents * 12;
        continue;
      }
      const every = {
        weekly: 1,
        monthly: payment.intervalMonths ?? 1,
        quarterly: 3,
        semiannual: 6,
        yearly: 12,
      }[payment.rhythm];
      // This month's date can be over already: the payment still belongs to the month.
      const starts = addMonths(first, -every);
      if (month < starts || (month === starts && month !== cur) || (ended && month > last))
        continue;
      const next = dates.find((o) => monthOf(o.dueDate) >= month) ?? dates.at(-1)!;
      let cents = next.cents;
      if (payment.rhythm === 'weekly') {
        // A whole month: this one and the last one are cut off by the forecast.
        const whole =
          month === cur
            ? addMonths(cur, 1)
            : month >= monthOf(to)
              ? addMonths(monthOf(to), -1)
              : month;
        cents = dates
          .filter((o) => monthOf(o.dueDate) === (ended && whole > last ? month : whole))
          .reduce((sum, o) => sum + o.cents, 0);
      }
      twelfths -= payment.intervalMonths
        ? mulDivRound(cents * cycle, 12, payment.intervalMonths)
        : cents * cycle * (12 / every);
    }
    return roundDivCents(twelfths, 12);
  };
  const variableByDay: Record<string, number> = {};
  /** The monthly rate; a target with a due date is spent whole on that day instead (#1456). */
  const plannedRate = (month: string, targets: ReturnType<typeof targetsIn>) =>
    targets.reduce((sum, t) => {
      if (t.everyMonths === 1 || !t.targetDate) {
        const share = roundDivCents(t.amountCents, t.everyMonths);
        return sum + Math.max(0, share - datedShare(t.id, month));
      }
      const due = monthOf(t.targetDate);
      if (month < due || (monthsBetween(due, month).length - 1) % t.everyMonths !== 0) return sum;
      const end = lastDayOfMonth(month);
      const day = [`${month}-${t.targetDate.slice(8)}`, end].sort()[0]!;
      if (day <= asOf) return sum;
      // Already spent this month: only the rest is still to come.
      const paid =
        month === cur
          ? Math.max(
              0,
              spent(f, cur, (c) => c.id === t.id),
            )
          : 0;
      const open = t.amountCents - paid - datedShare(t.id, month, t.everyMonths);
      if (open > 0) variableByDay[day] = (variableByDay[day] ?? 0) + open;
      return sum;
    }, 0);
  const averageRate = () => {
    const monthly = last3.map((m) => spent(f, m, (c) => c.kind === 'variable'));
    // Only what was really booked for these payments, in the payment's own category.
    const categoryOf = new Map(datedAhead.map((o) => [o.payment.id, o.category!.id]));
    const paid = new Map<string, { categoryId: string; cents: number }>();
    for (const [key, mark] of f.planMarks) {
      const categoryId = categoryOf.get(key.slice(0, key.lastIndexOf('|')));
      if (!categoryId || typeof mark !== 'object' || !mark.bookingId) continue;
      const entry = paid.get(mark.bookingId) ?? { categoryId, cents: 0 };
      entry.cents += Math.max(0, -(mark.cents ?? 0));
      paid.set(mark.bookingId, entry);
    }
    // Dates from before the links existed: the exact amount in the same category, account and window.
    const reference = f.ledgerSplits.filter(
      (split) => split.categoryId && last3.includes(monthOf(split.date)),
    );
    for (const o of scheduled(f, `${last3[0]!}-01`, lastDayOfMonth(ref), asOf)) {
      const categoryId = categoryOf.get(o.payment.id);
      if (!categoryId || typeof f.planMarks.get(`${o.payment.id}|${o.dueDate}`) === 'object')
        continue;
      const match = reference.find(
        (split) =>
          split.bookingId &&
          !paid.has(split.bookingId) &&
          split.categoryId === categoryId &&
          split.accountId === o.payment.accountId &&
          split.amountCents === o.cents &&
          split.date >= addDays(o.dueDate, -o.payment.dateWindowDays) &&
          split.date <= addDays(o.dueDate, o.payment.dateWindowDays),
      );
      if (match?.bookingId) paid.set(match.bookingId, { categoryId, cents: -o.cents });
    }
    const inCategory = new Map<string, number>();
    for (const split of reference) {
      if (!split.bookingId || paid.get(split.bookingId)?.categoryId !== split.categoryId) continue;
      inCategory.set(split.bookingId, (inCategory.get(split.bookingId) ?? 0) - split.amountCents);
    }
    for (const [bookingId, cents] of inCategory)
      monthly[0]! -= Math.min(Math.max(0, cents), paid.get(bookingId)!.cents);
    return Math.max(0, averageCents(monthly));
  };
  const variableBasis: Record<string, 'targets' | 'average'> = {};
  const variableByMonth: Record<string, number> = {};
  let average: number | undefined;
  for (const month of monthsBetween(cur, addMonths(monthOf(to), 1))) {
    const targets = targetsIn(month);
    variableBasis[month] = targets.length > 0 ? 'targets' : 'average';
    variableByMonth[month] =
      targets.length > 0 ? plannedRate(month, targets) : (average ??= averageRate());
  }
  const variableMonthlyCents = variableByMonth[cur]!;
  const cashAccounts = budgetAccounts.map((a) => ({
    id: a.id,
    name: a.name,
    balanceCents: nw.byAccount[a.id] ?? 0,
    overdraftLimitCents: a.overdraftLimitCents,
  }));
  const openOutflows = [
    // Preserve the lead's existing expected/linked-obligation contract. Raw future
    // ledger cash is additive forecast evidence, never an inferred expectation link.
    ...datedItems.filter((item) => item.source.kind !== 'booking'),
    ...statementItems.filter(({ internal }) => !internal).map(({ item }) => item),
  ]
    .flatMap((item, index): OpenOutflow[] => {
      if (item.cents >= 0 || item.internalTransfer) return [];
      const key = item.ref && `${item.ref.paymentId}|${item.ref.dueDate}`;
      return [
        {
          id: key ? (byKey.get(key)?.id ?? key) : `forecast-event-${index}`,
          label: item.label ?? '',
          day: item.day,
          cents: -item.cents,
        },
      ];
    })
    .sort((a, b) => a.day.localeCompare(b.day) || a.label.localeCompare(b.label));
  const forecastItems = [
    ...statementItems.map(({ item }) => item),
    ...datedItems,
    ...linkedTransferItems,
  ];
  const dayZeroItems = forecastItems
    .filter((item) => item.day <= asOf)
    .map((item) => ({ ...item, day: asOf }));
  const items = forecastItems.filter((item) => item.day > asOf);
  const accountDayZeroItems = [
    ...dayZeroItems,
    ...scheduledItems
      .filter(
        ({ payment, dueDate, cents, onBudget }) =>
          onBudget &&
          onCashAccount(payment.accountId) &&
          dueDate === asOf &&
          payment.kind === 'inflow' &&
          cents > 0 &&
          typeof f.planMarks.get(`${payment.id}|${dueDate}`) !== 'object',
      )
      .map(({ payment, dueDate, cents }) => toItem(payment, dueDate, cents)),
  ];
  return {
    accountLiquidity: {
      startDay: asOf,
      through: addDays(nextPayday(asOf).day, 30),
      missingFx,
      accounts: cashAccounts.map(({ id, name, balanceCents, overdraftLimitCents }) => {
        // Open recurring receipts bound the alert; one-date schedules are one-off income.
        // Include today even though the legacy household forecast omits day-zero income.
        const nextSafeInflowDay = scheduledItems
          .filter(
            ({ payment, dueDate, cents }) =>
              payment.accountId === id &&
              payment.kind === 'inflow' &&
              cents > 0 &&
              recurringIncomeIds.has(payment.id) &&
              typeof f.planMarks.get(`${payment.id}|${dueDate}`) !== 'object',
          )
          .map((item) => item.dueDate)
          .sort()[0];
        return {
          id,
          name,
          paymentAccount: isPaymentAccount(
            budgetAccounts.find((account) => account.id === id)!,
            asOf,
          ),
          balanceCents,
          overdraftLimitCents,
          ...(nextSafeInflowDay ? { nextSafeInflowDay } : {}),
        };
      }),
      items,
      dayZeroItems: accountDayZeroItems,
      variableMonthlyCents,
      variableByMonth,
      variableByDay,
    },
    accountItems: [...accountDayZeroItems, ...items],
    cashAccounts,
    openOutflows,
    missingFx,
    through: to,
    dayZeroItems,
    startDay: asOf,
    // Projected day zero deducts open obligations already due; the cash balance does not.
    startCents:
      cashAccounts.reduce((sum, a) => sum + a.balanceCents, 0) +
      forecastItems.filter((item) => item.day <= asOf).reduce((sum, item) => sum + item.cents, 0),
    items: items.filter((item) => item.source.kind !== 'booking'),
    variableMonthlyCents,
    variableByMonth,
    variableByDay,
    variableBasis,
    lastResortCents: overdraftLastResort(cashAccounts),
  };
}

/** Planned variable spending of a month: its rate and the targets that fall due in it. */
export const variableOfMonth = (
  v: Pick<ReturnType<typeof forecastInputs>, 'variableByMonth' | 'variableByDay'>,
  month: string,
): number =>
  Object.entries(v.variableByDay)
    .filter(([day]) => monthOf(day) === month)
    .reduce((sum, [, cents]) => sum + cents, v.variableByMonth[month]!);

/** R16 alone needs the selected Anlagebasis, not valuations of unrelated accounts. */
export function freedomRuleInput(
  db: Executor,
  asOf: string,
  facts = loadFacts(db, asOf),
  current = allocationInputsAsOf(db, asOf),
): RuleInputs['freedom'] {
  const ref = referenceMonth(asOf);
  if (!facts.budgetByMonth.has(monthOf(asOf)) && !facts.budgetByMonth.has(ref)) return null;
  const progressAt = (day: string, refMonth: string) => {
    const invested = (day === asOf ? current : allocationInputsAsOf(db, day)).valueCents;
    if (invested === null || !Number.isSafeInteger(invested)) return null;
    try {
      return { invested, spend: freedomExpenses(facts, refMonth) };
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return null;
    }
  };
  const now = progressAt(asOf, ref);
  if (!now) return null;
  const previousRef = addMonths(ref, -3);
  const previousDay = lastDayOfMonth(previousRef);
  const previous =
    facts.budgetByMonth.has(previousRef) && previousDay >= facts.firstMonth
      ? progressAt(previousDay, previousRef)
      : null;
  return {
    investedCents: now.invested,
    annualSpendCents: now.spend,
    previousProgressBp:
      previous && previous.spend > 0
        ? freedomProgressBp(previous.invested, freedomTargetCents(previous.spend))
        : null,
  };
}

/** The unchanged R06/R08 facts, independently readable without portfolio policy. */
export function debtServiceRuleInputs(
  f: RuleFacts,
  asOf: string,
  byAccount: Readonly<Record<string, number>>,
): Pick<RuleInputs, 'cards' | 'loanPaymentsMonthlyCents' | 'netIncomeMonthlyCents'> {
  const ref = referenceMonth(asOf);
  const cur = monthOf(asOf);
  const accounts = f.accounts.filter((a) => a.openingDate <= asOf);
  const cats = catById(f);
  const onBudget = new Set(accounts.filter((a) => a.onBudget).map((a) => a.id));
  const curEnvelopes = f.budgetByMonth.get(cur)?.envelopes ?? {};
  const outflows = f.payments.filter((p) => p.kind === 'outflow');
  const isMinimumDebt = (c: CategoryRow | undefined) => c?.kind === 'debt' && (c.stage ?? 1) === 1;
  const isDebt = (p: PaymentRow) => (p.categoryId ? isMinimumDebt(cats.get(p.categoryId)) : false);
  const refAlloc = allocOf(f, ref);
  const netIncome = refAlloc ? netIncomeOf(refAlloc) : null;
  const balances = new Map(accounts.map((a) => [a.id, byAccount[a.id] ?? 0] as const));
  const cards: CardBalance[] = f.categories.flatMap((c) => {
    if (c.kind !== 'card_payment' || !c.cardAccountId) return [];
    const balance = balances.get(c.cardAccountId);
    if (balance === undefined) return [];
    return [
      {
        id: c.cardAccountId,
        owedCents: Math.max(0, -balance),
        availableCents: curEnvelopes[c.id]?.availableCents ?? 0,
      },
    ];
  });
  const debtAccounts = accounts.filter(
    (a) =>
      a.closedAt === null &&
      (a.type === 'loan' ||
        a.role === 'debt' ||
        (a.type === 'credit_card' &&
          cards.some((c) => c.id === a.id && c.owedCents > c.availableCents))) &&
      (byAccount[a.id] ?? 0) < 0,
  );
  const debtIds = new Set(debtAccounts.map((a) => a.id));
  const scheduledDebt = outflows.filter(isDebt).reduce((s, p) => s + monthlyAmount(f, p, asOf), 0);
  // Historical principal repayments to debt accounts are a lower bound, not another schedule.
  const recordedDebt = f.ledgerSplits
    .filter(
      (s) =>
        monthOf(s.date) === ref &&
        s.transferAccountId != null &&
        debtIds.has(s.transferAccountId) &&
        s.categoryId != null &&
        isMinimumDebt(cats.get(s.categoryId)) &&
        s.amountCents < 0 &&
        onBudget.has(s.accountId),
    )
    .reduce((sum, s) => sum - s.amountCents, 0);
  const knownDebtPayment = scheduledDebt > 0 ? scheduledDebt : recordedDebt;
  const loanPaymentsMonthlyCents =
    debtAccounts.length > 0 && knownDebtPayment === 0 ? null : knownDebtPayment;
  return {
    cards,
    loanPaymentsMonthlyCents,
    netIncomeMonthlyCents: netIncome !== null && netIncome > 0 ? netIncome : null,
  };
}

export function ruleInputs(
  db: Executor,
  asOf: string,
  facts?: RuleFacts,
  includeBooks = true,
): RuleInputs {
  const f = facts ?? loadFacts(db, asOf);
  const cur = monthOf(asOf);
  const ref = referenceMonth(asOf);
  const hasBudget = f.budgetByMonth.has(cur) || f.budgetByMonth.has(ref);
  const nw = netWorthAsOf(db, asOf);
  const live = (a: AccountRow) => a.openingDate <= asOf;
  const accounts = f.accounts.filter(live);
  const cats = catById(f);
  const window12 = monthsBetween(addMonths(ref, -11), ref);

  // R01, R08, R10, R11
  const allocByMonth: Record<string, AllocMonth> = {};
  for (const m of window12) {
    const a = allocOf(f, m);
    if (a) allocByMonth[m] = a;
  }

  // R02
  const emergency = hasBudget
    ? {
        reserveCents: accounts
          .filter((a) => a.role === 'reserve')
          .reduce((s, a) => s + (nw.byAccount[a.id] ?? 0), 0),
        needSpending: monthsBetween(addMonths(ref, -11), ref).map((month) => ({
          month,
          cents: spent(f, month, (c) => c.class === 'need'),
        })),
        firstMonth: f.firstMonth,
      }
    : null;

  // R03: spending and income of the budget accounts; transfers between them are no events
  const onBudget = new Set(accounts.filter((a) => a.onBudget).map((a) => a.id));
  const moneyEvents: MoneyEvent[] = [
    ...accounts
      .filter((a) => a.onBudget && a.openingBalanceCents > 0)
      .map((a) => ({ day: a.openingDate, cents: a.openingBalanceCents })),
    ...f.ledgerSplits
      .filter(
        (s) =>
          s.date <= asOf &&
          onBudget.has(s.accountId) &&
          !(s.transferAccountId != null && onBudget.has(s.transferAccountId)),
      )
      .map((s) => ({ day: s.date, cents: s.amountCents })),
  ];

  // R04: the Zukunft envelopes against the salary days
  const since = `${addMonths(cur, -11)}-01`;
  const salaryDays = [
    ...new Set(
      f.incomeSplits
        .filter(
          (s) =>
            s.incomeTypeId === INCOME_TYPES.salary.id &&
            s.cents > 0 &&
            s.day >= since &&
            s.day <= asOf,
        )
        .map((s) => s.day),
    ),
  ].sort();
  const futureIds = new Set(f.categories.filter((c) => c.class === 'future').map((c) => c.id));
  const assignments: AssignmentEvent[] = [];
  for (const salaryDay of salaryDays) {
    const month = monthOf(salaryDay);
    for (const row of f.assignedRows.filter(
      (r) => r.month === month && futureIds.has(r.categoryId),
    )) {
      const events = f.assignmentAudit.filter(
        (e) => e.categoryId === row.categoryId && e.month === month,
      );
      for (const e of events)
        assignments.push({
          day: e.day < salaryDay ? salaryDay : e.day,
          class: 'future',
          amountCents: e.cents,
        });
      const rest = row.cents - events.reduce((s, e) => s + e.cents, 0);
      // Without a change log the month's assignment counts as made on the salary day.
      if (rest !== 0) assignments.push({ day: salaryDay, class: 'future', amountCents: rest });
    }
  }
  const curEnvelopes = f.budgetByMonth.get(cur)?.envelopes ?? {};
  let zukunftTarget = 0;
  for (const c of f.categories) {
    if (c.class !== 'future') continue;
    const target = targetOf(f, c.id, cur);
    const env = curEnvelopes[c.id];
    if (target && env)
      zukunftTarget += targetNeed(target, {
        month: cur,
        carryCents: env.carryCents,
        assignedCents: 0,
        refill: false,
      }).goalCents;
  }
  const payYourself =
    salaryDays.length > 0 ? { salaryDays, assignments, targetCents: zukunftTarget } : null;

  // R05, R06
  const sinkingFunds: SinkingFund[] = f.categories.flatMap((c) => {
    const target = targetOf(f, c.id, cur);
    const env = curEnvelopes[c.id];
    if (c.kind !== 'periodic' || !target || !env) return [];
    return [
      {
        id: c.id,
        target,
        envelope: {
          month: cur,
          carryCents: env.carryCents,
          assignedCents: env.assignedCents,
          refill: false,
        },
      },
    ];
  });
  const { cards, loanPaymentsMonthlyCents, netIncomeMonthlyCents } = debtServiceRuleInputs(
    f,
    asOf,
    nw.byAccount,
  );

  const forecast = hasBudget ? forecastInputs(f, asOf, nw) : null;

  // R08, R10: contractual payments in force
  const outflows = f.payments.filter((p) => p.kind === 'outflow');
  // Debt categories in waterfall stage 1 are the contractual minimum rate; later stages are
  // extra repayments (Sondertilgung).
  const isMinimumDebt = (c: CategoryRow | undefined) => c?.kind === 'debt' && (c.stage ?? 1) === 1;
  const bindingOf = (p: PaymentRow) => {
    const cat = cats.get(p.categoryId ?? '');
    return contractBinding(
      { ...p, categoryKind: cat?.kind ?? null, categoryStage: cat?.stage ?? null },
      asOf,
    );
  };
  const fixedCosts =
    outflows.length > 0
      ? {
          fixedMonthlyCents: outflows
            .filter((p) => bindingOf(p) === 'fixed')
            .reduce((s, p) => s + monthlyAmount(f, p, asOf), 0),
          periodicAnnualCents: outflows
            .filter((p) => bindingOf(p) === 'periodic')
            .reduce((s, p) => s + yearlyAmount(f, p, asOf), 0),
        }
      : null;

  // R09
  const loans: (DebtLoan & { name: string })[] = accounts
    .filter((a) => a.type === 'loan' && a.closedAt === null)
    .map((a) => ({
      id: a.id,
      name: a.name,
      rateBp: a.interestRateBp ?? 0,
      balanceCents: Math.max(0, -(nw.byAccount[a.id] ?? 0)),
    }));
  const debt = {
    loans,
    extraRepayments: window12.concat(cur === ref ? [] : [cur]).map((month) => ({
      month,
      cents: Math.max(
        0,
        spent(f, month, (c) => c.kind === 'debt' && !isMinimumDebt(c)),
      ),
    })),
    investingAssignedCents: f.categories
      .filter((c) => c.kind === 'invest')
      .reduce((s, c) => s + Math.max(0, curEnvelopes[c.id]?.assignedCents ?? 0), 0),
  };

  // R11: 24 full months of income and consumption
  const flows: MonthFlow[] = [];
  for (const month of monthsBetween(addMonths(ref, -23), ref)) {
    const a = allocOf(f, month);
    if (!a) continue;
    flows.push({
      month,
      incomeCents: netIncomeOf(a),
      spendingCents: spent(f, month, (c) => c.class === 'need' || c.class === 'want'),
    });
  }

  // R12: special payments (Sonderzahlung, Geschenk) and what is left in "Zu verteilen"
  const windfallTypes = new Set<string>([INCOME_TYPES.special.id, INCOME_TYPES.gift.id]);
  const windfall = monthsBetween(addMonths(cur, -11), cur).flatMap((month) => {
    const splits = f.incomeSplits.filter((s) => monthOf(s.day) === month && s.day <= asOf);
    const wind = splits.filter((s) => windfallTypes.has(s.incomeTypeId));
    const windfallCents = wind.reduce((s, x) => s + x.cents, 0);
    if (windfallCents <= 0) return [];
    const lastDay = wind.reduce((d, s) => (s.day > d ? s.day : d), '');
    // Income that arrived after the windfall (the salary at month end) cannot be distributed yet.
    const laterIncome = splits.filter((s) => s.day > lastDay).reduce((a, s) => a + s.cents, 0);
    const bm = f.budgetByMonth.get(month);
    return [
      {
        month,
        windfallCents,
        undistributedCents: Math.min(
          windfallCents,
          Math.max(0, (bm?.toBeAssignedCents ?? 0) - laterIncome),
        ),
        assignedByCategory: Object.fromEntries(
          Object.entries(bm?.envelopes ?? {}).map(([id, e]) => [id, e.assignedCents]),
        ),
      },
    ];
  });

  // R13 to R15: positions valued on the day; platform ownership comes from the holding account.
  const allocationInputs = allocationInputsAsOf(db, asOf);
  const positions = allocationInputs.positions;
  const portfolioRiskPolicy = resolvePortfolioRiskPolicy(db, asOf, allocationInputs.valueCents);
  const classTargets = portfolioRiskPolicy.targets;

  const freedom = freedomRuleInput(db, asOf, f, allocationInputs);

  return {
    asOf,
    ...(includeBooks ||
    db
      .select()
      .from(rule)
      .all()
      .some((r) => r.enabled && BOOK_RULE_CODES.some((code) => code === r.code))
      ? { books: bookInputs(f, asOf, ref, nw, includeBooks) }
      : {}),
    refMonth: ref,
    allocByMonth: Object.keys(allocByMonth).length > 0 ? allocByMonth : null,
    emergency,
    moneyEvents,
    payYourself,
    sinkingFunds,
    cards,
    forecast,
    netIncomeMonthlyCents,
    loanPaymentsMonthlyCents,
    fixedCosts,
    debt,
    flows,
    windfall,
    positions,
    classTargets,
    portfolioRiskPolicy,
    allocationQuality: allocationInputs.quality,
    names: {
      assetClasses: f.classNames,
      securities: Object.fromEntries([...f.securities.values()].map((s) => [s.id, s.name])),
      platforms: f.platformNames,
    },
    freedom,
  };
}

/** Read-only R02/R11 budget facts without requiring unrelated wealth valuations or policy. */
export function healthBudgetInputs(facts: RuleFacts, asOf: string) {
  const ref = referenceMonth(asOf);
  const from = facts.firstMonth > addMonths(ref, -11) ? facts.firstMonth : addMonths(ref, -11);
  const months = from <= ref ? monthsBetween(from, ref) : [];
  return {
    refMonth: ref,
    firstMonth: facts.firstMonth,
    months,
    complete: months.length > 0 && months.every((month) => facts.budgetByMonth.has(month)),
    flows: months.map((month) => {
      const allocation = allocOf(facts, month);
      return allocation
        ? {
            month,
            incomeCents: netIncomeOf(allocation),
            spendingCents: spent(facts, month, (c) => c.class === 'need' || c.class === 'want'),
          }
        : null;
    }),
    needSpending: months.map((month) => ({
      month,
      cents: spent(facts, month, (c) => c.class === 'need'),
    })),
  };
}
