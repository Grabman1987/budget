import { describe, expect, it } from 'vitest';
import { normalMonthReport, type NormalMonthFact } from './normal-month';

const months = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => {
    const index = from + i;
    return `${2024 + Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
  });
const YEAR = months(12, 12); // 2025-01 … 2025-12
const PRIOR = months(0, 12); // 2024-01 … 2024-12

/** Invented reference case of the assignment. */
function reference(): NormalMonthFact[] {
  const facts: NormalMonthFact[] = [];
  for (const month of YEAR) {
    facts.push({ date: `${month}-15`, role: 'salary', cents: 300_000, key: 'income-salary' });
    facts.push({ date: `${month}-03`, role: 'running', cents: 200_000, key: 'rent' });
    facts.push({ date: `${month}-20`, role: 'running', cents: 90_000, key: 'food' });
  }
  facts.push({ date: '2025-06-15', role: 'special', cents: 300_000, key: 'income-special' });
  facts.push({ date: '2025-11-15', role: 'special', cents: 300_000, key: 'income-special' });
  facts.push({ date: '2025-03-01', role: 'periodic', cents: 240_000, key: 'insurance' });
  facts.push({ date: '2025-09-01', role: 'periodic', cents: 120_000, key: 'car' });
  return facts;
}
const run = (
  facts: NormalMonthFact[],
  extra: Partial<Parameters<typeof normalMonthReport>[0]> = {},
) => normalMonthReport({ facts, months: YEAR, priorMonths: [], inseparableMonths: [], ...extra });

describe('normalMonthReport', () => {
  it('reference case: +100 without, −200 with periodic costs, 60 % of the special payments remain', () => {
    const r = run(reference());
    expect(r.complete).toBe(true);
    expect(r.average).toEqual({
      salaryCents: 300_000,
      runningCents: 290_000,
      debtCents: 0,
      periodicTwelfthCents: 30_000,
      withoutPeriodicCents: 10_000,
      withPeriodicCents: -20_000,
    });
    expect(r.median).toEqual({ withoutPeriodicCents: 10_000, withPeriodicCents: -20_000 });
    expect(r.balance).toEqual({
      gapCents: 240_000,
      specialCents: 600_000,
      filledCents: 240_000,
      remainingCents: 360_000,
      remainingBp: 6000,
    });
    expect(r.balanceMissing).toBeNull();
    expect(r.totals.cashflowCents).toBe(360_000);
  });

  it('a special payment does not change the normal month', () => {
    const without = run(reference().filter((f) => f.role !== 'special'));
    const more = run([
      ...reference(),
      { date: '2025-12-15', role: 'special', cents: 900_000, key: 'income-special' },
    ]);
    expect(without.average).toEqual(run(reference()).average);
    expect(more.average).toEqual(run(reference()).average);
    expect(more.median).toEqual(run(reference()).median);
    // No special payment: nothing to fill the gap with, so no share.
    expect(without.balance).toMatchObject({ gapCents: 240_000, remainingCents: -240_000 });
    expect(without.balance?.remainingBp).toBeNull();
  });

  it('a periodic payment counts once: as a twelfth, never as a running expense as well', () => {
    const r = run(reference());
    const march = r.months.find((m) => m.month === '2025-03')!;
    expect(march.runningCents).toBe(290_000);
    expect(march.periodicCents).toBe(240_000);
    expect(r.totals.runningCents + r.totals.debtCents + r.totals.periodicCents).toBe(
      12 * 290_000 + 360_000,
    );
  });

  it('all lines together are the cashflow of the months', () => {
    const facts: NormalMonthFact[] = [
      ...reference(),
      { date: '2025-02-10', role: 'other', cents: 50_000, key: 'income-gift' },
      { date: '2025-04-02', role: 'debt', cents: 40_000, key: 'loan' },
      { date: '2025-05-05', role: 'running', cents: -12_345, key: 'food' }, // refund
    ];
    const r = run(facts);
    const t = r.totals;
    expect(
      t.salaryCents +
        t.inseparableCents +
        t.specialCents +
        t.otherCents -
        t.runningCents -
        t.debtCents -
        t.periodicCents,
    ).toBe(t.cashflowCents);
    expect(t.cashflowCents).toBe(360_000 + 50_000 - 40_000 + 12_345);
    expect(r.other).toEqual([{ key: 'income-gift', cents: 50_000 }]);
    expect(r.average.debtCents).toBe(3_333); // 40.000 / 12, rounded once
  });

  it('a month whose special payment is not booked apart is named and not estimated', () => {
    const facts = reference().filter(
      (f) => !(f.role === 'special' && f.date.startsWith('2025-11')),
    );
    facts.push({ date: '2025-11-16', role: 'salary', cents: 300_000, key: 'income-salary' });
    const r = run(facts, { inseparableMonths: ['2025-11'] });
    const november = r.months.find((m) => m.month === '2025-11')!;
    expect(november).toMatchObject({
      inseparable: true,
      salaryCents: 0,
      inseparableCents: 600_000,
    });
    expect(november.resultCents).toBeNull();
    expect(r.separableMonths).toBe(11);
    expect(r.average.salaryCents).toBe(300_000); // eleven months, not twelve with a guess
    expect(r.average.withPeriodicCents).toBe(-20_000);
    expect(r.balance).toBeNull();
    expect(r.balanceMissing).toBe('inseparable');
    expect(r.totals.cashflowCents).toBe(360_000);
  });

  it('a month without a booked salary is a named gap, not a salary of 0', () => {
    const r = run(
      reference().filter((f) => !(f.role === 'salary' && f.date.startsWith('2025-04'))),
    );
    const april = r.months.find((m) => m.month === '2025-04')!;
    expect(april).toMatchObject({ missing: true, salaryCents: 0, resultCents: null });
    expect(r.missingMonths).toBe(1);
    expect(r.separableMonths).toBe(11);
    expect(r.average.salaryCents).toBe(300_000);
    expect(r.balance).toBeNull();
    expect(r.balanceMissing).toBe('missing');
  });

  it('averages and median use the same months: expenses of a left-out month do not weigh in', () => {
    const facts = [
      ...reference(),
      // November carries an unseparated special payment and an unusually dear month.
      { date: '2025-11-25', role: 'running' as const, cents: 210_000, key: 'food' },
      { date: '2025-11-26', role: 'debt' as const, cents: 60_000, key: 'loan' },
    ];
    const r = run(facts, { inseparableMonths: ['2025-11'] });
    expect(r.separableMonths).toBe(11);
    expect(r.average).toMatchObject({
      salaryCents: 300_000,
      runningCents: 290_000,
      debtCents: 0,
      withoutPeriodicCents: 10_000,
    });
    expect(r.median.withoutPeriodicCents).toBe(10_000);
    // The sums still hold every month, so all lines add up to the cashflow.
    expect(r.totals.runningCents).toBe(12 * 290_000 + 210_000);
    expect(r.totals.debtCents).toBe(60_000);
  });

  it('a payslip special month without any salary booking is a missing month, not an inseparable one', () => {
    const facts = reference().filter((f) => !(f.role === 'salary' && f.date.startsWith('2025-05')));
    const r = run(facts, { inseparableMonths: ['2025-05'] });
    const may = r.months.find((m) => m.month === '2025-05')!;
    expect(may).toMatchObject({ inseparable: false, missing: true, inseparableCents: 0 });
    expect(r.balanceMissing).toBe('missing');
  });

  it('a month whose salary nets to zero or less is left out of every average', () => {
    const facts = [
      ...reference(),
      { date: '2025-02-20', role: 'salary' as const, cents: -300_000, key: 'income-salary' },
    ];
    const r = run(facts);
    expect(r.months.find((m) => m.month === '2025-02')).toMatchObject({ missing: true });
    expect(r.separableMonths).toBe(11);
    expect(r.average.salaryCents).toBe(300_000);
    expect(r.totals.salaryCents).toBe(11 * 300_000);
  });

  it('fewer than twelve completed months: no twelfth, no yearly balance', () => {
    const r = normalMonthReport({
      facts: reference(),
      months: YEAR.slice(6),
      priorMonths: [],
      inseparableMonths: [],
    });
    expect(r.complete).toBe(false);
    expect(r.months).toHaveLength(6);
    expect(r.average.withoutPeriodicCents).toBe(10_000);
    expect(r.average.periodicTwelfthCents).toBeNull();
    expect(r.average.withPeriodicCents).toBeNull();
    expect(r.median.withPeriodicCents).toBeNull();
    expect(r.balance).toBeNull();
    expect(r.balanceMissing).toBe('incomplete');
  });

  it('the median shows a single outlier that moves the average', () => {
    const facts = reference();
    facts.push({ date: '2025-08-08', role: 'running', cents: 1_200_000, key: 'repair' });
    const r = run(facts);
    expect(r.average.withoutPeriodicCents).toBe(-90_000);
    expect(r.median.withoutPeriodicCents).toBe(10_000);
  });

  it('names the three categories that grew most against their own twelve months before', () => {
    const facts = reference();
    for (const month of PRIOR) {
      facts.push({ date: `${month}-03`, role: 'running', cents: 180_000, key: 'rent' }); // +240.000
      facts.push({ date: `${month}-20`, role: 'running', cents: 95_000, key: 'food' }); // −60.000
    }
    facts.push({ date: '2024-03-01', role: 'periodic', cents: 200_000, key: 'insurance' }); // +40.000
    // 'car' is new: +120.000
    const r = run(facts, { priorMonths: PRIOR });
    expect(r.drivers).toEqual([
      { key: 'rent', cents: 2_400_000, priorCents: 2_160_000, changeCents: 240_000 },
      { key: 'car', cents: 120_000, priorCents: 0, changeCents: 120_000 },
      { key: 'insurance', cents: 240_000, priorCents: 200_000, changeCents: 40_000 },
    ]);
    // Without twelve months before there is no comparison, and none is invented.
    expect(run(reference(), { priorMonths: PRIOR.slice(1) }).drivers).toBeNull();
  });

  it('ignores facts outside its months and survives an empty ledger', () => {
    const r = run([
      ...reference(),
      { date: '2026-01-15', role: 'salary', cents: 999_999, key: 's' },
    ]);
    expect(r.totals.salaryCents).toBe(3_600_000);
    const empty = normalMonthReport({
      facts: [],
      months: [],
      priorMonths: [],
      inseparableMonths: [],
    });
    expect(empty.months).toEqual([]);
    expect(empty.average.salaryCents).toBeNull();
    expect(empty.balanceMissing).toBe('incomplete');
  });
});
