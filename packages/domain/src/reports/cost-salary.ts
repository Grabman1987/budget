import { mulDivRound, roundDivCents } from '../wealth/int';

/**
 * Report "Kosten im Verhältnis zum Gehalt": selected costs against the booked net salary.
 * Pure and read-only; the read model in `@budget/db` classifies the booking splits into facts.
 * Every figure of the page is computed here once, from integer cents. A share is always
 * yearly (or period) costs / salary over the same months, never a mean of monthly shares.
 */

/**
 * `salary`: net salary or special payment received (positive).
 * `cost`: outflow of a selected category (positive) or provider credit (negative).
 * `contribution`: money a contact paid towards a selected category (positive), or its
 * correction (negative). It lowers the own share only, never the costs, and is no income.
 */
export type CostSalaryRole = 'salary' | 'cost' | 'contribution';

export interface CostSalaryFact {
  /** `YYYY-MM-DD` of the booking. */
  date: string;
  role: CostSalaryRole;
  cents: number;
}

interface Sums {
  salaryCents: number;
  costCents: number;
  contributionCents: number;
  /** Costs less contributions; negative when a month holds more contributions than costs. */
  ownCents: number;
}

export interface CostSalaryShares {
  /** Basis points, rounded once to the displayed tenth of a percent; `null` without salary. */
  totalBp: number | null;
  ownBp: number | null;
}

export interface CostSalaryMonth extends Sums {
  month: string;
  /** `false`: no salary was booked. The month is a gap and counts nowhere. */
  counted: boolean;
  /** The month holds a special payment. */
  special: boolean;
}

export interface CostSalaryYear extends Sums, CostSalaryShares {
  year: string;
  /** Counted months and the first and last of them. */
  months: number;
  firstMonth: string;
  lastMonth: string;
  /** Twelve counted months of a finished calendar year. */
  complete: boolean;
  /** The current calendar year: figures run until today. */
  running: boolean;
  averageSalaryCents: number;
  averageCostCents: number;
  averageOwnCents: number;
  /** Against the calendar year before, only between two complete years. */
  change: { totalBp: number; ownBp: number } | null;
}

export interface CostSalaryNormal extends Sums, CostSalaryShares {
  months: number;
}

/** `trend` compares the first and the last complete year; `current` has no trend to tell. */
export type CostSalaryStatement =
  | { kind: 'trend'; from: CostSalaryPoint; to: CostSalaryPoint }
  | { kind: 'current'; at: CostSalaryPoint };
export interface CostSalaryPoint {
  year: string;
  totalBp: number;
  ownBp: number;
}

export interface CostSalaryResult {
  months: CostSalaryMonth[];
  /** Months of the window without salary, oldest first. */
  gaps: string[];
  years: CostSalaryYear[];
  total: Sums & CostSalaryShares;
  /** Months without a special payment; `null` when there are none. */
  normal: CostSalaryNormal | null;
  statement: CostSalaryStatement | null;
  /** Contributions exist, so total and own share differ. */
  shared: boolean;
}

/** Share in basis points, rounded half away from zero to a tenth of a percent in one step. */
const shareBp = (part: number, salary: number): number | null =>
  salary > 0 ? mulDivRound(part, 1000, salary) * 10 : null;

function sumOf(rows: ReadonlyArray<Sums>): Sums {
  const out = { salaryCents: 0, costCents: 0, contributionCents: 0, ownCents: 0 };
  for (const r of rows) {
    out.salaryCents += r.salaryCents;
    out.costCents += r.costCents;
    out.contributionCents += r.contributionCents;
    out.ownCents += r.ownCents;
  }
  if (Object.values(out).some((v) => !Number.isSafeInteger(v)))
    throw new RangeError('Cost to salary sums exceed safe integer cents');
  return out;
}

const sharesOfSums = (s: Sums): CostSalaryShares => ({
  totalBp: shareBp(s.costCents, s.salaryCents),
  ownBp: shareBp(s.ownCents, s.salaryCents),
});

/**
 * @param months the months of the window, ascending, none before the start of the records
 * @param specialMonths months with a special payment (income type or payslip)
 * @param today `YYYY-MM-DD`; facts after it are ignored
 */
export function costSalaryReport(input: {
  facts: ReadonlyArray<CostSalaryFact>;
  months: ReadonlyArray<string>;
  specialMonths: ReadonlySet<string>;
  today: string;
}): CostSalaryResult {
  const { today } = input;
  const byMonth = new Map<string, Sums>(
    input.months.map((m) => [
      m,
      { salaryCents: 0, costCents: 0, contributionCents: 0, ownCents: 0 },
    ]),
  );
  for (const f of input.facts) {
    const row = f.date <= today ? byMonth.get(f.date.slice(0, 7)) : undefined;
    if (!row) continue;
    if (f.role === 'salary') row.salaryCents += f.cents;
    else if (f.role === 'cost') {
      row.costCents += f.cents;
      row.ownCents += f.cents;
    } else {
      row.contributionCents += f.cents;
      row.ownCents -= f.cents;
    }
  }
  const months = [...byMonth].map(([month, sums]) => ({
    month,
    ...sums,
    counted: sums.salaryCents > 0,
    special: input.specialMonths.has(month),
  }));
  const counted = months.filter((m) => m.counted);

  const years: CostSalaryYear[] = [];
  for (const year of [...new Set(counted.map((m) => m.month.slice(0, 4)))]) {
    const rows = counted.filter((m) => m.month.startsWith(`${year}-`));
    const sums = sumOf(rows);
    const running = year === today.slice(0, 4);
    const complete = rows.length === 12 && !running;
    const shares = sharesOfSums(sums);
    const before = years.at(-1);
    const comparable =
      complete && before?.complete === true && Number(before.year) === Number(year) - 1;
    years.push({
      year,
      months: rows.length,
      firstMonth: rows[0]!.month,
      lastMonth: rows.at(-1)!.month,
      complete,
      running,
      ...sums,
      ...shares,
      averageSalaryCents: roundDivCents(sums.salaryCents, rows.length),
      averageCostCents: roundDivCents(sums.costCents, rows.length),
      averageOwnCents: roundDivCents(sums.ownCents, rows.length),
      // Difference of the two displayed shares, so the column always adds up for the reader.
      change: comparable
        ? { totalBp: shares.totalBp! - before.totalBp!, ownBp: shares.ownBp! - before.ownBp! }
        : null,
    });
  }

  const point = (y: CostSalaryYear): CostSalaryPoint => ({
    year: y.year,
    totalBp: y.totalBp!,
    ownBp: y.ownBp!,
  });
  const complete = years.filter((y) => y.complete);
  const latest = years.at(-1);
  const normalRows = counted.filter((m) => !m.special);
  const normalSums = sumOf(normalRows);
  const total = sumOf(counted);
  return {
    months,
    gaps: months.filter((m) => !m.counted).map((m) => m.month),
    years,
    total: { ...total, ...sharesOfSums(total) },
    normal: normalRows.length
      ? { months: normalRows.length, ...normalSums, ...sharesOfSums(normalSums) }
      : null,
    statement:
      complete.length >= 2
        ? { kind: 'trend', from: point(complete[0]!), to: point(complete.at(-1)!) }
        : latest
          ? { kind: 'current', at: point(latest) }
          : null,
    shared: counted.some((m) => m.contributionCents !== 0),
  };
}
