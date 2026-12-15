import { describe, expect, it } from 'vitest';
import { costSalaryReport, type CostSalaryFact } from './cost-salary';

// Invented figures only. Expected values are literals, worked out by hand from the owner's case.
const monthsOf = (year: number, from = 1, to = 12) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${year}-${String(from + i).padStart(2, '0')}`);
const fact = (date: string, role: CostSalaryFact['role'], cents: number): CostSalaryFact => ({
  date,
  role,
  cents,
});
const usual = (months: string[], salary = 300_000, cost = 120_000, contribution = 40_000) =>
  months.flatMap((m) => [
    fact(`${m}-15`, 'salary', salary),
    fact(`${m}-03`, 'cost', cost),
    fact(`${m}-02`, 'contribution', contribution),
  ]);
const run = (
  facts: CostSalaryFact[],
  months: string[],
  special: string[] = [],
  today = '2034-03-20',
) => costSalaryReport({ facts, months, specialMonths: new Set(special), today });

describe('costSalaryReport', () => {
  it('matches the reference case', () => {
    const months = monthsOf(2033);
    const r = run(
      [
        ...usual(months),
        fact('2033-06-15', 'salary', 300_000),
        fact('2033-11-15', 'salary', 300_000),
      ],
      months,
      ['2033-06', '2033-11'],
    );
    expect(r.years).toHaveLength(1);
    expect(r.years[0]).toMatchObject({
      months: 12,
      complete: true,
      salaryCents: 4_200_000,
      averageSalaryCents: 350_000,
      averageCostCents: 120_000,
      averageOwnCents: 80_000,
      totalBp: 3430,
      ownBp: 2290,
      change: null,
    });
    expect(r.normal).toMatchObject({ months: 10, totalBp: 4000, ownBp: 2670 });
    expect(r.statement).toEqual({
      kind: 'current',
      at: { year: '2033', totalBp: 3430, ownBp: 2290 },
    });
  });

  it('lowers only the own share by a contribution and both by a provider credit', () => {
    const months = monthsOf(2033, 1, 1);
    const base = [fact('2033-01-15', 'salary', 300_000), fact('2033-01-03', 'cost', 120_000)];
    expect(run(base, months).total).toMatchObject({ totalBp: 4000, ownBp: 4000 });
    expect(run([...base, fact('2033-01-30', 'contribution', 40_000)], months).total).toMatchObject({
      costCents: 120_000,
      ownCents: 80_000,
      totalBp: 4000,
      ownBp: 2670,
    });
    expect(run([...base, fact('2033-01-30', 'cost', -30_000)], months).total).toMatchObject({
      costCents: 90_000,
      ownCents: 90_000,
      totalBp: 3000,
      ownBp: 3000,
    });
  });

  it('keeps the yearly sum and shows a negative own share when contributions arrive early', () => {
    const months = monthsOf(2033);
    // The contribution for February already arrives on 31 January, and so on.
    const facts = usual(months, 300_000, 120_000, 0).concat(
      fact('2033-01-01', 'contribution', 90_000),
      fact('2033-01-31', 'contribution', 90_000),
      ...months.slice(2).map((m) => fact(`${m}-01`, 'contribution', 90_000)),
    );
    const r = run(facts, months);
    expect(r.months[0]).toMatchObject({ contributionCents: 180_000, ownCents: -60_000 });
    expect(r.months[1]).toMatchObject({ contributionCents: 0, ownCents: 120_000 });
    expect(r.years[0]).toMatchObject({
      contributionCents: 1_080_000,
      ownCents: 360_000,
      ownBp: 1000,
    });
  });

  it('names a month without salary as a gap and leaves its costs out', () => {
    const months = monthsOf(2033);
    const facts = usual(months).filter((f) => f.role !== 'salary' || !f.date.startsWith('2033-04'));
    const r = run(facts, months);
    expect(r.gaps).toEqual(['2033-04']);
    expect(r.months[3]).toMatchObject({ counted: false, costCents: 120_000 });
    expect(r.years[0]).toMatchObject({
      months: 11,
      complete: false,
      costCents: 1_320_000,
      totalBp: 4000,
    });
  });

  it('has no share, year or statement without any salary', () => {
    const r = run([fact('2033-01-03', 'cost', 120_000)], monthsOf(2033, 1, 2));
    expect(r.years).toEqual([]);
    expect(r.normal).toBeNull();
    expect(r.statement).toBeNull();
    expect(r.total).toMatchObject({ totalBp: null, ownBp: null });
  });

  it('compares complete years only and labels partial ones', () => {
    const months = [
      ...monthsOf(2030, 6),
      ...monthsOf(2031),
      ...monthsOf(2032),
      ...monthsOf(2033, 1, 3),
    ];
    const facts = [
      ...usual(monthsOf(2030, 6)),
      ...usual(monthsOf(2031), 300_000, 120_000, 36_000),
      ...usual(monthsOf(2032), 300_000, 120_000, 51_300),
      ...usual(monthsOf(2033, 1, 3)),
    ];
    const r = run(facts, months, [], '2033-03-20');
    expect(r.years.map((y) => [y.year, y.complete, y.running, y.months, y.change])).toEqual([
      ['2030', false, false, 7, null],
      ['2031', true, false, 12, null],
      ['2032', true, false, 12, { totalBp: 0, ownBp: -510 }],
      ['2033', false, true, 3, null],
    ]);
    expect(r.years[0]).toMatchObject({ firstMonth: '2030-06', lastMonth: '2030-12' });
    expect(r.statement).toEqual({
      kind: 'trend',
      from: { year: '2031', totalBp: 4000, ownBp: 2800 },
      to: { year: '2032', totalBp: 4000, ownBp: 2290 },
    });
  });

  it('never compares across a missing or incomplete year in between', () => {
    const months = [...monthsOf(2030), ...monthsOf(2031), ...monthsOf(2032)];
    const facts = usual(months).filter(
      (f) => !(f.role === 'salary' && f.date.startsWith('2031-05')),
    );
    const r = run(facts, months);
    expect(r.years.map((y) => y.change)).toEqual([null, null, null]);
    expect(r.statement).toMatchObject({
      kind: 'trend',
      from: { year: '2030' },
      to: { year: '2032' },
    });
  });

  it('ignores facts outside the window and after today', () => {
    const r = run(
      [...usual(['2033-01', '2033-02']), fact('2033-02-21', 'cost', 999)],
      ['2033-02'],
      [],
      '2033-02-20',
    );
    expect(r.total).toMatchObject({ salaryCents: 300_000, costCents: 120_000 });
  });
});
