import { expect, it } from 'vitest';
import { savingsRateOf } from './tables';
import { savingsBookings, savingsWithPrincipal } from './savings-principal';

const month = '2026-03';
const date = month + '-05';
const category = {
  id: 'rate',
  kind: 'debt',
  class: 'need',
  name: 'Rate',
  groupId: 'g',
  groupName: 'Gruppe',
} as const;
const categories = [category, { ...category, id: 'other', kind: 'variable' }];
const base = savingsRateOf(
  [
    {
      month,
      income: { salary: 400000 },
      spending: { rate: 75000, other: 345000 },
      assigned: {},
      netWorthCents: null,
      moneyAgeDays: null,
    },
  ],
  { categories, incomeTypes: [{ id: 'salary', name: 'Gehalt', role: 'income' }] },
);
const loan = {
  id: 'loan',
  openingBalanceCents: -1500000,
  openingDate: '2025-01-01',
  currency: 'EUR',
  interestRateBp: 1200,
  monthlyFeeCents: 0,
  installmentCents: 75000,
  rateChanges: [],
};
const payment = {
  date,
  bookingId: 'payment',
  accountId: 'cash',
  transferAccountId: 'loan',
  categoryId: 'rate',
  amountCents: -75000,
};
const spend = {
  date,
  bookingId: 'payment',
  kind: 'spend' as const,
  categoryId: 'rate',
  amountCents: 75000,
  incomeTypeId: null,
  incomeGroup: null,
  payeeName: null,
  payeeId: null,
};
const sources = [
  spend,
  { ...spend, categoryId: 'other', amountCents: 345000 },
  {
    ...spend,
    bookingId: 'salary',
    kind: 'income' as const,
    categoryId: null,
    incomeTypeId: 'salary',
    incomeGroup: 'household' as const,
    amountCents: 400000,
  },
];

it('keeps the original −5.0% and counts only principal for +10.0% (#1469)', () => {
  const rows = savingsBookings(sources, categories, [payment], [loan]);
  expect(base).toEqual({ incomeCents: 400000, consumptionCents: 420000, rateBp: -500 });
  expect(savingsWithPrincipal(base, rows)).toMatchObject({
    rateBp: 1000,
    principalCents: 60000,
    costCents: 15000,
    savedCents: 40000,
  });
});

it.each([
  [1000000, 0],
  [975000, 25000],
])('nets a replacement loan of %i against a €10,000 payoff', (draw, expected) => {
  const old = {
    ...loan,
    openingBalanceCents: -1000000,
    installmentCents: 1000000,
    interestRateBp: 0,
  };
  const rows = savingsBookings(
    [{ ...spend, amountCents: 1000000 }, sources[2]!],
    categories,
    [
      { ...payment, amountCents: -1000000 },
      {
        ...payment,
        bookingId: 'draw',
        accountId: 'new',
        transferAccountId: 'cash',
        categoryId: null,
        amountCents: -draw,
      },
    ],
    [old, { ...loan, id: 'new', openingBalanceCents: 0 }],
  );
  const result = savingsWithPrincipal({ ...base, consumptionCents: 1000000, rateBp: -15000 }, rows);
  expect(result.principalCents).toBe(expected);
  expect(result.principal.map((r) => r.amountCents)).toEqual([1000000, -draw]);
  expect(result.costCents).toBe(0);
});

it.each(['interestRateBp', 'installmentCents', 'monthlyFeeCents'] as const)(
  'leaves the rate unresolved without %s',
  (key) => {
    const rows = savingsBookings(sources, categories, [payment], [{ ...loan, [key]: null }]);
    expect(savingsWithPrincipal(base, rows)).toMatchObject({
      rateBp: null,
      costCents: null,
      principalCents: null,
      unresolvedCents: 75000,
      unresolved: [{ bookingId: 'payment' }],
    });
  },
);

it('does not infer a loan from a category, an unmatched amount or a duplicate payment', () => {
  for (const ledger of [[], [{ ...payment, amountCents: -74999 }], [payment, payment]]) {
    const rows = savingsBookings(sources, categories, ledger, [loan]);
    expect(savingsWithPrincipal(base, rows).rateBp).toBeNull();
  }
});

it('uses dated interest, prior movements and fees, and reconciles each drill-down', () => {
  const rows = savingsBookings(
    [
      ...sources,
      { ...spend, kind: 'income', incomeGroup: 'capital', incomeTypeId: 'capital' },
      { ...spend, categoryId: 'future' },
    ],
    [...categories, { ...category, id: 'future', class: 'future' }],
    [
      payment,
      {
        ...payment,
        date: '2026-02-05',
        bookingId: 'previous',
        accountId: 'loan',
        transferAccountId: 'cash',
        amountCents: 100000,
      },
    ],
    [{ ...loan, interestRateBp: 0, rateChanges: [{ month, rateBp: 1200 }], monthlyFeeCents: 500 }],
  );
  const result = savingsWithPrincipal(base, rows);
  expect(result.costCents).toBe(14500);
  expect(result.principalCents).toBe(60500);
  expect(
    [result.income, result.consumption, result.costs, result.principal].map((items) =>
      items.reduce((sum, r) => sum + r.amountCents, 0),
    ),
  ).toEqual([400000, 420000, 14500, 60500]);
  expect(
    savingsWithPrincipal(
      { ...base, incomeCents: 0, rateBp: null },
      rows.filter((r) => r.kind !== 'income'),
    ).rateBp,
  ).toBeNull();
});

it('caps an old loan payoff when a replacement opens with debt but no draw transfer', () => {
  const rows = savingsBookings(
    sources,
    categories,
    [payment],
    [
      { ...loan, openingBalanceCents: -75000, interestRateBp: 0 },
      { ...loan, id: 'replacement', openingDate: date, openingBalanceCents: -75000 },
    ],
  );
  expect(savingsWithPrincipal(base, rows)).toMatchObject({ principalCents: 0, rateBp: -500 });
});
