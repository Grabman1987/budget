import { expect, it } from 'vitest';
import { liquidityReport } from './report';
import { compareLiquidity, type CashRow } from './what-if';

const startDay = '2026-12-31';
const items = Array.from({ length: 6 }, (_, i) => [
  {
    day: `2027-0${i + 1}-01`,
    cents: 300_000,
    kind: 'income' as const,
    incomeId: 'salary',
    label: 'Test income',
  },
  { day: `2027-0${i + 1}-20`, cents: -280_000, kind: 'fixed' as const, label: 'Test costs' },
]).flat();
const { points } = liquidityReport({
  startDay,
  startCents: 500_000,
  items,
  events: [],
  levers: [],
  variableMonthlyCents: 0,
  horizon: '6m',
});
const rows: CashRow[] = [{ day: startDay, cents: 500_000, label: 'Test cash' }, ...items];
const plan = { points, rows };
it('replaces only four scheduled net receipts and resets exactly to today’s plan (#1475)', () => {
  const result = compareLiquidity(plan, {
    income: { id: 'salary', from: '2027-03-01', to: '2027-06-01', cents: 200_000 },
  })!;
  expect(result.plan.end.balanceCents).toBe(620_000);
  expect(result.scenario.end.balanceCents).toBe(220_000);
  expect(result.difference).toBe(-400_000);
  expect(result.scenario.low).toMatchObject({ day: '2027-06-20', balanceCents: 220_000 });
  expect(result.scenario.firstNegative).toBeUndefined();
  expect(result.changes.reduce((sum, row) => sum + row.cents, 0)).toBe(-400_000);
  expect(compareLiquidity(plan, {})!.scenario.points).toEqual(points);
});
it('combines month-end changes, savings and a purchase and reconciles each daily close', () => {
  const result = compareLiquidity(plan, {
    costs: { from: '2027-01-31', cents: -100 },
    savings: { id: '', from: '2027-01-31', cents: 200 },
    purchase: { day: '2027-02-28', cents: 540_000 },
  })!;
  expect(result.scenario.firstNegative).toEqual({ day: '2027-02-28', balanceCents: -200 });
  expect(result.difference).toBe(-540_600);
  expect(result.changes.some((r) => r.day === '2027-03-31')).toBe(true);
  for (const point of result.scenario.points)
    expect(
      [...rows, ...result.changes]
        .filter((r) => r.day <= point.day)
        .reduce((sum, r) => sum + r.cents, 0),
    ).toBe(point.balanceCents);
});
it('rejects missing receipts, invalid dates and fractional cents', () => {
  expect(
    compareLiquidity(plan, {
      income: { id: 'missing', from: '2027-01-01', to: '2027-02-28', cents: 0 },
    }),
  ).toBeNull();
  expect(compareLiquidity(plan, { purchase: { day: '2027-02-29', cents: 10 } })).toBeNull();
  expect(compareLiquidity(plan, { costs: { from: '2027-01-01', cents: 0.1 } })).toBeNull();
});
it('changes only the selected savings payment from its effective date', () => {
  const withSavings = {
    points,
    rows: rows.map((r) => (r.cents < 0 ? { ...r, savingsId: 'external' } : r)),
  };
  const result = compareLiquidity(withSavings, {
    savings: { id: 'external', from: '2027-06-20', cents: 270_000 },
  })!;
  expect(result.changes).toEqual([{ day: '2027-06-20', label: 'Test costs', cents: 10_000 }]);
  expect(result.scenario.end.balanceCents).toBe(630_000);
});
