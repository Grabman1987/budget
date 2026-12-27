import { expect, it } from 'vitest';
import { projectUpcomingRegister } from './register-upcoming';

const today = '2026-03-02';
const occ = (id: string, paymentId: string, date: string, amountCents: number) => ({
  id,
  paymentId,
  accountId: 'a',
  date,
  amountCents,
  currency: 'EUR',
  bookingId: null,
  status: 'expected',
});
const accounts = [{ id: 'a', balanceCents: 10_000, currency: 'EUR' }];

it('F18: lists every occurrence of a weekly payment, not only the next one', () => {
  const rows = projectUpcomingRegister(
    [],
    [
      occ('w1', 'weekly', '2026-03-04', -1_000),
      occ('w2', 'weekly', '2026-03-11', -1_000),
      occ('w3', 'weekly', '2026-03-18', -1_000),
    ],
    accounts,
    today,
  );
  expect(rows.map((r) => [r.date, r.balanceAfterCents])).toEqual([
    ['2026-03-04', 9_000],
    ['2026-03-11', 8_000],
    ['2026-03-18', 7_000],
  ]);
});

it('F18: puts debits before credits on one day, whatever their ids are', () => {
  const lowest = (debitId: string, creditId: string) =>
    Math.min(
      ...projectUpcomingRegister(
        [],
        [
          occ(debitId, 'instalment', '2026-03-15', -30_000),
          occ(creditId, 'salary', '2026-03-15', 90_000),
        ],
        accounts,
        today,
      ).map((r) => r.balanceAfterCents!),
    );
  expect([lowest('1', '2'), lowest('2', '1')]).toEqual([-20_000, -20_000]);
});
