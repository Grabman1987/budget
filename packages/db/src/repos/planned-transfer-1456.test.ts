import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestDatabase, type OpenedDatabase } from '../client';
import { accountPreview } from './account-preview';
import { createBooking, createTransfer } from './bookings';
import { accounts, categories, createEntity } from './entities';
import { categoryTarget } from '../schema';
import { evaluate } from '@budget/domain';
import { scenarioBaseline } from './scenario-baseline';
import {
  addExpectedVersion,
  createExpectedPayment,
  deleteExpectedPayment,
  linkOccurrence,
  listExpectedPayments,
  restoreExpectedPayment,
  upcoming,
  updateExpectedPayment,
} from './expected';
import { liquidityReportView } from './liquidity-report';
import { netWorthAsOf } from './portfolio';
import { forecastInputs, loadFacts } from './rule-inputs';
import { seedBasics, testCtx } from './test-helpers';

// #1456: invented figures. Giro 1.000,00 €, Zweitkonto 0 €, Depotkonto outside the budget.
const TODAY = '2026-10-10';
let opened: OpenedDatabase;
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
  for (const [id, onBudget] of [
    ['second', true],
    ['depot', false],
  ] as const)
    accounts.create(
      opened.db,
      {
        id,
        name: id,
        type: 'checking',
        role: onBudget ? 'budget' : 'investment',
        onBudget,
        openingDate: '2026-01-01',
      },
      testCtx,
    );
});
afterEach(() => opened.close());

const transfer = (targetAccountId: string | null, day = '2026-10-14') =>
  createExpectedPayment(
    opened.db,
    {
      id: 'u',
      name: 'Umbuchung',
      kind: 'outflow',
      accountId: 'giro',
      targetAccountId,
      rhythm: 'monthly',
      startDate: day,
      endDate: day,
      dueDay: Number(day.slice(8)),
    },
    { validFrom: '2026-10-01', amountCents: 25_000 },
    testCtx,
    TODAY,
  );
const inputs = () =>
  forecastInputs(loadFacts(opened.db, TODAY), TODAY, netWorthAsOf(opened.db, TODAY));
const legs = () => inputs().items.map((i) => [i.day, i.accountId, i.cents]);
const end = (account: string) =>
  accountPreview(opened.db, account, 'EUR', TODAY, 35).points!.at(-1)!.balanceCents;

it('keeps the household neutral and moves the money between two budget accounts', () => {
  transfer('second');
  expect(legs()).toEqual([
    ['2026-10-14', 'giro', -25_000],
    ['2026-10-14', 'second', 25_000],
  ]);
  expect(inputs().openOutflows).toEqual([]);
  const view = liquidityReportView(opened.db, TODAY, { horizon: '35d', levers: [] });
  expect(view.report!.low!.cents).toBe(100_000);
  const low = (id: string) =>
    view.accountLiquidity!.withoutExpectedInflows.accounts.find((a) => a.accountId === id)!;
  expect(low('giro').low!.cents).toBe(75_000);
  expect(low('second').days.at(-1)!.balanceCents).toBe(25_000);
  expect([end('giro'), end('second')]).toEqual([75_000, 25_000]);
});

it('is neutral on the start day too', () => {
  transfer('second', TODAY);
  expect(inputs().startCents).toBe(100_000);
  expect(inputs().dayZeroItems.map((i) => [i.accountId, i.cents])).toEqual([
    ['giro', -25_000],
    ['second', 25_000],
  ]);
});

it('remains an outflow towards an account outside the budget or without a target', () => {
  const { payment } = transfer('depot');
  expect(legs()).toEqual([['2026-10-14', 'giro', -25_000]]);
  expect(inputs().openOutflows.map((o) => o.cents)).toEqual([25_000]);
  updateExpectedPayment(opened.db, payment.id, { targetAccountId: null }, testCtx, TODAY);
  expect(legs()).toEqual([['2026-10-14', 'giro', -25_000]]);
});

it('refuses a target that is no second own account of the same currency', () => {
  expect(() => transfer('giro')).toThrow(/verschieden/);
  expect(() => transfer('usd')).toThrow(/Währung/);
  const { payment } = transfer('second');
  for (const patch of [{ kind: 'inflow' as const }, { accountId: null }, { accountId: 'second' }])
    expect(() => updateExpectedPayment(opened.db, payment.id, patch, testCtx, TODAY)).toThrow();
});

