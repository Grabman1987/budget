import { isLiquidityAccount } from './liquidity-account';
import {
  addDays,
  daysBetween,
  nextPayday,
  accountLiquidityForecast,
  horizonDays,
  liquidityReport,
  liquidityPlan,
  type CashRow,
  type LiquidityPlan,
  monthOf,
  PriceUnavailableError,
  plannedEventOccurrences,
  roundDivCents,
  versionOn,
  type EventRecurrence,
  type LiquidityHorizon,
  type LiquidityLeverId,
  type LiquidityReport,
  type RepaymentTarget,
} from '@budget/domain';
import { asc, isNull } from 'drizzle-orm';
import {
  INCOME_TYPES,
  account,
  category,
  expectedPayment,
  incomePause,
  plannedEvent,
} from '../schema';
import { withGroup, type AuditContext } from './audit';
import { createEntity, getEntity, restoreEntity, softDeleteEntity, updateEntity } from './entities';
import { CategoryRuleError, EntityNotFoundError, MissingFxRateError } from './errors';
import { investableAmountAsOf } from './heute';
import { listLoanRateChanges } from './loan-planning';
import { netWorthValuationAsOf } from './portfolio';
import {
  forecastInputs,
  loadFacts,
  scheduled,
  variableOfMonth,
  type RuleFacts,
} from './rule-inputs';
import { runInTransaction, type Executor } from './types';

/**
 * Report 3.1 Liquiditätsprognose: reads what the forecast needs from the ledger (the same
 * `forecastInputs` as rule R07 and the Heute chart: start balance of the budget accounts, expected
 * payments, planned events, planned variable spending) and hands it to `liquidityReport`. The
 * planned events live in the `planned_event` table; their writes are audited and undoable.
 */

type EventRow = typeof plannedEvent.$inferSelect;

export type PlannedEventStatus =
  'in_horizon' | 'later' | 'past' | 'off_budget' | 'disabled' | 'unknown_account';

export interface PlannedEventView {
  id: string;
  name: string;
  /** `YYYY-MM-DD` */
  date: string;
  /** Signed cents: expense negative, income positive. */
  amountCents: number;
  accountId: string | null;
  accountName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  recurrence: EventRecurrence;
  recurrenceMonths: number[];
  recurrenceUntil: string | null;
  enabled: boolean;
  note: string | null;
  status: PlannedEventStatus;
}

export interface LiquidityReportView {
  whatIf?: LiquidityPlan | null;
  accountLiquidity: ReturnType<typeof accountLiquidityForecast> | null;
  repaymentComparison?: {
    funding: ReturnType<typeof investableAmountAsOf>;
    debts: RepaymentTarget[];
  };
  asOf: string;
  /** False without a budget account: there is nothing to forecast. */
  available: boolean;
  report: LiquidityReport | null;
  /** The variable spending per month behind the curve, and where it comes from (#1456). */
  variable?: VariableView & { next?: VariableView };
  events: PlannedEventView[];
  incomePauses: IncomePauseView[];
  /** Letzte Reserve (Dispo): shown next to the start balance, never counted. */
  lastResortCents: number;
  budgetAccounts: { id: string; name: string }[];
}

export interface IncomePauseView {
  id: string;
  sourceId: string;
  sourceName: string | null;
  startDate: string;
  endDate: string;
  sourceState: 'active' | 'inactive' | 'deleted' | 'missing';
  coverage:
    | 'applied'
    | 'outside_horizon'
    | 'outside_budget'
    | 'foreign_currency'
    | 'zero_amount'
    | 'no_scheduled_occurrence';
  /** Scheduled, date-shifted cash rows actually removed from this budget forecast. */
  suppressedOccurrences: { dueDate: string; amountCents: number }[];
  /** Scheduled rows that the EUR pause intentionally leaves unchanged. */
  unchangedOccurrences: {
    dueDate: string;
    currency: string;
    reason: 'foreign_currency' | 'zero_amount';
    amountCents: number | null;
  }[];
  /** Rows removed inside the report's six-month verdict window, even if the chart is shorter. */
  verdictSuppressedOccurrences: { dueDate: string; amountCents: number }[];
}

