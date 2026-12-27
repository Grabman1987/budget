import { accountLimitNote, addDays, projectUpcomingRegister, registerOrder } from '@budget/domain';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestDatabase, type OpenedDatabase } from '../client';
import {
  accountHorizonEnd,
  accountLiquidityView,
  accountPreview,
  registerOccurrences,
} from './account-preview';
import { createBooking, listBookings } from './bookings';
import { accounts } from './entities';
import { createExpectedPayment, upcoming } from './expected';
import { forecastInputs, loadFacts } from './rule-inputs';
import { seedBasics, testCtx as ctx } from './test-helpers';

/** #1499 (F18): account table, account chart, payments list and Heute on one synthetic ledger. */
const TODAY = '2026-03-09'; // Monday; payday is Friday 13 March (the 15th is a Sunday)
const END = accountHorizonEnd(TODAY);
let opened: OpenedDatabase;
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
  accounts.create(
    opened.db,
    {
      id: 'broker',
      name: 'Verrechnung Muster',
      type: 'checking',
      role: 'investment',
      onBudget: false,
      openingDate: '2023-10-01',
      openingBalanceCents: -20_000,
      overdraftLimitCents: 50_000,
    },
    ctx,
  );
});
afterEach(() => opened.close());

const plan = (over: Record<string, unknown>, amountCents: number) =>
  createExpectedPayment(
    opened.db,
    { accountId: 'giro', startDate: '2026-03-02', ...over } as never,
    { validFrom: '2026-01-01', amountCents },
    ctx,
    TODAY,
  ).payment;

const BALANCES: Record<string, number> = { giro: 100_000, spar: 0, broker: -20_000 };

/** Closing balance per day of the table, carried over days without a row. */
function table(accountId: string) {
  const rows = registerOccurrences(opened.db, TODAY, END).filter((o) => o.accountId === accountId);
  const booked = listBookings(opened.db, { accountId, from: addDays(TODAY, 1), to: END });
  const projected = projectUpcomingRegister(
    booked,
    rows.map((o) => ({
      ...o,
      id: o.occurrenceId,
      date: o.dueDate,
      amountCents: o.accountAmountCents!,
      currency: o.accountCurrency,
    })),
    [{ id: accountId, balanceCents: BALANCES[accountId]!, currency: 'EUR' }],
    TODAY,
  );
  const closing: Record<string, number> = {};
  for (let day = TODAY, last = BALANCES[accountId]!; day <= END; day = addDays(day, 1)) {
    for (const row of projected)
      if ((row.date < TODAY ? TODAY : row.date) === day) last = row.balanceAfterCents!;
    closing[day] = last;
  }
  return { closing, projected };
}
const chart = (accountId: string) => accountPreview(opened.db, accountId, 'EUR', TODAY, 34);
const heute = () =>
  accountLiquidityView(
    opened.db,
    forecastInputs(loadFacts(opened.db, TODAY), TODAY, { byAccount: BALANCES }).accountLiquidity,
    TODAY,
  )!;
const byDay = (days: readonly { day: string; balanceCents: number }[]) =>
  Object.fromEntries(days.map((d) => [d.day, d.balanceCents]));

function household() {
  plan({ name: 'Wöchentlich', rhythm: 'weekly', dueDay: 11, startDate: '2026-03-11' }, 1_000);
  plan(
    { name: 'Zweiwöchentlich', rhythm: 'weekly', intervalWeeks: 2, startDate: '2026-03-12' },
    2_000,
  );
  plan({ name: 'Monatlich', rhythm: 'monthly', dueDay: 20, categoryId: 'miete' }, 30_000);
  plan({ name: 'Heute fällig', rhythm: 'monthly', dueDay: 9, categoryId: 'essen' }, 4_000);
  plan({ name: 'Überfällig', rhythm: 'monthly', dueDay: 6, categoryId: 'reise' }, 3_000);
  plan(
    { name: 'Rate', rhythm: 'monthly', dueDay: 15, dateShift: 'before', categoryId: 'miete' },
    95_000,
  );
  plan(
    {
      name: 'Gehalt',
      kind: 'inflow',
      rhythm: 'monthly',
      dueDay: 15,
      dateShift: 'before',
    },
    250_000,
  );
  plan(
    {
      name: 'Umbuchung',
      rhythm: 'monthly',
      dueDay: 18,
      accountId: 'spar',
      targetAccountId: 'giro',
    },
    7_000,
  );
  plan({ name: 'Zum Broker', rhythm: 'monthly', dueDay: 17, targetAccountId: 'broker' }, 5_000);
  createBooking(
    opened.db,
    {
      accountId: 'giro',
      date: '2026-03-16',
      amountCents: -1_500,
      splits: [{ amountCents: -1_500, categoryId: 'essen' }],
    },
    ctx,
  );
}

