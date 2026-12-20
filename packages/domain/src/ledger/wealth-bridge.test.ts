import { expect, it } from 'vitest';
import { wealthBridge, type BridgeAccount } from './wealth-bridge';

const accounts: BridgeAccount[] = [
  { id: 'loan', type: 'loan', start: -2200000, end: -1800000 },
  { id: 'card', type: 'credit_card', start: 0, end: -100000 },
  { id: 'cash', type: 'checking', start: 100000, end: 90000 },
  { id: 'fund', type: 'brokerage', investment: true, start: 100000, end: 50000 },
];
const movements = [
  { accountId: 'cash', bookingId: 'salary', cents: 300000, kind: 'saved' },
  { accountId: 'cash', bookingId: 'interest', cents: 10000, kind: 'capital' },
  { accountId: 'cash', bookingId: 'adjustment', cents: -20000, kind: 'reconciliation' },
  { accountId: 'cash', bookingId: 'payment', cents: -300000, kind: 'transfer' },
  { accountId: 'card', bookingId: 'refinance', cents: -100000, kind: 'transfer' },
  { accountId: 'loan', bookingId: 'principal', cents: 400000, kind: 'transfer' },
] as const;
it('explains the same 2400 euros in both views (#1471)', () => {
  const result = wealthBridge(accounts, movements, []);
  expect(result.start.cents).toBe(-2000000);
  expect(result.end.cents).toBe(-1760000);
  expect(result.delta.cents).toBe(240000);
  expect(
    [result.saved, result.market, result.capital, result.corrections, result.difference].map(
      (r) => r.cents,
    ),
  ).toEqual([300000, -50000, 10000, -20000, 0]);
  expect([result.loans, result.short, result.assets].map((r) => r.cents)).toEqual([
    400000, -100000, -60000,
  ]);
  expect(result.hasDifference).toBe(false);
  expect(result.warning).toBe(true);
  for (const row of Object.values(result))
    if (typeof row !== 'boolean')
      expect(row.sources.reduce((n, s) => n + s.cents, 0)).toBe(row.cents);
});
it('exposes even a one-cent unexplained difference', () => {
  const result = wealthBridge([{ id: 'cash', type: 'checking', start: 0, end: 1 }], [], []);
  expect(result.difference.cents).toBe(1);
  expect(result.corrections.cents).toBe(0);
});
it('keeps refinancing neutral and splits an overdraft at zero', () => {
  const result = wealthBridge(
    [
      { id: 'loan', type: 'loan', start: -500, end: 0 },
      { id: 'cash', type: 'checking', start: 100, end: -400 },
    ],
    [
      { accountId: 'loan', bookingId: 'in', transferId: 'move', kind: 'transfer', cents: 500 },
      { accountId: 'cash', bookingId: 'out', transferId: 'move', kind: 'transfer', cents: -500 },
    ],
    [],
  );
  expect(result.difference.sources).toEqual([]);
  expect([
    result.delta.cents,
    result.loans.cents,
    result.short.cents,
    result.assets.cents,
    result.saved.cents,
  ]).toEqual([0, 500, -400, -100, 0]);
});

it('flags the signed residual when a correction has no matching account', () => {
  const result = wealthBridge(
    [{ id: 'cash', type: 'checking', start: 100, end: 100 }],
    [{ accountId: 'other', bookingId: 'extra', kind: 'manual', cents: 1 }],
    [],
  );
  expect(result.hasDifference).toBe(true);
  expect(result.difference.cents).toBe(-1);
  expect(result.difference.sources).toMatchObject([{ bookingId: 'extra', cents: -1 }]);
});

it('retains the net loan draw, manual changes and only the unpaired transfer amount', () => {
  const rows = wealthBridge(
    [
      { id: 'old', type: 'loan', start: -800, end: 0 },
      { id: 'new', type: 'loan', start: 0, end: -900 },
      { id: 'cash', type: 'checking', start: 200, end: 155 },
    ],
    [
      { accountId: 'old', bookingId: 'close', kind: 'reconciliation', cents: 800 },
      { accountId: 'new', bookingId: 'draw', kind: 'booking', cents: -900 },
      { accountId: 'cash', bookingId: 'manual', kind: 'manual', cents: 5 },
      { accountId: 'cash', bookingId: 'out', kind: 'transfer', transferId: 'outside', cents: -50 },
    ],
    [],
  );
  expect(rows.refinancing.cents).toBe(-100);
  expect(rows.refinancing.sources.map((s) => s.bookingId)).toEqual(['close', 'draw']);
  expect(rows.manual.cents).toBe(5);
  expect(rows.corrections.count).toBe(0);
  expect(rows.transfers.cents).toBe(-50);
  expect(rows.difference.sources).toEqual([]);
  expect(rows.delta.cents).toBe(rows.refinancing.cents + rows.manual.cents + rows.transfers.cents);
});