export interface LiquidityReportOptions {
  horizon: LiquidityHorizon;
  levers: ReadonlyArray<LiquidityLeverId>;
  includeRepaymentComparison?: boolean;
  includeWhatIf?: boolean;
}

function incomePausesView(
  db: Executor,
  facts: RuleFacts,
  asOf: string,
  horizon: number,
  verdictEnd: string,
): IncomePauseView[] {
  const from = addDays(asOf, 1);
  const to = addDays(asOf, horizon);
  const through = verdictEnd > to ? verdictEnd : to;
  const pauses = db
    .select()
    .from(incomePause)
    .where(isNull(incomePause.deletedAt))
    .orderBy(asc(incomePause.startDate), asc(incomePause.expectedPaymentId), asc(incomePause.id))
    .all();
  const paymentRows = db.select().from(expectedPayment).all();
  const baseline = scheduled(facts, from, through, asOf);
  const adjusted = scheduled(facts, from, through, asOf, { applyIncomePauses: true });

  return pauses.map((pause) => {
    const payment = paymentRows.find((row) => row.id === pause.expectedPaymentId);
    const sourceState: IncomePauseView['sourceState'] = !payment
      ? 'missing'
      : payment.deletedAt !== null
        ? 'deleted'
        : (payment.startDate !== null && payment.startDate > asOf) ||
            (payment.endDate !== null && payment.endDate < asOf)
          ? 'inactive'
          : 'active';
    const sourceRows = baseline.filter(
      (row) =>
        row.payment.id === pause.expectedPaymentId &&
        row.dueDate >= pause.startDate &&
        row.dueDate <= pause.endDate,
    );
    const budgetRows = sourceRows.filter((row) => row.onBudget);
    const actuallySuppressed = budgetRows.flatMap((row) => {
      const projected = adjusted.find(
        (candidate) => candidate.payment.id === row.payment.id && candidate.dueDate === row.dueDate,
      );
      return row.cents !== 0 && projected?.cents === 0
        ? [{ dueDate: row.dueDate, amountCents: row.cents }]
        : [];
    });
    const suppressedOccurrences = actuallySuppressed.filter((row) => row.dueDate <= to);
    const verdictSuppressedOccurrences = actuallySuppressed.filter(
      (row) => row.dueDate <= verdictEnd,
    );
    const unchangedOccurrences: IncomePauseView['unchangedOccurrences'] = [];
    for (const row of budgetRows) {
      if (actuallySuppressed.some((suppressed) => suppressed.dueDate === row.dueDate)) continue;
      const version = versionOn(facts.versions.get(row.payment.id) ?? [], row.dueDate);
      if (version && version.currency !== 'EUR')
        unchangedOccurrences.push({
          dueDate: row.dueDate,
          currency: version.currency,
          reason: 'foreign_currency',
          amountCents: null,
        });
      if (version?.currency === 'EUR' && row.cents === 0)
        unchangedOccurrences.push({
          dueDate: row.dueDate,
          currency: 'EUR',
          reason: 'zero_amount',
          amountCents: 0,
        });
    }
    const outsideHorizon = pause.endDate < from || pause.startDate > to;
    const coverage: IncomePauseView['coverage'] =
      suppressedOccurrences.length > 0
        ? 'applied'
        : outsideHorizon
          ? 'outside_horizon'
          : sourceRows.length > 0 && budgetRows.length === 0
            ? 'outside_budget'
            : unchangedOccurrences.some((row) => row.reason === 'foreign_currency')
              ? 'foreign_currency'
              : unchangedOccurrences.length > 0
                ? 'zero_amount'
                : 'no_scheduled_occurrence';

    return {
      id: pause.id,
      sourceId: pause.expectedPaymentId,
      sourceName: payment?.name ?? null,
      startDate: pause.startDate,
      endDate: pause.endDate,
      sourceState,
      coverage,
      suppressedOccurrences,
      verdictSuppressedOccurrences,
      unchangedOccurrences,
    };
  });
}

