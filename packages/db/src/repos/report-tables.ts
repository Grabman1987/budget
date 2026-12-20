import {
  savingsBookings,
  type SavingsBooking,
  addMonths,
  ageOfMoneyAt,
  defaultParams,
  lastDayOfMonth,
  monthOf,
  overviewMonthlyFigures,
  monthsBetween,
  resolveParams,
  type IncomeRole,
  type MoneyEvent,
  type OverviewSplit,
  type SpendClass,
  type TableCategory,
  type TableIncomeType,
  type TableMonth,
  type IncomeExpenseMonth,
} from '@budget/domain';
import { and, asc, eq, isNull } from 'drizzle-orm';
import {
  loanRateChange,
  account,
  booking,
  bookingSplit,
  category,
  categoryGroup,
  incomeType,
  INCOME_TYPES,
  payee,
  rule,
} from '../schema';
import {
  projectOverviewData,
  reportProjectScope,
  type ReportProject,
  type ReportProjectScope,
} from './report-project-scope';
import { netWorthDaily, earliestAccountDate } from './portfolio';
import { budgetLedger, budgetOfLedger } from './queries';
import { referenceMonth } from './rule-inputs';
import type { Executor } from './types';

/**
 * Read model of the monthly table reports 1.5 Jahresansicht, 1.6 Kategorieübersicht, 1.7
 * Sparquote und Geldalter and 1.8 Gesamttabelle: the ledger facts of every month from the budget
 * start to the current one, read once. It only reads; every figure derived from it comes from
 * `@budget/domain` (`report-tables`). Spending and "Plan" are the envelope activity and assignment
 * of the one budget calculation Plan and Heute use; income is the income splits of the budget
 * accounts by income type (transfers never count), so a refund booked to a category nets against
 * that category (an Erstattungen income of a payee with a default category is netted against it in the
 * month of the refund) and a contact repayment (an advance category) is no income.
 */

export interface ReportTables {
  savings?: SavingsBooking[];
  splits?: OverviewSplit[];
  asOf: string;
  currentMonth: string;
  /** First month with a budget account; `null` without one. */
  firstMonth: string | null;
  /** The last complete month (the current one only on its last day); `null` before any. */
  lastFullMonth: string | null;
  categories: TableCategory[];
  incomeTypes: TableIncomeType[];
  /** Every month from `firstMonth` to `currentMonth`; the current one holds the facts to date. */
  months: TableMonth[];
  /** The largest payees (by spending) per category over the last twelve full months. */
  payees: Record<string, string[]>;
  /** Goals of the rules the reports mark: Sparquote (R01 Zukunft share) and Geldalter (R03). */
  targets: { savingsRateBp: number; moneyAgeDays: number };
  /**
   * `ok`: month-end net worth is in `months`; `unavailable`: a quote or rate is missing, no figure
   * is shown; `omitted`: not requested.
   */
  netWorth: 'ok' | 'unavailable' | 'omitted';
}

const PAYEES_PER_CATEGORY = 3;

const roleOf = (id: string): IncomeRole =>
  id === INCOME_TYPES.capital.id ? 'capital' : id === INCOME_TYPES.refund.id ? 'refund' : 'income';

function ruleTargets(db: Executor): ReportTables['targets'] {
  const params = (code: 'R01' | 'R03'): Record<string, unknown> => {
    const row = db.select().from(rule).where(eq(rule.code, code)).get();
    try {
      return resolveParams(code, JSON.parse(row?.paramsJson ?? '{}')) as Record<string, unknown>;
    } catch {
      return defaultParams(code);
    }
  };
  return {
    savingsRateBp: Number(params('R01')['futureMinBp']),
    moneyAgeDays: Number(params('R03')['targetDays']),
  };
}

interface ReportOptions {
  today: string;
  withNetWorth?: boolean;
  withSavings?: boolean;
  withSources?: boolean;
  projectScope?: ReportProjectScope;
  /** Reuse the caller's ledger from the same SQLite read snapshot. */
  budgetSource?: ReturnType<typeof budgetLedger>;
}

type MonthFigures = Pick<TableMonth, 'month' | 'spending' | 'assigned'>;

export function savingsLoans(
  db: Executor,
  today: string,
  accounts: (typeof account.$inferSelect)[],
) {
  const changes = db
    .select()
    .from(loanRateChange)
    .where(isNull(loanRateChange.deletedAt))
    .orderBy(asc(loanRateChange.validFrom))
    .all();
  return accounts
    .filter((a) => a.type === 'loan' && a.openingDate <= today)
    .map((a) => ({
      ...a,
      rateChanges: changes
        .filter((c) => c.accountId === a.id && c.validFrom <= today)
        .map((c) => ({ month: monthOf(c.validFrom), rateBp: c.rateBp })),
    }));
}