it('table, chart, payments list and Heute agree on every day of the period', () => {
  household();
  const { closing, projected } = table('giro');
  const points = chart('giro').points;
  const account = heute().withExpectedInflows.accounts.find((a) => a.accountId === 'giro')!;
  expect(points).toHaveLength(35);
  expect(Object.fromEntries(points.map((p) => [p.date, p.balanceCents]))).toEqual(
    Object.fromEntries(points.map((p) => [p.date, closing[p.date]])),
  );
  expect(byDay(account.days)).toEqual(closing);
  // Overdue and due today leave the money at once: 100,000 - 3,000 - 4,000.
  expect(closing[TODAY]).toBe(93_000);
  // The payments list has the same open dates of the account.
  const listed = upcoming(opened.db, '2026-03-02', END)
    .filter((o) => o.accountId === 'giro' && o.status === 'expected')
    .map((o) => o.occurrenceId)
    .sort();
  const own = projected
    .filter((row) => row.kind === 'schedule' && !row.id.endsWith('|target'))
    .map((row) => row.id);
  expect([...own].sort()).toEqual(listed);
  expect(projected.filter((row) => row.id.endsWith('|target'))).toHaveLength(1);
});

it('shows the instalment before the salary of the same day in table, chart and warning', () => {
  household();
  const payday = '2026-03-13';
  // 93,000 - 1,000 (11th) - 2,000 (12th) = 90,000; 90,000 - 95,000 = -5,000; + 250,000.
  const { projected } = table('giro');
  expect(projected.filter((r) => r.date === payday).map((r) => r.balanceAfterCents)).toEqual([
    -5_000, 245_000,
  ]);
  const preview = chart('giro');
  expect(preview.points.find((p) => p.date === payday)).toEqual({
    date: payday,
    balanceCents: 245_000,
    worstCents: -5_000,
  });
  const breach = { kind: 'breach', day: payday, cents: -5_000 };
  expect(preview).toMatchObject({ limitNote: breach });
  const account = () =>
    heute().withoutExpectedInflows.accounts.find((a) => a.accountId === 'giro')!;
  expect(accountLimitNote(account())).toMatchObject(breach);

  // An agreed line that covers the dip: no breach, but the dip is still told.
  accounts.update(opened.db, 'giro', { overdraftLimitCents: 5_000 }, ctx);
  const inside = { kind: 'overdraft', day: payday, cents: -5_000 };
  expect(chart('giro')).toMatchObject({ limitNote: { ...inside, limitCents: 5_000 } });
  expect(accountLimitNote(account())).toMatchObject(inside);
  accounts.update(opened.db, 'giro', { overdraftLimitCents: 4_999 }, ctx);
  expect(chart('giro')).toMatchObject({ limitNote: { ...breach, limitCents: 4_999 } });
});

it('covers a settlement account outside the budget and keeps it out of the household', () => {
  household();
  plan({ name: 'Sparplan', rhythm: 'monthly', dueDay: 12, accountId: 'broker' }, 31_000);
  const view = heute();
  const broker = view.offBudget!.withoutExpectedInflows.accounts;
  expect(broker.map((a) => a.accountId)).toEqual(['broker']);
  const { closing } = table('broker');
  expect(byDay(view.offBudget!.withExpectedInflows.accounts[0]!.days)).toEqual(closing);
  const preview = chart('broker');
  expect(preview.points.every((p) => p.balanceCents === closing[p.date])).toBe(true);
  // -20,000 - 31,000 = -51,000 against a line of 50,000; the transfer in comes on the 17th.
  expect(closing['2026-03-17']).toBe(-46_000);
  const breach = { kind: 'breach', day: '2026-03-12', cents: -51_000 };
  expect(accountLimitNote(broker[0]!)).toMatchObject(breach);
  expect(preview).toMatchObject({ limitNote: { ...breach, limitCents: 50_000 } });
  for (const paths of [view.withExpectedInflows, view.withoutExpectedInflows])
    expect(paths.accounts.some((a) => a.accountId === 'broker')).toBe(false);
  expect(view.withoutExpectedInflows.household.days[0]!.balanceCents).toBe(93_000);
});

it('keeps the order of a day stable', () => {
  const rows = [
    { id: 'b', date: '2026-03-10', amountCents: 100 },
    { id: 'c', date: '2026-03-10', amountCents: -100 },
    { id: 'a', date: '2026-03-10', amountCents: -100 },
    { id: 'z', date: '2026-03-01', amountCents: 5 },
  ];
  expect(rows.sort(registerOrder(TODAY)).map((r) => r.id)).toEqual(['z', 'a', 'c', 'b']);
});