/** Calendar plans can be read even when unrelated holdings cannot be valued. */
export function plannedEventsView(db: Executor, asOf: string, horizon = 365): PlannedEventView[] {
  const accounts = db.select().from(account).where(isNull(account.deletedAt)).all();
  const categories = db.select().from(category).where(isNull(category.deletedAt)).all();
  return db
    .select()
    .from(plannedEvent)
    .where(isNull(plannedEvent.deletedAt))
    .orderBy(asc(plannedEvent.date), asc(plannedEvent.name), asc(plannedEvent.id))
    .all()
    .map((e) => {
      const a = accounts.find((a) => a.id === e.accountId);
      const next = plannedEventOccurrences(e, addDays(asOf, 1), addDays(asOf, horizon));
      const nextStart = e.date > asOf ? e.date : addDays(asOf, 1);
      const nextEnd = nextStart >= '9998-12-31' ? '9999-12-31' : addDays(nextStart, 366);
      const hasFuture = plannedEventOccurrences(e, nextStart, nextEnd).length > 0;
      const status: PlannedEventStatus = !e.enabled
        ? 'disabled'
        : e.accountId !== null && !a
          ? 'unknown_account'
          : a &&
              (!a.onBudget || a.role !== 'budget' || a.openingDate > asOf || a.currency !== 'EUR')
            ? 'off_budget'
            : next.length
              ? 'in_horizon'
              : hasFuture
                ? 'later'
                : 'past';
      return {
        id: e.id,
        name: e.name,
        date: e.date,
        amountCents: e.amountCents,
        accountId: e.accountId,
        accountName: a?.name ?? null,
        categoryId: e.categoryId,
        categoryName: categories.find((c) => c.id === e.categoryId)?.name ?? null,
        enabled: e.enabled,
        note: e.note,
        recurrence: e.recurrence,
        recurrenceMonths: e.recurrenceMonths,
        recurrenceUntil: e.recurrenceUntil,
        status,
      };
    });
}

export function plannedEventAccounts(db: Executor, asOf: string) {
  return db
    .select()
    .from(account)
    .where(isNull(account.deletedAt))
    .all()
    .filter((a) => isLiquidityAccount(a, asOf))
    .map(({ id, name, type, onBudget, sortOrder, closedAt }) => ({
      id,
      name,
      type,
      onBudget,
      sortOrder,
      closedAt,
    }));
}

/** Same household scope as the report, including small payments omitted from its movement list. */
function whatIfPlan(
  facts: RuleFacts,
  inputs: ReturnType<typeof forecastInputs>,
  report: LiquidityReport,
) {
  const end = report.points.at(-1)!.day;
  if (end > inputs.through || inputs.missingFx.some((row) => row.dueDate <= end)) return null;
  const payments = new Map(facts.payments.map((p) => [p.id, p]));
  const earnings = new Set<string>([
    INCOME_TYPES.salary.id,
    INCOME_TYPES.side.id,
    INCOME_TYPES.special.id,
    INCOME_TYPES.other.id,
  ]);
  const rows: CashRow[] = inputs.cashAccounts.map((a) => ({
    day: report.startDay,
    accountId: a.id,
    label: a.name,
    cents: a.balanceCents,
  }));
  for (const item of [...inputs.dayZeroItems, ...inputs.items]) {
    if (item.day > end || (item.day > report.startDay && item.internalTransfer)) continue;
    if (item.linkedBookingMismatch) return null;
    const payment =
      item.ref && !item.source.bookingId && item.day > report.startDay
        ? payments.get(item.ref.paymentId)
        : undefined;
    const eur =
      payment && versionOn(facts.versions.get(payment.id) ?? [], item.day)?.currency === 'EUR';
    rows.push({
      day: item.day,
      label: item.label ?? 'Ohne Zuordnung',
      cents: item.cents,
      ...(item.source.bookingId ? { bookingId: item.source.bookingId } : {}),
      ...(eur &&
      item.expected &&
      item.cents > 0 &&
      payment.kind === 'inflow' &&
      earnings.has(payment.incomeTypeId ?? '')
        ? { incomeId: payment.id }
        : {}),
      ...(eur &&
      item.cents < 0 &&
      item.group === 'future' &&
      payment.rhythm === 'monthly' &&
      !inputs.cashAccounts.some((a) => a.id === payment.targetAccountId)
        ? { savingsId: payment.id }
        : {}),
    });
  }
  return liquidityPlan(report.points, rows, inputs);
}

