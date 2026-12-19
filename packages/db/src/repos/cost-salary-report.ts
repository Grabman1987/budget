import {
  costSalaryReport,
  monthOf,
  monthsBetween,
  salaryMonthlySeries,
  windowMonths,
  type CostSalaryFact,
  type CostSalaryResult,
  type OverviewSplit,
  type Period,
} from '@budget/domain';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { booking, bookingSplit, INCOME_TYPES, payee } from '../schema';
import { contactCreditRecords } from './contact-credit';
import { cashlessContactBookingIds } from './contact-invariants';
import { listSalaryPayslips, wageComponentRules } from './payslip-wages';
import { overviewData } from './report-ledger';
import { reportMonths, spendCategories } from './spending-report';
import type { Executor } from './types';

/**
 * Read model of the report "Kosten im Verhältnis zum Gehalt". Read-only. It starts from the one
 * ledger classification (`overviewData`), so salary and net category spending are the same cents
 * as in every other report, and only adds who paid an inflow of a selected category.
 */

/** Bookings the report cannot use as they are; shown as a hint, never guessed. */
export type CostSalaryHint = (typeof COST_SALARY_HINTS)[number];
export const COST_SALARY_HINTS = ['untyped', 'unassigned', 'unclear', 'provider'] as const;

interface LedgerFact extends CostSalaryFact {
  bookingId: string;
  payeeName: string | null;
  categoryId: string | null;
}

export interface CostSalaryHintRow {
  hint: CostSalaryHint;
  count: number;
  cents: number;
}

export interface CostSalaryReportData extends CostSalaryResult {
  period: Period;
  asOf: string;
  /** First month of the records, `null` without an account. */
  firstMonth: string | null;
  /** Spending categories to choose from, in the order of the plan. */
  categories: { id: string; name: string; groupName: string; fixed: boolean }[];
  /** The selected ids that exist, and how many of the request do not (any more). */
  selected: string[];
  unknownCategories: number;
  hints: CostSalaryHintRow[];
}

export interface CostSalaryBooking {
  bookingId: string;
  date: string;
  payeeName: string | null;
  categoryName: string | null;
  role: CostSalaryFact['role'] | CostSalaryHint;
  cents: number;
}

/** Who is behind the inflows of a category: the stored links only, no names and no guessing. */
function contactSources(db: Executor) {
  const contactPayees = new Set(
    db
      .select({ id: payee.id })
      .from(payee)
      .where(isNotNull(payee.contactId))
      .all()
      .map((p) => p.id),
  );
  // Receipts and zero-cash bookings with a contact line: the category line is what the contact paid.
  const contactReceipts = new Set(
    db
      .select({ id: booking.id, cents: booking.amountCents })
      .from(bookingSplit)
      .innerJoin(booking, eq(booking.id, bookingSplit.bookingId))
      .where(and(isNull(booking.deletedAt), isNotNull(bookingSplit.contactId)))
      .all()
      .filter((b) => b.cents >= 0)
      .map((b) => b.id),
  );
  const corrections = new Set<string>();
  // A purchase that consumes contact credit returns that part to its category in the same booking.
  const returns = new Set<string>();
  for (const r of contactCreditRecords(db)) {
    if (r.adjustmentFor) corrections.add(r.bookingId);
    for (const x of [...(r.refunds ?? []), ...(r.repaymentRefunds ?? [])])
      returns.add(`${r.bookingId}:${x.categoryId}`);
  }
  /** `cents`: inflow positive. */
  return (s: OverviewSplit, cents: number): boolean =>
    corrections.has(s.bookingId) ||
    (cents > 0 &&
      ((s.payeeId !== null && contactPayees.has(s.payeeId)) ||
        contactReceipts.has(s.bookingId) ||
        returns.has(`${s.bookingId}:${s.categoryId ?? ''}`)));
}

function readFacts(db: Executor, categoryIds: ReadonlySet<string>) {
  const fromContact = contactSources(db);
  const cashless = cashlessContactBookingIds(db);
  const facts: LedgerFact[] = [];
  const hints: (LedgerFact & { hint: CostSalaryHint })[] = [];
  const providers = new Set<string>();
  const received: { row: LedgerFact; payeeId: string }[] = [];
  for (const s of overviewData(db).splits) {
    const base = {
      bookingId: s.bookingId,
      date: s.date,
      payeeName: s.payeeName,
      categoryId: s.categoryId,
    };
    if (s.kind === 'income') {
      const row = { ...base, role: 'salary' as const, cents: s.amountCents };
      if (s.incomeTypeId === INCOME_TYPES.salary.id || s.incomeTypeId === INCOME_TYPES.special.id)
        facts.push(row);
      else if (s.incomeTypeId === INCOME_TYPES.contribution.id)
        hints.push({ ...row, hint: 'unassigned' });
      else if (s.incomeTypeId === null && !cashless.has(s.bookingId))
        hints.push({ ...row, hint: 'untyped' });
      continue;
    }
    if (s.categoryId === null || !categoryIds.has(s.categoryId)) continue;
    const inflow = -s.amountCents;
    if (fromContact(s, inflow)) {
      const row = { ...base, role: 'contribution' as const, cents: inflow };
      facts.push(row);
      if (inflow > 0 && s.payeeId !== null) received.push({ row, payeeId: s.payeeId });
    } else {
      const row = { ...base, role: 'cost' as const, cents: s.amountCents };
      facts.push(row);
      if (inflow < 0 && s.payeeId !== null) providers.add(s.payeeId);
      // Without a payee nobody can tell a provider credit from a contribution.
      if (inflow > 0 && s.payeeId === null) hints.push({ ...row, cents: inflow, hint: 'unclear' });
    }
  }
  // A contact that is also paid from these categories may be the provider: say so, do not decide.
  for (const { row, payeeId } of received)
    if (providers.has(payeeId)) hints.push({ ...row, hint: 'provider' });
  return { facts, hints };
}

