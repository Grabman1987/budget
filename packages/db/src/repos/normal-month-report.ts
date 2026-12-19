import {
  householdIncomeCents,
  monthOf,
  monthsBetween,
  normalMonthReport,
  type NormalMonthFact,
  type NormalMonthResult,
  type NormalMonthRole,
} from '@budget/domain';
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { expectedOccurrence, expectedPayment, INCOME_TYPES } from '../schema';
import { payslipSpecialMonths } from './cost-salary-report';
import { incomeExpenseReport } from './report-tables';
import { spendCategories } from './spending-report';
import type { Executor } from './types';

/**
 * Read model of the presentation "Normaler Monat" (report "Einnahmen und Cashflow"). Read-only.
 * It classifies exactly the splits behind the report's cashflow, so all lines together are that
 * cashflow. Periodic is only what the app already knows: a category of kind `periodic`, or a
 * booking linked to a quarterly, half-yearly or yearly planned payment.
 */

const WINDOW = 12;
/** Rhythms of a planned payment that make its linked bookings periodic. */
const PERIODIC_RHYTHMS = ['quarterly', 'semiannual', 'yearly'] as const;
const UNCLASSIFIED = 'unclassified';

type LedgerFact = NormalMonthFact & { bookingId: string; payeeName: string | null };

export const NORMAL_MONTH_SCOPES = [
  'salary',
  'inseparable',
  'special',
  'other',
  'running',
  'debt',
  'periodic',
] as const;
export type NormalMonthScope = (typeof NORMAL_MONTH_SCOPES)[number];

export interface NormalMonthName {
  key: string;
  name: string;
}

export interface NormalMonthReportData extends NormalMonthResult {
  asOf: string;
  /** The month in progress: marked on the page and part of no figure. */
  currentMonth: string;
  firstMonth: string | null;
  /** Completed months before the window; twelve allow the comparison of the categories. */
  priorMonths: number;
  /** Names of the income types and categories the result refers to. */
  names: NormalMonthName[];
}

export interface NormalMonthBooking {
  bookingId: string;
  date: string;
  payeeName: string | null;
  /** Category or income type. */
  name: string | null;
  role: NormalMonthRole;
  cents: number;
}

/** Bookings linked to a planned payment that is due less often than monthly. */
function periodicBookingIds(db: Executor): Set<string> {
  return new Set(
    db
      .select({ bookingId: expectedOccurrence.bookingId })
      .from(expectedOccurrence)
      .innerJoin(expectedPayment, eq(expectedPayment.id, expectedOccurrence.expectedPaymentId))
      .where(
        and(
          isNotNull(expectedOccurrence.bookingId),
          isNull(expectedPayment.deletedAt),
          inArray(expectedPayment.rhythm, [...PERIODIC_RHYTHMS]),
        ),
      )
      .all()
      .map((r) => r.bookingId!),
  );
}

function load(db: Executor, today: string) {
  const tables = incomeExpenseReport(db, today);
  const last = tables.lastFullMonth;
  const first = tables.firstMonth;
  const completed = last !== null && first !== null ? monthsBetween(first, last) : [];
  const months = completed.slice(-WINDOW);
  const priorMonths = completed.slice(0, -WINDOW).slice(-WINDOW);
  const kinds = new Map(spendCategories(db).map((c) => [c.id, c.kind]));
  const periodic = periodicBookingIds(db);
  const window = new Set([...months, ...priorMonths]);
  const facts: LedgerFact[] = [];
  for (const s of tables.splits) {
    if (!window.has(monthOf(s.date))) continue;
    const base = { bookingId: s.bookingId, date: s.date, payeeName: s.payeeName };
    if (s.kind === 'income') {
      const cents = householdIncomeCents(s.amountCents, s.incomeTypeId, s.incomeGroup);
      if (cents === 0 || s.incomeTypeId === null) continue;
      const role: NormalMonthRole =
        s.incomeTypeId === INCOME_TYPES.salary.id
          ? 'salary'
          : s.incomeTypeId === INCOME_TYPES.special.id
            ? 'special'
            : 'other';
      facts.push({ ...base, role, cents, key: s.incomeTypeId });
      continue;
    }
    const kind = s.categoryId === null ? undefined : kinds.get(s.categoryId);
    const role: NormalMonthRole =
      kind === 'periodic' || periodic.has(s.bookingId)
        ? 'periodic'
        : kind === 'debt'
          ? 'debt'
          : 'running';
    facts.push({ ...base, role, cents: s.amountCents, key: s.categoryId ?? UNCLASSIFIED });
  }
  // A special payment on the payslip that no split of the month carries cannot be separated.
  const bookedSpecial = new Set(
    facts.filter((f) => f.role === 'special').map((f) => monthOf(f.date)),
  );
  const inseparableMonths = [...payslipSpecialMonths(db)].filter(
    (m) => months.includes(m) && !bookedSpecial.has(m),
  );
  const result = normalMonthReport({ facts, months, priorMonths, inseparableMonths });
  const names = new Map<string, string>([
    ...tables.incomeTypes.map((t) => [t.id, t.name] as const),
    ...tables.categories.map((c) => [c.id, c.name] as const),
    [UNCLASSIFIED, 'Ohne Kategorie'],
  ]);
  return { tables, months, priorMonths, facts, result, names };
}

export function normalMonthData(db: Executor, today: string): NormalMonthReportData {
  const d = load(db, today);
  const used = new Set([
    ...d.result.other.map((o) => o.key),
    ...(d.result.drivers ?? []).map((x) => x.key),
  ]);
  return {
    ...d.result,
    asOf: today,
    currentMonth: d.tables.currentMonth,
    firstMonth: d.tables.firstMonth,
    priorMonths: d.priorMonths.length,
    names: [...used].sort().map((key) => ({ key, name: d.names.get(key) ?? key })),
  };
}

/**
 * The bookings behind one line (optionally of one month), one income type (`income:<id>`) or one
 * category (`category:<id>`, optionally of the twelve months before): the same facts as the
 * figures, so their sums agree.
 */
export function normalMonthBookings(
  db: Executor,
  today: string,
  scope: string,
  options: { month?: string | undefined; prior?: boolean | undefined } = {},
): NormalMonthBooking[] {
  const d = load(db, today);
  const inseparable = new Set(d.result.months.filter((m) => m.inseparable).map((m) => m.month));
  const months = new Set(
    options.prior ? d.priorMonths : options.month ? [options.month] : d.months,
  );
  const window = new Set(options.prior ? d.priorMonths : d.months);
  const wanted = (f: LedgerFact): boolean => {
    const month = monthOf(f.date);
    if (!months.has(month) || !window.has(month)) return false;
    if (scope.startsWith('category:'))
      return f.role !== 'salary' && f.role !== 'special' && f.role !== 'other'
        ? f.key === scope.slice(9)
        : false;
    if (scope.startsWith('income:')) return f.role === 'other' && f.key === scope.slice(7);
    if (scope === 'salary') return f.role === 'salary' && !inseparable.has(month);
    if (scope === 'inseparable') return f.role === 'salary' && inseparable.has(month);
    return f.role === scope;
  };
  return d.facts
    .filter(wanted)
    .map((f) => ({
      bookingId: f.bookingId,
      date: f.date,
      payeeName: f.payeeName,
      name: d.names.get(f.key) ?? null,
      role: f.role,
      cents: f.cents,
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.bookingId.localeCompare(b.bookingId));
}