export function liquidityReportView(
  db: Executor,
  asOf: string,
  options: LiquidityReportOptions,
): LiquidityReportView {
  const facts = loadFacts(db, asOf);
  const live = facts.accounts.filter((a) => a.openingDate <= asOf);
  const budgetAccounts = live.filter((a) => isLiquidityAccount(a, asOf));
  const hDays = horizonDays(options.horizon, asOf);
  const events = plannedEventsView(db, asOf, hDays);
  const accounts = budgetAccounts.map((a) => ({ id: a.id, name: a.name }));
  if (budgetAccounts.length === 0)
    return {
      asOf,
      available: false,
      accountLiquidity: null,
      report: null,
      events,
      incomePauses: incomePausesView(db, facts, asOf, hDays, asOf),
      lastResortCents: 0,
      budgetAccounts: accounts,
    };

  // Only the budget accounts feed the forecast: an unknown depot price cannot block it.
  const valuation = netWorthValuationAsOf(db, asOf);
  const byAccount = Object.fromEntries(
    budgetAccounts.map((a) => {
      const value =
        valuation.byAccount[a.id] ?? (Object.hasOwn(valuation.byAccount, a.id) ? null : 0);
      if (value === null) {
        const currency = valuation.missingFxByAccount[a.id]?.[0];
        if (currency) throw new MissingFxRateError(currency, asOf);
        throw new PriceUnavailableError(a.id, valuation.missingPriceByAccount[a.id]![0]!, asOf);
      }
      return [a.id, value];
    }),
  );
  const inputs = forecastInputs(facts, asOf, { byAccount });
  // A planned transfer is no income and no cost of the household: its same-day legs cancel out.
  const household = inputs.items.filter((i) => !i.internalTransfer);
  const report = liquidityReport({
    startDay: inputs.startDay,
    startCents: inputs.startCents,
    items: household.filter((i) => i.kind !== 'event'),
    events: household.filter((i) => i.kind === 'event'),
    variableMonthlyCents: inputs.variableMonthlyCents,
    variableByMonth: inputs.variableByMonth,
    variableByDay: inputs.variableByDay,
    horizon: options.horizon,
    levers: options.levers,
  });
  const accountLiquidity = inputs.accountLiquidity.accounts.some((a) => a.paymentAccount)
    ? accountLiquidityForecast(
        inputs.accountLiquidity,
        daysBetween(asOf, addDays(nextPayday(asOf).day, 30)),
      )
    : null;
  const repaymentComparison =
    options.includeRepaymentComparison && accountLiquidity && !accountLiquidity.incomplete
      ? {
          funding: investableAmountAsOf(db, asOf, { facts, valuation, forecast: inputs }),
          debts: live.flatMap((a): RepaymentTarget[] => {
            const balance = valuation.byAccount[a.id];
            if (a.currency !== 'EUR' || a.closedAt !== null || balance == null || balance >= 0)
              return [];
            const debt = { id: a.id, name: a.name, owedCents: -balance };
            if (a.type === 'checking' && a.role !== 'reserve')
              return [{ ...debt, kind: 'overdraft', rateBp: a.interestRateBp }];
            if (a.type !== 'loan') return [];
            const terms =
              a.interestRateBp !== null && a.installmentCents && a.monthlyFeeCents !== null
                ? {
                    balanceCents: debt.owedCents,
                    startMonth: monthOf(asOf),
                    rateBp: a.interestRateBp,
                    installmentCents: a.installmentCents,
                    monthlyFeeCents: a.monthlyFeeCents,
                    rateChanges: listLoanRateChanges(db, a.id).map((change) => ({
                      month: monthOf(change.validFrom),
                      rateBp: change.rateBp,
                    })),
                  }
                : null;
            return [{ ...debt, kind: 'loan', terms }];
          }),
        }
      : undefined;
  return {
    asOf,
    available: true,
    ...(options.includeWhatIf ? { whatIf: whatIfPlan(facts, inputs, report) } : {}),
    accountLiquidity,
    ...(repaymentComparison ? { repaymentComparison } : {}),
    report,
    variable: variableView(inputs),
    events,
    incomePauses: incomePausesView(db, facts, asOf, hDays, report.verdictEnd),
    lastResortCents: inputs.lastResortCents,
    budgetAccounts: accounts,
  };
}

