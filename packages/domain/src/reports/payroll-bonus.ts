import { payrollTotals, type CapturedPayslip } from './payroll-projects';
import { roundDivCents } from '../wealth/int';

/** A bonus line names its performance year ("Mitarbeiterbonus 2024/SZ", "Bonus 2025"). */
const BONUS = /bonus/i;
const bonusYear = (label: string, paidYear: string) =>
  label.match(/(?:19|20)\d{2}/)?.[0] ?? String(Number(paidYear) - 1);

export type BonusSalaryYear = {
  year: string;
  /** Distinct payslip months recorded in the calendar year. */
  months: number;
  /** Gross paid in the year without any bonus line (tax-free reimbursements are never gross). */
  withoutBonusCents: number;
  /** Bonus lines paid in this calendar year (for earlier performance years). */
  bonusPaidCents: number;
  /** Bonus for this performance year, wherever paid; null while none is recorded. */
  bonusForYearCents: number | null;
  /** Without bonus plus the bonus for this year; null while that bonus is unknown. */
  withBonusCents: number | null;
  /** Net paid in the year divided by its recorded months. */
  averageNetMonthCents: number;
  /**
   * Changes to the prior year; only between two closed years (January and December recorded).
   * A month without a slip in between, such as a job change, keeps its label but still compares.
   */
  withoutBonusChange: { cents: number; ratio: number } | null;
  withBonusChange: { cents: number; ratio: number } | null;
};

const change = (current: number | null, previous: number | null | undefined) =>
  current === null || previous === null || previous === undefined || previous === 0
    ? null
    : { cents: current - previous, ratio: (current - previous) / previous };

/**
 * Salary per calendar year with and without bonus, the bonus attributed to the year it was
 * earned (paid in a later year). Recorded payslips only: no extrapolation.
 */
export function bonusSalaryYears(slips: readonly CapturedPayslip[]): BonusSalaryYear[] {
  const years = [...new Set(slips.map((p) => p.month.slice(0, 4)))].sort();
  const bonusFor = new Map<string, number>();
  const bonusPaid = new Map<string, number>();
  for (const p of slips) {
    const paid = p.month.slice(0, 4);
    for (const line of p.lines) {
      if (line.section !== 'earning' || !BONUS.test(line.label)) continue;
      const year = bonusYear(line.label, paid);
      bonusFor.set(year, (bonusFor.get(year) ?? 0) + line.amountCents);
      bonusPaid.set(paid, (bonusPaid.get(paid) ?? 0) + line.amountCents);
    }
  }
  const recorded = new Set(slips.map((p) => p.month));
  const closed = (year: string) => recorded.has(`${year}-01`) && recorded.has(`${year}-12`);
  const rows = years.map((year) => {
    const inYear = slips.filter((p) => p.month.startsWith(year));
    const totals = payrollTotals(inYear);
    const months = new Set(inYear.map((p) => p.month)).size;
    const paid = bonusPaid.get(year) ?? 0;
    const withoutBonusCents = totals.grossCents - paid;
    const forYear = bonusFor.has(year) ? bonusFor.get(year)! : null;
    return {
      year,
      months,
      withoutBonusCents,
      bonusPaidCents: paid,
      bonusForYearCents: forYear,
      withBonusCents: forYear === null ? null : withoutBonusCents + forYear,
      averageNetMonthCents: months ? roundDivCents(totals.netCents, months) : 0,
    };
  });
  return rows.map((row, i) => {
    const prev = rows[i - 1];
    const comparable =
      prev !== undefined &&
      closed(row.year) &&
      closed(prev.year) &&
      prev.year === String(Number(row.year) - 1);
    return {
      ...row,
      withoutBonusChange: comparable ? change(row.withoutBonusCents, prev.withoutBonusCents) : null,
      withBonusChange: comparable ? change(row.withBonusCents, prev.withBonusCents) : null,
    };
  });
}