export function reportTables(db: Executor, options: ReportOptions): ReportTables {
  return readTables(db, options, false);
}

/** Same spending/assignment calculation, without unused money-age or payee report work. */
export function reportMonthFigures(
  db: Executor,
  options: Pick<ReportOptions, 'today' | 'budgetSource' | 'projectScope'>,
): MonthFigures[] {
  return readTables(db, options, true);
}

function readTables(db: Executor, options: ReportOptions, monthsOnly: false): ReportTables;
function readTables(db: Executor, options: ReportOptions, monthsOnly: true): MonthFigures[];
function readTables(
  db: Executor,
  options: ReportOptions,
  monthsOnly: boolean,
): ReportTables | MonthFigures[] {
  const { today } = options;
  const currentMonth = monthOf(today);
  const targets = ruleTargets(db);
  const accounts = db.select().from(account).where(isNull(account.deletedAt)).all();
  const budgetAccounts = accounts.filter((a) => a.onBudget);
  const empty: ReportTables = {
    asOf: today,
    currentMonth,
    firstMonth: null,
    lastFullMonth: null,
    categories: [],
    incomeTypes: [],
    months: [],
    payees: {},
    targets,
    netWorth: options.withNetWorth ? 'unavailable' : 'omitted',
  };
  if (budgetAccounts.length === 0) return monthsOnly ? [] : empty;
  const firstMonth = budgetAccounts
    .map((a) => monthOf(a.openingDate))
    .reduce((a, m) => (m < a ? m : a), currentMonth);
  const monthKeys = monthsBetween(firstMonth, currentMonth);
  const ref = referenceMonth(today);
  const lastFullMonth = ref >= firstMonth ? ref : null;

  const categoryRows = db
    .select({
      id: category.id,
      name: category.name,
      class: category.class,
      kind: category.kind,
      groupId: category.groupId,
      groupName: categoryGroup.name,
    })
    .from(category)
    .innerJoin(categoryGroup, eq(categoryGroup.id, category.groupId))
    .where(and(isNull(category.deletedAt), isNull(categoryGroup.deletedAt)))
    .orderBy(
      asc(categoryGroup.sortOrder),
      asc(categoryGroup.name),
      asc(category.sortOrder),
      asc(category.name),
      asc(category.id),
    )
    .all();
  const categories: TableCategory[] = categoryRows.flatMap((c) =>
    c.class === null ? [] : [{ ...c, class: c.class as SpendClass }],
  );
  const types = db
    .select()
    .from(incomeType)
    .where(isNull(incomeType.deletedAt))
    .orderBy(asc(incomeType.sortOrder), asc(incomeType.name), asc(incomeType.id))
    .all();
  const incomeTypes: TableIncomeType[] = types.map((t) => ({
    id: t.id,
    name: t.name,
    role: roleOf(t.id),
  }));

  incomeTypes.push({
    id: 'unclassified',
    name: 'Zuflüsse ohne Einkommensart (nicht gezählt)',
    role: 'unclassified',
  });
  incomeTypes.push({
    id: 'contact-write-off',
    name: 'Sonstige Einnahmen · Ausgleich Kontakt (außerhalb Haushaltseinnahmen)',
    role: 'unclassified',
  });

  const classOf = new Map(categories.map((c) => [c.id, c.class]));
  // Shared ledger classification: cash date, system entries excluded, refunds netted once.
  const ledger = projectOverviewData(db, options.projectScope);
  const splits = ledger.splits
    .filter((s) => s.date <= today)
    .map((s) =>
      s.kind === 'income' && s.incomeGroup === 'unclassified' && s.incomeTypeId !== null
        ? { ...s, incomeTypeId: 'contact-write-off' }
        : s,
    );
  const figures = overviewMonthlyFigures({ ...ledger, splits });
  const income = new Map<string, Record<string, number>>();
  for (const [month, f] of figures) {
    const byType: Record<string, number> = {};
    for (const [id, cents] of Object.entries(f.incomeByType)) {
      const type = id || 'unclassified';
      byType[type] = (byType[type] ?? 0) + cents;
    }
    income.set(month, byType);
  }

  // Spending and assignment per month from the one budget calculation.
  const budgetSource = options.budgetSource ?? budgetLedger(db);
  const envelopes = new Map(
    budgetOfLedger(budgetSource, monthKeys, { asOf: today }).map((m) => [m.month, m.envelopes]),
  );

  // Geldalter at every month end (today for the running month), the rule R03 definition.
  const onBudget = new Set(budgetAccounts.map((a) => a.id));
  const ledgerSplits = budgetSource.splits.filter(
    (s) => onBudget.has(s.accountId) && s.date <= today,
  );
  const betweenBudgetAccounts = (s: (typeof ledgerSplits)[number]) =>
    s.transferAccountId != null && onBudget.has(s.transferAccountId);
  const events: MoneyEvent[] = monthsOnly
    ? []
    : [
        ...budgetAccounts
          .filter((a) => a.openingBalanceCents > 0)
          .map((a) => ({ day: a.openingDate, cents: a.openingBalanceCents })),
        ...ledgerSplits
          .filter((s) => !betweenBudgetAccounts(s))
          .map((s) => ({ day: s.date, cents: s.amountCents })),
      ];
  // Money set aside for the future stays on the budget when it moves to a reserve account: the
  // budget calculation gives such a transfer no activity, so a categorised transfer between two
  // budget accounts counts as spending of its Zukunft category here (Bedarf and Wunsch never do).
  const setAside = new Map<string, Map<string, number>>();
  for (const s of ledgerSplits) {
    if (options.projectScope && (!s.bookingId || !options.projectScope.bookingIds.has(s.bookingId)))
      continue;
    if (
      !betweenBudgetAccounts(s) ||
      s.categoryId === null ||
      classOf.get(s.categoryId) !== 'future'
    )
      continue;
    const month = monthOf(s.date);
    const row = setAside.get(month) ?? new Map<string, number>();
    row.set(s.categoryId, (row.get(s.categoryId) ?? 0) - s.amountCents);
    setAside.set(month, row);
    if (options.withSources && s.bookingId)
      splits.push({
        bookingId: s.bookingId,
        date: s.date,
        kind: 'spend',
        amountCents: -s.amountCents,
        categoryId: s.categoryId,
        incomeTypeId: null,
        incomeGroup: null,
        payeeId: s.payeeId ?? null,
        payeeName: null,
      });
  }
  const standDay = (month: string) => {
    const end = lastDayOfMonth(month);
    return end < today ? end : today;
  };

  // Month-end net worth in one pass; any missing quote or rate withholds all of it.
  let netWorth: ReportTables['netWorth'] = options.withNetWorth ? 'unavailable' : 'omitted';
  const netWorthAt = new Map<string, number>();
  if (options.withNetWorth) {
    const from = earliestAccountDate(db);
    if (from !== null && from <= today) {
      try {
        const days = netWorthDaily(db, from, today);
        const byDay = new Map(days.map((d) => [d.date, d.netWorthCents]));
        for (const month of monthKeys) {
          const v = byDay.get(standDay(month));
          if (v !== undefined) netWorthAt.set(month, v);
        }
        netWorth = 'ok';
      } catch {
        netWorth = 'unavailable';
      }
    }
  }

  const moneyAge = new Map(
    (monthsOnly
      ? []
      : ageOfMoneyAt(
          events,
          monthKeys.map((m) => standDay(m)),
        )
    ).map((a, i) => [monthKeys[i]!, a.days] as const),
  );
  const months: TableMonth[] = monthKeys.map((month) => {
    const env = envelopes.get(month) ?? {};
    const spending: Record<string, number> = {};
    const assigned: Record<string, number> = {};
    for (const c of categories) {
      const e = env[c.id];
      if (!e) continue;
      const cents =
        (figures.get(month)?.byCategory[c.id] ?? 0) + (setAside.get(month)?.get(c.id) ?? 0);
      if (cents !== 0) spending[c.id] = cents;
      if (e.assignedCents !== 0) assigned[c.id] = e.assignedCents;
    }
    const unknown = figures.get(month)?.uncategorisedCents ?? 0;
    if (unknown !== 0) spending['unclassified'] = unknown;
    return {
      month,
      income: income.get(month) ?? {},
      spending,
      assigned,
      netWorthCents: netWorthAt.get(month) ?? null,
      moneyAgeDays: moneyAge.get(month) ?? null,
    };
  });

  if (monthsOnly)
    return months.map(({ month, spending, assigned }) => ({ month, spending, assigned }));

  // Largest payees per category over the last twelve full months.
  const payees: Record<string, string[]> = {};
  if (lastFullMonth !== null) {
    const from = `${addMonths(lastFullMonth, -11)}-01`;
    const to = lastDayOfMonth(lastFullMonth);
    const byCategory = new Map<string, Map<string, number>>();
    const rows = db
      .select({
        day: booking.date,
        cents: bookingSplit.amountCents,
        categoryId: bookingSplit.categoryId,
        payee: payee.name,
      })
      .from(bookingSplit)
      .innerJoin(booking, eq(booking.id, bookingSplit.bookingId))
      .innerJoin(account, eq(account.id, booking.accountId))
      .innerJoin(payee, eq(payee.id, booking.payeeId))
      .where(
        and(
          isNull(booking.deletedAt),
          isNull(account.deletedAt),
          eq(account.onBudget, true),
          isNull(booking.transferId),
          isNull(bookingSplit.transferId),
          options.projectScope ? eq(booking.projectId, options.projectScope.project.id) : undefined,
        ),
      )
      .all();
    for (const r of rows) {
      if (r.categoryId === null || !classOf.has(r.categoryId) || r.day < from || r.day > to)
        continue;
      const list = byCategory.get(r.categoryId) ?? new Map<string, number>();
      list.set(r.payee, (list.get(r.payee) ?? 0) - r.cents);
      byCategory.set(r.categoryId, list);
    }
    for (const [id, list] of byCategory) {
      const top = [...list.entries()]
        .filter(([, cents]) => cents > 0)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, PAYEES_PER_CATEGORY)
        .map(([name]) => name);
      if (top.length > 0) payees[id] = top;
    }
  }

  let savings: SavingsBooking[] | undefined;
  if (options.withSavings) {
    savings = savingsBookings(
      splits,
      categories,
      budgetSource.splits.filter((s) => s.date <= today),
      savingsLoans(db, today, accounts),
    );
  }
  return {
    ...(savings ? { savings } : {}),
    ...(options.withSources ? { splits } : {}),
    asOf: today,
    currentMonth,
    firstMonth,
    lastFullMonth,
    categories,
    incomeTypes,
    months,
    payees,
    targets,
    netWorth,
  };
}

