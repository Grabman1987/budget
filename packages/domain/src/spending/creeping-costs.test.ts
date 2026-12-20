import { expect, it } from 'vitest';
import { addMonths } from '../date';
import type { OverviewSplit } from '../overview/figures';
import { creepingCosts } from './creeping-costs';

function entry(month: number, categoryId: string | null, amountCents: number): OverviewSplit {
  return {
    bookingId: `b-${month}-${categoryId}`,
    date: addMonths('2024-01', month) + '-01',
    kind: categoryId === null ? 'income' : 'spend',
    categoryId,
    amountCents,
    incomeGroup: categoryId === null ? 'household' : null,
    incomeTypeId: categoryId === null ? 'salary' : null,
    payeeId: 'p',
    payeeName: 'Test A',
  };
}
const income = Array.from({ length: 24 }, (_, i) => entry(i, null, i < 12 ? 300000 : 315000));
function report(splits: OverviewSplit[], periodic = false) {
  return creepingCosts(
    '2026-01',
    ['A', 'B', 'C', 'D'].map((id) => ({
      id,
      name: id,
      groupName: 'Test',
      class: 'need',
      kind: periodic ? 'periodic' : 'variable',
    })),
    splits,
    () => false,
  );
}

it('compares the two closed years by euro increase (#1473)', () => {
  const result = report([
    ...income,
    entry(0, 'A', 120000),
    entry(12, 'A', 180000),
    entry(0, 'B', 240000),
    entry(12, 'B', 246000),
    entry(0, 'C', 1000),
    entry(12, 'C', 4000),
    entry(12, 'D', 30000),
    entry(24, 'B', 500000),
  ]);
  expect(result.year.income).toMatchObject({ before: 3600000, after: 3780000, changeBp: 500 });
  expect(
    result.year.rows.map(({ name, changeCents, changeBp, isNew, faster }) => ({
      name,
      changeCents,
      changeBp,
      isNew,
      faster,
    })),
  ).toEqual([
    { name: 'A', changeCents: 60000, changeBp: 5000, isNew: false, faster: true },
    { name: 'D', changeCents: 30000, changeBp: null, isNew: true, faster: false },
  ]);
});
it('does not flag annual insurance in the recent window', () => {
  const result = report([...income, entry(10, 'A', 24000), entry(22, 'A', 36000)], true);
  expect(result.year.rows[0]?.changeCents).toBe(12000);
  expect(result.recent.rows).toEqual([]);
});
it('nets refunds and reconciles monthly contributions after a single rounding', () => {
  const result = report([
    ...income,
    entry(9, 'A', 12001),
    entry(21, 'A', 30000),
    entry(22, 'A', -3000),
  ]);
  expect(result.year.rows[0]).toMatchObject({ changeCents: 14999 });
  const row = result.recent.rows[0]!;
  expect(row.changeCents).toBe(8000);
  expect(row.payees[0]?.bookings.reduce((n, b) => n + b.contribution, 0)).toBe(8000);
});
it('names gaps separately for each window and never counts capital as income', () => {
  const result = report([
    ...income.slice(1),
    { ...entry(23, null, 50000), incomeGroup: 'capital' },
  ]);
  expect(result.year.missing).toEqual(['2024-01']);
  expect(result.year.income).toBeNull();
  expect(result.recent.missing).toEqual([]);
  expect(result.recent.income?.after).toBe(945000);
});

it('separates unclear inflows, untargeted refunds and unclassified spending', () => {
  const result = report([
    ...income,
    { ...entry(23, null, 5000), incomeGroup: 'unclassified' },
    { ...entry(23, null, 3000), incomeGroup: 'refund' },
    { ...entry(23, 'A', 1500), categoryId: null },
  ]);
  expect(result.year.income?.after).toBe(3780000);
  expect(result.year.rows).toEqual([]);
  expect(result.year.notes).toMatchObject([
    { kind: 'uncategorized', after: 1500 },
    { kind: 'unclassified', after: 5000 },
    { kind: 'refund', after: 3000 },
  ]);
});

it('reconciles multiple payees and excludes only the linked periodic part', () => {
  const result = creepingCosts(
    '2026-01',
    ['A', 'B'].map((id) => ({ id, name: id, groupName: 'Test', class: 'need' })),
    [
      ...income,
      entry(23, 'A', 6001),
      { ...entry(23, 'B', 30000), bookingId: 'b-23-A' },
      { ...entry(22, 'A', 6001), payeeId: 'q', payeeName: 'Test B' },
    ],
    (booking, category) => booking === 'b-23-A' && category === 'B',
  );
  expect(result.recent.rows).toMatchObject([
    { id: 'A', changeCents: 4001, payees: [{ changeCents: 2000 }, { changeCents: 2001 }] },
  ]);
});
