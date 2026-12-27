import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestDatabase, type OpenedDatabase } from '../client';
import { accountPreview } from './account-preview';
import { createBooking, createTransfer } from './bookings';
import { accounts } from './entities';
import {
  createExpectedPayment,
  listExpectedPayments,
  matchOccurrences,
  upcoming,
  updateExpectedPayment,
} from './expected';
import { seedBasics, testCtx as ctx } from './test-helpers';

/** #1499: the next date of a planned card settlement pays what the card owes on that day. */
const TODAY = '2026-03-09';
let opened: OpenedDatabase;
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
  accounts.create(
    opened.db,
    {
      id: 'karte',
      name: 'Karte Muster',
      type: 'credit_card',
      role: 'budget',
      onBudget: true,
      openingDate: '2026-03-01',
      openingBalanceCents: -10_000,
    },
    ctx,
  );
});
afterEach(() => opened.close());

const settle = (over: Record<string, unknown> = {}) =>
  createExpectedPayment(
    opened.db,
    {
      name: 'Abrechnung',
      accountId: 'giro',
      targetAccountId: 'karte',
      amountSource: 'card_balance',
      rhythm: 'monthly',
      dueDay: 20,
      startDate: '2026-03-01',
      ...over,
    } as never,
    { validFrom: '2026-01-01', amountCents: 5_000 },
    ctx,
    TODAY,
  ).payment;
const spend = (date: string, amountCents: number) =>
  createBooking(
    opened.db,
    {
      accountId: 'karte',
      date,
      amountCents,
      splits: [{ amountCents, categoryId: 'essen' }],
    },
    ctx,
  );
const dates = () =>
  upcoming(opened.db, TODAY, '2026-04-30')
    .filter((o) => o.accountId === 'giro')
    .map((o) => [o.dueDate, o.amountCents, o.status]);
const rerun = (today = TODAY) =>
  matchOccurrences(opened.db, today, ctx, { autoOnly: true, accountIds: ['giro', 'karte'] });

it('takes the balance on the due day, follows the card and settles once', () => {
  settle();
  expect(dates()).toEqual([
    ['2026-03-20', -10_000, 'expected'],
    ['2026-04-20', -5_000, 'expected'], // later dates keep the fixed estimate
  ]);
  spend('2026-03-05', -2_000);
  spend('2026-03-18', -300); // entered ahead, before the due day
  spend('2026-03-21', -900); // after it: next settlement
  // Planned spending on the card is no debt yet.
  createExpectedPayment(
    opened.db,
    { name: 'Abo', accountId: 'karte', rhythm: 'monthly', dueDay: 15, startDate: '2026-03-01' },
    { validFrom: '2026-01-01', amountCents: 1_111 },
    ctx,
    TODAY,
  );
  rerun();
  expect(dates()[0]).toEqual(['2026-03-20', -12_300, 'expected']);
  const chart = () =>
    accountPreview(opened.db, 'giro', 'EUR', TODAY, 14).points.at(-1)!.balanceCents;
  const before = chart();

  createTransfer(
    opened.db,
    { fromAccountId: 'giro', toAccountId: 'karte', amountCents: 12_300, date: '2026-03-20' },
    ctx,
  );
  rerun();
  // Booked ahead, linked from its date window on; meanwhile it counts once.
  expect(dates()[0]).toEqual(['2026-03-20', -12_300, 'expected']);
  expect(chart()).toBe(before);
  rerun('2026-03-18');
  expect(dates()[0]).toEqual(['2026-03-20', -12_300, 'received']);
  expect(chart()).toBe(before); // no second debit
  expect(listExpectedPayments(opened.db, TODAY)[0]!.statementMissing).toBe(false);
});

it('is never negative and only for a credit card', () => {
  spend('2026-03-02', 15_000);
  const payment = settle();
  expect(dates()[0]).toEqual(['2026-03-20', 0, 'expected']);
  expect(() =>
    updateExpectedPayment(opened.db, payment.id, { targetAccountId: 'spar' }, ctx, TODAY),
  ).toThrow('Kreditkarte');
  updateExpectedPayment(opened.db, payment.id, { amountSource: 'fixed' }, ctx, TODAY);
  expect(dates()[0]).toEqual(['2026-03-20', -5_000, 'expected']);
  expect(() => settle({ name: 'Ohne Ziel', targetAccountId: null })).toThrow('Kreditkarte');
});