/** Months with a special payment: booked as such, or on a payslip (separate or combined). */
function specialMonths(db: Executor): Set<string> {
  const out = new Set(
    overviewData(db)
      .splits.filter((s) => s.kind === 'income' && s.incomeTypeId === INCOME_TYPES.special.id)
      .map((s) => monthOf(s.date)),
  );
  for (const month of payslipSpecialMonths(db)) out.add(month);
  return out;
}

/** Payout months whose payslip is a special payment or carries one (separate or combined). */
export function payslipSpecialMonths(db: Executor): Set<string> {
  const out = new Set<string>();
  const payslips = listSalaryPayslips(db, 'payout');
  for (const p of payslips) if (p.kind === 'special') out.add(p.month);
  for (const m of salaryMonthlySeries({ payslips, rules: wageComponentRules(db) }))
    if (m.hasSpecial) out.add(m.month);
  return out;
}

function load(db: Executor, today: string, period: Period, categoryIds: ReadonlyArray<string>) {
  const { first } = reportMonths(db, today);
  const through = monthOf(today);
  const months =
    first !== null && first <= through ? windowMonths(period, monthsBetween(first, through)) : [];
  const categories = spendCategories(db);
  const known = new Map(categories.map((c) => [c.id, c.name]));
  const wanted = [...new Set(categoryIds)];
  const selected = wanted.filter((id) => known.has(id));
  const { facts, hints } = readFacts(db, new Set(selected));
  const window = new Set(months);
  const result = costSalaryReport({ facts, months, specialMonths: specialMonths(db), today });
  return {
    first,
    categories,
    known,
    selected,
    unknownCategories: wanted.length - selected.length,
    facts,
    hints: hints.filter((h) => h.date <= today && window.has(monthOf(h.date))),
    result,
  };
}

export function costSalaryData(
  db: Executor,
  today: string,
  period: Period,
  categoryIds: ReadonlyArray<string>,
): CostSalaryReportData {
  const d = load(db, today, period, categoryIds);
  return {
    ...d.result,
    period,
    asOf: today,
    firstMonth: d.first,
    categories: d.categories.map((c) => ({
      id: c.id,
      name: c.name,
      groupName: c.groupName,
      fixed: c.kind === 'fixed',
    })),
    selected: d.selected,
    unknownCategories: d.unknownCategories,
    hints: COST_SALARY_HINTS.flatMap((hint) => {
      const rows = d.hints.filter((h) => h.hint === hint);
      return rows.length
        ? [{ hint, count: rows.length, cents: rows.reduce((a, r) => a + r.cents, 0) }]
        : [];
    }),
  };
}

/**
 * The bookings behind a month (`YYYY-MM`), a year (`YYYY`) or a hint: the same facts as the
 * figures, so their sums agree. A year lists its counted months only, like the year figures.
 */
export function costSalaryBookings(
  db: Executor,
  today: string,
  period: Period,
  categoryIds: ReadonlyArray<string>,
  scope: string,
): CostSalaryBooking[] {
  const d = load(db, today, period, categoryIds);
  const hint = COST_SALARY_HINTS.find((h) => h === scope);
  const months = new Set(
    d.result.months
      .filter((m) => m.month === scope || (m.counted && m.month.startsWith(`${scope}-`)))
      .map((m) => m.month),
  );
  const rows = hint
    ? d.hints.filter((h) => h.hint === hint).map((h) => ({ ...h, role: hint }))
    : d.facts.filter((f) => f.date <= today && months.has(monthOf(f.date)));
  return rows
    .map((r) => ({
      bookingId: r.bookingId,
      date: r.date,
      payeeName: r.payeeName,
      categoryName: r.categoryId === null ? null : (d.known.get(r.categoryId) ?? null),
      role: r.role,
      cents: r.cents,
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.bookingId.localeCompare(b.bookingId));
}