export type ProjectIncomeExpenseReport = Pick<
  ReportTables,
  'asOf' | 'currentMonth' | 'firstMonth' | 'lastFullMonth' | 'categories' | 'incomeTypes' | 'payees'
> & {
  months: IncomeExpenseMonth[];
  splits: OverviewSplit[];
  project: ReportProject;
  unavailable: readonly ['assigned', 'moneyAgeDays', 'netWorthCents', 'targets'];
};
export type IncomeExpenseReportData =
  (ReportTables & { splits: OverviewSplit[] }) | ProjectIncomeExpenseReport;

/** Read-only drill-down detail: account, memo, payee and whole amount; no figure changes. */
function withBookingDetails(db: Executor, splits: OverviewSplit[]): OverviewSplit[] {
  const wanted = new Set(splits.map((s) => s.bookingId));
  const details = new Map(
    db
      .select({
        id: booking.id,
        accountName: account.name,
        memo: booking.memo,
        amountCents: booking.amountCents,
        payeeName: payee.name,
      })
      .from(booking)
      .innerJoin(account, eq(account.id, booking.accountId))
      .leftJoin(payee, eq(payee.id, booking.payeeId))
      .where(isNull(booking.deletedAt))
      .all()
      .filter((b) => wanted.has(b.id))
      .map((b) => [b.id, b]),
  );
  return splits.map((s) => {
    const d = details.get(s.bookingId);
    return d
      ? {
          ...s,
          payeeName: s.payeeName ?? d.payeeName,
          accountName: d.accountName,
          memo: d.memo,
          bookingCents: d.amountCents,
        }
      : s;
  });
}

