import { expect, it } from 'vitest';
import type { ContactMovement } from '@budget/domain';
import {
  currentStretchStart,
  earmarkPairs,
  giftInfo,
  groupByMonth,
  GIFT_MEMO,
  outlaySettlement,
  runningBalances,
  settledSplitIds,
} from './contact-statement-rows';

const move = (splitId: string, date: string, amountCents: number, memo: string | null = null) =>
  ({ splitId, bookingId: `b-${splitId}`, date, amountCents, memo }) as ContactMovement;

const movements = [
  move('o1', '2026-08-03', -1000),
  move('r1', '2026-08-20', 1000),
  move('o2', '2026-09-02', -2100),
  move('o3', '2026-10-05', -500),
  move('g1', '2026-10-06', 500, GIFT_MEMO),
];

it('derives balances per month end and the current stretch after the last zero', () => {
  const { after, monthEnd } = runningBalances(movements);
  expect(after.get('r1')).toBe(0);
  expect(monthEnd.get('2026-09')).toBe(2100);
  expect(monthEnd.get('2026-10')).toBe(2100);
  expect(currentStretchStart(movements, new Set(['o2', 'o3']))).toBe(2);
  expect(currentStretchStart(movements.slice(0, 2), new Set())).toBe(2);
});

it('groups rows by month with the end balance of the full statement', () => {
  const { monthEnd } = runningBalances(movements);
  const groups = groupByMonth(movements.slice(2), monthEnd);
  expect(groups.map((g) => [g.title, g.rows.length, g.endBalanceCents])).toEqual([
    ['September 2026', 1, 2100],
    ['Oktober 2026', 2, 2100],
  ]);
});

it('recognises gift receipts and gifted outlays', () => {
  const { giftReceiptIds, giftedByOutlay } = giftInfo({
    movements,
    receipts: [
      { receiptSplitId: 'r1', allocations: [{ outlaySplitId: 'o1', amountCents: 1000 }] },
      { receiptSplitId: 'g1', allocations: [{ outlaySplitId: 'o3', amountCents: 500 }] },
    ],
  });
  expect([...giftReceiptIds]).toEqual(['g1']);
  expect(giftedByOutlay.get('o3')).toBe(500);
  expect(giftedByOutlay.has('o1')).toBe(false);
});

const outlayRow = (splitId: string, amountCents: number, remainingCents: number) => ({
  splitId,
  amountCents,
  remainingCents,
});

it('derives open, partial and settled outlays with who paid them', () => {
  const statement = {
    movements: [
      move('o1', '2026-10-03', -1000),
      move('o2', '2026-10-04', -3000),
      move('o3', '2026-10-05', -500),
      move('r1', '2026-10-20', 1000 + 800),
    ],
    outlays: [outlayRow('o1', -1000, 0), outlayRow('o2', -3000, 2200), outlayRow('o3', -500, 500)],
    receipts: [
      {
        receiptSplitId: 'r1',
        allocations: [
          { outlaySplitId: 'o1', amountCents: 1000 },
          { outlaySplitId: 'o2', amountCents: 800 },
        ],
        creditCents: 0,
      },
    ],
  };
  expect(outlaySettlement(statement, 'o1')).toMatchObject({ state: 'settled', paidCents: 1000 });
  expect(outlaySettlement(statement, 'o2')).toMatchObject({
    state: 'partial',
    paidCents: 800,
    remainingCents: 2200,
    payers: [{ date: '2026-10-20', amountCents: 800 }],
  });
  expect(outlaySettlement(statement, 'o3')).toMatchObject({ state: 'open', paidCents: 0 });
  expect(outlaySettlement(statement, 'r1')).toBeNull();
});

it('hides settled outlays and receipts that only touch them, keeping open and credit rows', () => {
  const statement = {
    movements: [
      move('o1', '2026-10-03', -1000),
      move('o2', '2026-10-04', -3000),
      move('r1', '2026-10-20', 1800),
      move('r2', '2026-10-21', 700),
    ],
    outlays: [outlayRow('o1', -1000, 0), outlayRow('o2', -3000, 2200)],
    receipts: [
      {
        receiptSplitId: 'r1',
        allocations: [
          { outlaySplitId: 'o1', amountCents: 1000 },
          { outlaySplitId: 'o2', amountCents: 800 },
        ],
        creditCents: 0,
      },
      { receiptSplitId: 'r2', allocations: [], creditCents: 700 },
    ],
    credits: [{ receiptSplitId: 'r2', remainingCents: 700 }],
  };
  // r1 also paid an open outlay, so r1 stays and so does o1 (hidden rows must net to zero).
  expect([...settledSplitIds(statement)]).toEqual([]);
  statement.outlays[1] = outlayRow('o2', -3000, 0);
  statement.receipts[0]!.allocations[1]!.amountCents = 2000;
  statement.receipts[0]!.allocations[0]!.amountCents = 1000;
  expect(new Set(settledSplitIds(statement))).toEqual(new Set(['o1', 'o2', 'r1']));
});

it('collapses an earmark booking into its credit half and detects re-purposing', () => {
  const half = (splitId: string, amountCents: number, extra: Partial<ContactMovement>) =>
    ({
      ...move(splitId, '2026-10-10', amountCents),
      bookingId: 'earmark',
      bookingAmountCents: 0,
      ...extra,
    }) as ContactMovement;
  const pairs = earmarkPairs([
    move('r0', '2026-10-01', 5000),
    half('d', -5000, { creditSourceSplitId: 'r0' }),
    half('c', 5000, {
      creditOnly: true,
      creditCategoryId: 'cat',
      categoryName: 'Vorgemerkt: Reise',
    }),
  ]);
  expect([...pairs.collapsedDebitIds]).toEqual(['d']);
  expect(pairs.labels.get('c')?.label).toBe('Guthaben vorgemerkt für Reise');
  const again = earmarkPairs([
    half('c0', 5000, { creditOnly: true, creditCategoryId: 'x', bookingId: 'first' }),
    { ...half('d', -5000, { creditSourceSplitId: 'c0' }), bookingId: 'second' },
    {
      ...half('c', 5000, {
        creditOnly: true,
        creditCategoryId: 'cat',
        categoryName: 'Vorgemerkt: Urlaub',
      }),
      bookingId: 'second',
    },
  ]);
  expect(again.labels.get('c')?.label).toBe('umgewidmet für Urlaub');
});
