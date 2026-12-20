import { expect, it } from 'vitest';
import { raiseSplit, type RaiseBooking } from './raise-split';

function period(
  month: string,
  income: number,
  consumption: number,
  principal: number,
  investment: number,
): RaiseBooking[] {
  return [income, -consumption, -principal, -investment].map((amountCents, i) => ({
    bookingId: month + i,
    date: month + '-10',
    amountCents,
    categoryId: i === 1 ? 'food' : null,
    householdCents: i === 0 ? income : 0,
    installment: i === 2 ? { principalCents: principal, costCents: 0 } : undefined,
    transfer: i === 2 ? 'debt' : i === 3 ? 'investment' : null,
  }));
}
const categories = [{ id: 'food', name: 'Lebensmittel', kind: 'variable', class: 'need' as const }];
const before = period('2024-12', 3600000, 3000000, 300000, 200000);
const after = period('2025-12', 4000000, 3250000, 350000, 200000);
it('reconciles the four uses of the raise to the cent (#1470)', () => {
  const result = raiseSplit('2025-12', [...before, ...after], categories);
  expect(result.income.deltaCents).toBe(400000);
  expect(result.parts.map((p) => [p.id, p.deltaCents, p.share])).toEqual([
    ['consumption', 250000, 0.625],
    ['principal', 50000, 0.125],
    ['investment', 0, 0],
    ['balance', 100000, 0.25],
  ]);
  expect(result.increases[0]).toMatchObject({ name: 'Lebensmittel', deltaCents: 250000 });
  expect(result.current).toEqual(['2025-12']);
  expect(result.previous).toEqual(['2024-12']);
});

it.each([3600000, 3500000])('omits all shares without a raise (%i)', (income) => {
  const result = raiseSplit(
    '2025-12',
    [...before, ...period('2025-12', income, 2500000, 0, 0)],
    categories,
  );
  expect(result.income.deltaCents).toBe(income - 3600000);
  expect(result.parts.every((row) => row.share === null)).toBe(true);
  expect(result.decreases[0]?.deltaCents).toBe(-500000);
});

it('pairs only observed months and reconciles refunds, withdrawals and unknown cash', () => {
  const source = after[1]!;
  const result = raiseSplit(
    '2025-12',
    [
      ...before,
      ...after,
      ...period('2025-11', 90000, 0, 0, 0),
      ...period('2026-01', 5000, 0, 0, 0),
      { ...source, amountCents: 1300 },
      { ...source, categoryId: null, amountCents: -51 },
      { ...source, categoryId: null, amountCents: 800, transfer: 'investment' },
    ],
    categories,
  );
  expect(result.missing).toContain('2024-11');
  expect(result.current).toEqual(['2025-12']);
  expect(result.parts.map((r) => r.deltaCents)).toEqual([248700, 50000, -800, 102049, 51]);
  expect(result.parts.reduce((sum, r) => sum + r.deltaCents, 0)).toBe(400000);
});

it('limits each direction independently and keeps interest in consumption', () => {
  const cats = Array.from({ length: 14 }, (_, i) => ({
    ...categories[0]!,
    id: String(i),
    name: i === 0 ? 'Zinsen' : String(i),
  }));
  const rows = cats.map((c, i) => ({ ...after[1]!, categoryId: c.id, amountCents: i - 7 }));
  const result = raiseSplit('2025-12', [...before, ...rows], cats);
  expect(result.increases.map((r) => r.deltaCents)).toEqual([7, 6, 5, 4, 3]);
  expect(result.decreases.map((r) => r.deltaCents)).toEqual([-6, -5, -4, -3, -2]);
  expect(result.increases[0]?.name).toBe('Zinsen');
});

it('leaves a debt category without a matched schedule in the labelled remainder', () => {
  const result = raiseSplit(
    '2025-12',
    [
      ...before,
      ...after,
      { ...after[1]!, bookingId: 'unmatched', amountCents: -50000, categoryId: 'rate' },
    ],
    [...categories, { id: 'rate', name: 'Kreditrate', class: 'need', kind: 'debt' }],
  );
  expect(result.parts.map((row) => row.deltaCents)).toEqual([250000, 50000, 0, 50000, 50000]);
  expect(result.parts[4]).toMatchObject({
    name: 'nicht zugeordnet (Kreditrate nicht aufteilbar)',
    sources: [{ bookingId: 'unmatched', amountCents: 50000 }],
  });
});