const book = (accountId: string, date: string, amountCents: number) =>
  createBooking(opened.db, { accountId, date, amountCents, splits: [{ amountCents }] }, testCtx);
const household = () =>
  liquidityReportView(opened.db, TODAY, {
    horizon: '35d',
    levers: [],
  }).accountLiquidity!.withExpectedInflows.household.days.at(-1)!.balanceCents;

it('does not add a receipt that is already booked or already recorded ahead', () => {
  transfer('second', '2026-10-12');
  book('second', '2026-10-09', 25_000);
  // 1.250,00 € on both accounts, only the debit is open.
  expect(legs()).toEqual([['2026-10-12', 'giro', -25_000]]);
  expect(household()).toBe(100_000);
  expect([end('giro'), end('second')]).toEqual([75_000, 25_000]);
});

it('counts a receipt recorded ahead once, on its own day', () => {
  transfer('second');
  book('second', '2026-10-15', 25_000);
  expect(legs()).toEqual([
    ['2026-10-14', 'giro', -25_000],
    ['2026-10-15', 'second', 25_000],
  ]);
  expect(household()).toBe(100_000);
  expect([end('giro'), end('second')]).toEqual([75_000, 25_000]);
});

it('keeps the receipt for a debit that is recorded ahead', () => {
  transfer('second');
  book('giro', '2026-10-12', -25_000);
  expect(household()).toBe(100_000);
  expect([end('giro'), end('second')]).toEqual([75_000, 25_000]);
});

it('counts a recorded transfer pair once', () => {
  transfer('second');
  const pair = createTransfer(
    opened.db,
    { fromAccountId: 'giro', toAccountId: 'second', date: '2026-10-09', amountCents: 25_000 },
    testCtx,
  );
  linkOccurrence(
    opened.db,
    upcoming(opened.db, '2026-10-14', '2026-10-14')[0]!.occurrenceId,
    pair.fromBookingId,
    testCtx,
  );
  expect(household()).toBe(100_000);
  expect([end('giro'), end('second')]).toEqual([75_000, 25_000]);
});

it('leaves an overdue transfer usable in the scenario baseline', () => {
  transfer('second', '2026-10-08');
  const base = scenarioBaseline(opened.db, TODAY);
  expect(base.items.map((i) => [i.day, i.accountId, i.cents])).toEqual([
    [TODAY, 'giro', -25_000],
    [TODAY, 'second', 25_000],
  ]);
  const result = evaluate(base, { through: '2026-11-10' });
  expect(result).toBeTruthy();
});

it('is no income, no cost and no variable spending of the household', () => {
  categories.update(opened.db, 'essen', { kind: 'variable' }, testCtx);
  createEntity(
    opened.db,
    categoryTarget,
    { id: 't', categoryId: 'essen', kind: 'monthly', amountCents: 40_000, validFrom: '2026-10' },
    testCtx,
  );
  transfer('second');
  updateExpectedPayment(opened.db, 'u', { categoryId: 'essen', endDate: null }, testCtx, TODAY);
  expect(inputs().variableMonthlyCents).toBe(40_000);
  const { report } = liquidityReportView(opened.db, TODAY, { horizon: '35d', levers: [] });
  expect(report!.months.map((m) => [m.incomeCents, m.fixedCents])).toEqual(
    report!.months.map(() => [0, 0]),
  );
});

it('checks the target again on a new version and on restore', () => {
  transfer('second');
  expect(() =>
    addExpectedVersion(
      opened.db,
      'u',
      { validFrom: '2026-11-01', amountCents: 10_000, currency: 'USD' },
      testCtx,
      TODAY,
    ),
  ).toThrow(/Währung/);
  const token = listExpectedPayments(opened.db, TODAY).find((p) => p.id === 'u')!.lifecycle;
  deleteExpectedPayment(opened.db, 'u', testCtx, TODAY, token.reviewToken!);
  accounts.update(opened.db, 'second', { closedAt: '2026-10-10T08:00:00.000Z' }, testCtx);
  expect(() => restoreExpectedPayment(opened.db, 'u', testCtx, TODAY)).toThrow(/geschlossen/);
});
