import { mulDivRound, roundDivCents } from '../wealth/int';

/**
 * Presentation "Normaler Monat" of the report "Einnahmen und Cashflow": does the running salary
 * cover a normal month, or do special payments close the gap? Pure and read-only; the read model
 * in `@budget/db` classifies the same booking splits the report's cashflow uses into facts.
 *
 * Every line is an integer-cent sum over completed months. An average is its sum divided once by
 * its number of months; the normal month is the difference of the displayed averages, so the
 * calculation on the page adds up from top to bottom (docs/rounding.md).
 */

/**
 * `salary`: income type Gehalt. `special`: income type Sonderzahlung. `other`: every other
 * household income (gifts, side income, …), keyed by its income type.
 * `running`, `debt`, `periodic`: spending (positive = spent, a refund is negative), keyed by its
 * category. `debt` is a loan instalment and belongs to the running expenses; `periodic` is spending
 * the app already knows as periodic. One split has exactly one role, so nothing counts twice.
 */
export type NormalMonthRole = 'salary' | 'special' | 'other' | 'running' | 'debt' | 'periodic';

export interface NormalMonthFact {
  /** `YYYY-MM-DD` of the booking. */
  date: string;
  role: NormalMonthRole;
  cents: number;
  /** Income type id for income, category id (or `unclassified`) for spending. */
  key: string;
}

export interface NormalMonthMonth {
  month: string;
  /** Running salary; 0 in a month that cannot be separated. */
  salaryCents: number;
  /** Salary of a month whose special payment is not booked apart; 0 otherwise. */
  inseparableCents: number;
  specialCents: number;
  otherCents: number;
  /** Running expenses without loan instalments. */
  runningCents: number;
  debtCents: number;
  periodicCents: number;
  inseparable: boolean;
  /** No salary is booked in the month: a gap that enters no salary average, never a 0. */
  missing: boolean;
  /** Salary less running expenses and instalments; `null` without a separable salary. */
  resultCents: number | null;
}

export interface NormalMonthBalance {
  /** What the running salary did not cover over the twelve months (never negative). */
  gapCents: number;
  specialCents: number;
  /** Part of the special payments that filled the gap. */
  filledCents: number;
  /** Special payments less the gap; negative when they did not cover it. */
  remainingCents: number;
  /** Basis points of the special payments that remain; `null` without special payments. */
  remainingBp: number | null;
}

export interface NormalMonthDriver {
  key: string;
  /** Spent in the twelve months and in the twelve months before. */
  cents: number;
  priorCents: number;
  changeCents: number;
}

export interface NormalMonthResult {
  months: NormalMonthMonth[];
  /** Twelve completed months: only then a twelfth of the periodic costs exists. */
  complete: boolean;
  /** Months whose salary is running salary alone: the months of the salary average. */
  separableMonths: number;
  /** Months without a booked salary. */
  missingMonths: number;
  totals: {
    salaryCents: number;
    inseparableCents: number;
    specialCents: number;
    otherCents: number;
    runningCents: number;
    debtCents: number;
    periodicCents: number;
    /** All lines together: the cashflow of the months in the existing report. */
    cashflowCents: number;
  };
  /** Other household income per income type, largest first. */
  other: { key: string; cents: number }[];
  average: {
    /** Over the separable months; `null` without one. */
    salaryCents: number | null;
    runningCents: number | null;
    debtCents: number | null;
    periodicTwelfthCents: number | null;
    withoutPeriodicCents: number | null;
    withPeriodicCents: number | null;
  };
  median: { withoutPeriodicCents: number | null; withPeriodicCents: number | null };
  balance: NormalMonthBalance | null;
  /** Why there is no yearly balance: fewer than twelve months, a month not separable or without salary. */
  balanceMissing: 'incomplete' | 'inseparable' | 'missing' | null;
  /** Up to three categories with the largest rise; `null` without twelve months before. */
  drivers: NormalMonthDriver[] | null;
}

const FULL_YEAR = 12;
const DRIVERS = 3;
const SPENDING: ReadonlySet<NormalMonthRole> = new Set(['running', 'debt', 'periodic']);

const add = (a: number, b: number): number => {
  const sum = a + b;
  if (!Number.isSafeInteger(sum))
    throw new RangeError('Normal month sums exceed safe integer cents');
  return sum;
};
const total = (values: Iterable<number>): number => {
  let sum = 0;
  for (const v of values) sum = add(sum, v);
  return sum;
};

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : roundDivCents(add(sorted[mid - 1]!, sorted[mid]!), 2);
}