// ---- planned events (Geplantes Ereignis) ----

export interface PlannedEventInput {
  name: string;
  /** `YYYY-MM-DD` */
  date: string;
  /** Signed cents, not zero. */
  amountCents: number;
  accountId?: string | null;
  enabled?: boolean;
  note?: string | null;
  categoryId?: string | null;
  recurrence?: EventRecurrence;
  recurrenceMonths?: number[];
  recurrenceUntil?: string | null;
}
export type PlannedEventPatch = Partial<PlannedEventInput>;

const cleanName = (name: string): string => {
  const clean = name.trim().replace(/\s+/g, ' ');
  if (clean === '') throw new CategoryRuleError('Das Ereignis braucht einen Namen.');
  return clean;
};

function checkEvent(
  db: Executor,
  e: Pick<
    EventRow,
    | 'amountCents'
    | 'accountId'
    | 'categoryId'
    | 'date'
    | 'recurrence'
    | 'recurrenceMonths'
    | 'recurrenceUntil'
  >,
): void {
  if (e.amountCents === 0) throw new CategoryRuleError('Der Betrag muss ungleich 0 sein.');
  if (e.accountId !== null) {
    const a = getEntity(db, account, e.accountId);
    if (!a) throw new EntityNotFoundError('account', e.accountId);
    if (!a.onBudget || a.role !== 'budget' || a.currency !== 'EUR')
      throw new CategoryRuleError('Ein Ereignis gehört zu einem EUR-Budget-Konto.');
  }
  if (e.categoryId !== null && !getEntity(db, category, e.categoryId))
    throw new EntityNotFoundError('category', e.categoryId);
  if (e.recurrenceUntil !== null && e.recurrenceUntil < e.date)
    throw new CategoryRuleError('Das Ende darf nicht vor dem Beginn liegen.');
  if (e.recurrence === 'months' && e.recurrenceMonths.length === 0)
    throw new CategoryRuleError('Bitte mindestens einen Monat auswählen.');
  if (e.recurrence !== 'months' && e.recurrenceMonths.length !== 0)
    throw new CategoryRuleError('Monate gehören nur zur Wiederholung in bestimmten Monaten.');
}