/** 1.10 uses the same category/month facts as 1.6/1.8, including Zukunft set-aside. */
export function incomeExpenseReport(
  db: Executor,
  today: string,
): ReportTables & { splits: OverviewSplit[] };
export function incomeExpenseReport(
  db: Executor,
  today: string,
  projectId: string | undefined,
): IncomeExpenseReportData;
export function incomeExpenseReport(
  db: Executor,
  today: string,
  projectId?: string,
): IncomeExpenseReportData {
  const scope = reportProjectScope(db, projectId);
  const tables = reportTables(db, {
    today,
    withSources: true,
    ...(scope ? { projectScope: scope } : {}),
  });
  if (!scope) return { ...tables, splits: withBookingDetails(db, tables.splits ?? []) };
  // Global assignments, rules, wealth and age are not attributable to a booking-level project.
  return {
    asOf: tables.asOf,
    currentMonth: tables.currentMonth,
    firstMonth: tables.firstMonth,
    lastFullMonth: tables.lastFullMonth,
    categories: tables.categories,
    incomeTypes: tables.incomeTypes,
    payees: tables.payees,
    splits: withBookingDetails(db, tables.splits ?? []),
    months: tables.months.map(({ month, income, spending }) => ({ month, income, spending })),
    project: scope.project,
    unavailable: ['assigned', 'moneyAgeDays', 'netWorthCents', 'targets'],
  };
}