export function normalMonthReport(input: {
  facts: ReadonlyArray<NormalMonthFact>;
  /** The completed months of the view, ascending; at most the last twelve. */
  months: ReadonlyArray<string>;
  /** The completed months directly before, ascending; a comparison needs all twelve. */
  priorMonths: ReadonlyArray<string>;
  /** Months whose payslip carries a special payment that is not booked apart. */
  inseparableMonths: Iterable<string>;
}): NormalMonthResult {
  const inseparable = new Set(input.inseparableMonths);
  const byMonth = new Map<string, NormalMonthMonth>(
    input.months.map((month) => [
      month,
      {
        month,
        salaryCents: 0,
        inseparableCents: 0,
        specialCents: 0,
        otherCents: 0,
        runningCents: 0,
        debtCents: 0,
        periodicCents: 0,
        inseparable: inseparable.has(month),
        missing: false,
        resultCents: null,
      },
    ]),
  );
  const prior = new Set(input.priorMonths);
  const other = new Map<string, number>();
  const spent = new Map<string, number>();
  const spentBefore = new Map<string, number>();
  for (const f of input.facts) {
    const month = f.date.slice(0, 7);
    if (SPENDING.has(f.role) && prior.has(month))
      spentBefore.set(f.key, add(spentBefore.get(f.key) ?? 0, f.cents));
    const m = byMonth.get(month);
    if (!m) continue;
    if (f.role === 'salary') {
      if (m.inseparable) m.inseparableCents = add(m.inseparableCents, f.cents);
      else m.salaryCents = add(m.salaryCents, f.cents);
    } else if (f.role === 'special') m.specialCents = add(m.specialCents, f.cents);
    else if (f.role === 'other') {
      m.otherCents = add(m.otherCents, f.cents);
      other.set(f.key, add(other.get(f.key) ?? 0, f.cents));
    } else {
      if (f.role === 'running') m.runningCents = add(m.runningCents, f.cents);
      else if (f.role === 'debt') m.debtCents = add(m.debtCents, f.cents);
      else m.periodicCents = add(m.periodicCents, f.cents);
      spent.set(f.key, add(spent.get(f.key) ?? 0, f.cents));
    }
  }
  const months = [...byMonth.values()];
  for (const m of months) {
    // A payslip names a special payment, but the month has no salary booking to separate.
    if (m.inseparable && m.inseparableCents <= 0) {
      m.salaryCents = add(m.salaryCents, m.inseparableCents);
      m.inseparableCents = 0;
      m.inseparable = false;
    }
    m.missing = !m.inseparable && m.salaryCents <= 0;
    m.resultCents =
      m.inseparable || m.missing ? null : add(m.salaryCents, -add(m.runningCents, m.debtCents));
  }

  const sum = (pick: (m: NormalMonthMonth) => number) => total(months.map(pick));
  const totals = {
    salaryCents: sum((m) => m.salaryCents),
    inseparableCents: sum((m) => m.inseparableCents),
    specialCents: sum((m) => m.specialCents),
    otherCents: sum((m) => m.otherCents),
    runningCents: sum((m) => m.runningCents),
    debtCents: sum((m) => m.debtCents),
    periodicCents: sum((m) => m.periodicCents),
    cashflowCents: 0,
  };
  totals.cashflowCents = add(
    total([totals.salaryCents, totals.inseparableCents, totals.specialCents, totals.otherCents]),
    -total([totals.runningCents, totals.debtCents, totals.periodicCents]),
  );

  const count = months.length;
  const complete = count === FULL_YEAR;
  const separable = months.filter((m) => !m.inseparable && !m.missing);
  const missingMonths = months.filter((m) => m.missing).length;
  // One set of months for every line of the normal month: those with a separable salary. A month
  // left out of the salary must not weigh on the expenses it is compared with.
  const mean = (pick: (m: NormalMonthMonth) => number) =>
    separable.length ? roundDivCents(total(separable.map(pick)), separable.length) : null;
  const salaryCents = mean((m) => m.salaryCents);
  const runningCents = mean((m) => m.runningCents);
  const debtCents = mean((m) => m.debtCents);
  const periodicTwelfthCents = complete ? roundDivCents(totals.periodicCents, FULL_YEAR) : null;
  const withoutPeriodicCents =
    salaryCents === null || runningCents === null || debtCents === null
      ? null
      : add(salaryCents, -add(runningCents, debtCents));
  const withPeriodicCents =
    withoutPeriodicCents === null || periodicTwelfthCents === null
      ? null
      : add(withoutPeriodicCents, -periodicTwelfthCents);
  const medianWithout = median(separable.map((m) => m.resultCents!));

  let balance: NormalMonthBalance | null = null;
  const balanceMissing = !complete
    ? ('incomplete' as const)
    : months.some((m) => m.inseparable)
      ? ('inseparable' as const)
      : missingMonths > 0
        ? ('missing' as const)
        : null;
  if (balanceMissing === null) {
    const covered = add(
      totals.salaryCents,
      -total([totals.runningCents, totals.debtCents, totals.periodicCents]),
    );
    const gapCents = Math.max(0, -covered);
    balance = {
      gapCents,
      specialCents: totals.specialCents,
      filledCents: Math.max(0, Math.min(totals.specialCents, gapCents)),
      remainingCents: add(totals.specialCents, -gapCents),
      remainingBp:
        totals.specialCents > 0
          ? mulDivRound(totals.specialCents - gapCents, 10_000, totals.specialCents)
          : null,
    };
  }

  const drivers =
    complete && input.priorMonths.length === FULL_YEAR
      ? [...new Set([...spent.keys(), ...spentBefore.keys()])]
          .map((key) => {
            const cents = spent.get(key) ?? 0;
            const priorCents = spentBefore.get(key) ?? 0;
            return { key, cents, priorCents, changeCents: add(cents, -priorCents) };
          })
          .filter((d) => d.changeCents > 0)
          .sort((a, b) => b.changeCents - a.changeCents || a.key.localeCompare(b.key))
          .slice(0, DRIVERS)
      : null;

  return {
    months,
    complete,
    separableMonths: separable.length,
    missingMonths,
    totals,
    other: [...other.entries()]
      .map(([key, cents]) => ({ key, cents }))
      .filter((o) => o.cents !== 0)
      .sort((a, b) => b.cents - a.cents || a.key.localeCompare(b.key)),
    average: {
      salaryCents,
      runningCents,
      debtCents,
      periodicTwelfthCents,
      withoutPeriodicCents,
      withPeriodicCents,
    },
    median: {
      withoutPeriodicCents: medianWithout,
      withPeriodicCents:
        medianWithout === null || periodicTwelfthCents === null
          ? null
          : medianWithout - periodicTwelfthCents,
    },
    balance,
    balanceMissing,
    drivers,
  };
}