export function createPlannedEvent(
  db: Executor,
  input: PlannedEventInput,
  ctx: AuditContext,
): { event: EventRow; groupId: string } {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    const values = {
      name: cleanName(input.name),
      date: input.date,
      amountCents: input.amountCents,
      accountId: input.accountId ?? null,
      enabled: input.enabled ?? true,
      note: input.note ?? null,
      categoryId: input.categoryId ?? null,
      recurrence: input.recurrence ?? 'once',
      recurrenceMonths: input.recurrenceMonths ?? [],
      recurrenceUntil: input.recurrenceUntil ?? null,
    };
    checkEvent(tx, values);
    return {
      event: createEntity(tx, plannedEvent, values, grouped),
      groupId: grouped.groupId,
    };
  });
}

export function updatePlannedEvent(
  db: Executor,
  id: string,
  patch: PlannedEventPatch,
  ctx: AuditContext,
): { event: EventRow; groupId: string } {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    const current = getEntity(tx, plannedEvent, id);
    if (!current) throw new EntityNotFoundError('planned_event', id);
    checkEvent(tx, { ...current, ...patch });
    const clean = {
      ...(patch.name !== undefined && { name: cleanName(patch.name) }),
      ...(patch.date !== undefined && { date: patch.date }),
      ...(patch.amountCents !== undefined && { amountCents: patch.amountCents }),
      ...(patch.accountId !== undefined && { accountId: patch.accountId }),
      ...(patch.enabled !== undefined && { enabled: patch.enabled }),
      ...(patch.note !== undefined && { note: patch.note }),
      ...(patch.categoryId !== undefined && { categoryId: patch.categoryId }),
      ...(patch.recurrence !== undefined && { recurrence: patch.recurrence }),
      ...(patch.recurrenceMonths !== undefined && { recurrenceMonths: patch.recurrenceMonths }),
      ...(patch.recurrenceUntil !== undefined && { recurrenceUntil: patch.recurrenceUntil }),
    };
    return {
      event: updateEntity(tx, plannedEvent, id, clean, grouped),
      groupId: grouped.groupId,
    };
  });
}

export function deletePlannedEvent(
  db: Executor,
  id: string,
  ctx: AuditContext,
): { groupId: string } {
  const grouped = withGroup(ctx);
  softDeleteEntity(db, plannedEvent, id, grouped);
  return { groupId: grouped.groupId };
}

export function restorePlannedEvent(
  db: Executor,
  id: string,
  ctx: AuditContext,
): { event: EventRow; groupId: string } {
  const grouped = withGroup(ctx);
  return { event: restoreEntity(db, plannedEvent, id, grouped), groupId: grouped.groupId };
}

/** Kept for the type of rows the API sends back after a write. */
export type PlannedEventRow = EventRow;

export interface VariableView {
  /** `YYYY-MM` from which this basis applies. */
  month: string;
  /** Average of the months with this basis; `varies` when they differ. */
  monthlyCents: number;
  varies: boolean;
  basis: 'targets' | 'average';
}

/** The basis of the variable spending now and, when it changes, the next one (#1456). */
function variableView(
  inputs: ReturnType<typeof forecastInputs>,
): VariableView & { next?: VariableView } {
  const months = Object.keys(inputs.variableByMonth)
    .filter((month) => month <= monthOf(inputs.through))
    .sort();
  const view = (part: string[]): VariableView => {
    const cents = part.map((month) => variableOfMonth(inputs, month));
    return {
      month: part[0]!,
      monthlyCents: roundDivCents(
        cents.reduce((a, b) => a + b, 0),
        cents.length,
      ),
      varies: cents.some((c) => c !== cents[0]),
      basis: inputs.variableBasis[part[0]!]!,
    };
  };
  /** Length of the first run of months with one basis. */
  const run = (part: string[]) => {
    const change = part.findIndex(
      (m) => inputs.variableBasis[m] !== inputs.variableBasis[part[0]!],
    );
    return change < 0 ? part.length : change;
  };
  const rest = months.slice(run(months));
  return {
    ...view(months.slice(0, run(months))),
    ...(rest.length > 0 ? { next: view(rest.slice(0, run(rest))) } : {}),
  };
}
