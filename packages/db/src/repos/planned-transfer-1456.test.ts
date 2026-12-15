import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestDatabase, type OpenedDatabase } from '../client';
import { accountPreview } from './account-preview';
import { accounts } from './entities';
import { createExpectedPayment, updateExpectedPayment } from './expected';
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
