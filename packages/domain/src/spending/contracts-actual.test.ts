import { expect, it } from 'vitest';
import { contractActuals } from './contracts-actual';
import { contractsOverview, type ContractSource } from './contracts';

const plan: ContractSource = {
  id: 'a',
  name: 'Abo',
  categoryId: 'fixed',
  payeeId: 'p',
  categoryKind: 'fixed',
  categoryStage: 1,
  categoryName: 'Abo',
  groupName: 'Test',
  class: 'want',
  rhythm: 'monthly',
  startDate: null,
  endDate: null,
  versions: [{ validFrom: '2024-01-01', amountCents: 2000, currency: 'EUR' }],
};
const payments = [9000, 9000, 12000].map((amountCents, i) => ({
  bookingId: String(i),
  date: ['2025-11-01', '2025-12-01', '2026-01-01'][i]!,
  payeeId: 'p',
  payeeName: 'Test',
  categoryId: 'fixed',
  kind: 'spend' as const,
  amountCents,
}));
function compare(rows = payments, sources = [plan]) {
  return contractActuals(
    contractsOverview('2026-02-14', sources, () => null),
    sources,
    rows,
    new Set(['fixed']),
  );
}
it('compares 20 per month with 90, 90 and 120 across a year boundary', () => {
  const result = compare();
  expect(result.rows[0]).toMatchObject({ planned: 2000, actual: 10000, difference: 8000 });
  expect(result.total).toMatchObject({
    planned: 2000,
    actual: 10000,
    difference: 8000,
    paid: 30000,
  });
});
it('counts each matching split once, including extras, and groups annual and monthly plans', () => {
  const extra = { ...payments[0]!, bookingId: 'extra', amountCents: 300 };
  const result = compare(
    [
      ...payments,
      extra,
      { ...extra, categoryId: 'other' },
      { ...extra, date: '2026-02-01' },
      { ...extra, amountCents: -300 },
    ],
    [
      plan,
      {
        ...plan,
        id: 'b',
        rhythm: 'yearly',
        versions: [{ ...plan.versions[0]!, amountCents: 12000 }],
      },
    ],
  );
  expect(result.rows).toHaveLength(1);
  expect(result.rows[0]).toMatchObject({ planned: 3000, actual: 10100, difference: 7100 });
  expect(result.candidates).toHaveLength(0);
});
it('requires consecutive months, one booking per month and a contract category', () => {
  expect(compare(payments, []).candidates[0]).toMatchObject({ actual: 10000 });
  expect(compare(payments.slice(1), []).candidates).toEqual([]);
  expect(compare([...payments, { ...payments[0]!, bookingId: 'extra' }], []).candidates).toEqual(
    [],
  );
  expect(
    compare(
      payments.map((p) => ({ ...p, categoryId: 'variable' })),
      [],
    ).candidates,
  ).toEqual([]);
  expect(compare(payments.slice(1)).total.actual).toBeNull();
});

it('orders absolute deviations and rounds the total once from its linked splits', () => {
  const second = {
    ...plan,
    id: 'b',
    payeeId: 'q',
    versions: [{ ...plan.versions[0]!, amountCents: 14000 }],
  };
  const result = compare(
    [
      ...payments,
      ...payments.map((p) => ({
        ...p,
        bookingId: 'q' + p.bookingId,
        payeeId: 'q',
        amountCents: 1,
      })),
    ],
    [plan, second],
  );
  expect(result.rows.map((r) => r.difference)).toEqual([-13999, 8000]);
  expect(result.total.bookings.reduce((sum, b) => sum + b.amountCents, 0)).toBe(30003);
  expect(result.total.actual).toBe(10001);
});
it('keeps unlinked plans separate and exposes ambiguous payments without assigning them', () => {
  const unlinked = { ...plan, payeeId: null };
  const result = compare(payments, [unlinked, { ...unlinked, id: 'b' }]);
  expect(result.rows).toHaveLength(2);
  expect(result.total.actual).toBeNull();
  expect(result.unclear.paid).toBe(30000);
  expect(result.candidates).toEqual([]);
});
