/* eslint-disable @typescript-eslint/no-explicit-any -- JSON answers are inspected, not typed */
import {
  categories,
  createBooking,
  createEntity,
  createExpectedPayment,
  createTestDatabase,
  INCOME_TYPES,
  linkOccurrence,
  schema,
  upcoming,
  type OpenedDatabase,
} from '@budget/db';
import { incomeExpenseNet } from '@budget/domain';
import type { Hono } from 'hono';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { seedBasics } from '../../../../packages/db/src/repos/test-helpers';
import { createLedgerApi } from './index';

// Synthetic ledger with invented figures.
const ctx = { actor: 'test' };
const TODAY = '2034-03-20';
let opened: OpenedDatabase;
let app: Hono;
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
  categories.create(
    opened.db,
    { id: 'versicherung', name: 'Versicherung', groupId: 'g', class: 'need', kind: 'periodic' },
    ctx,
  );
  categories.create(
    opened.db,
    { id: 'kredit', name: 'Kredit', groupId: 'g', class: 'need', kind: 'debt' },
    ctx,
  );
  app = createLedgerApi({ db: opened.db, today: () => TODAY, stepUp: async (_c, next) => next() });
});
afterEach(() => opened.close());

type Split = Parameters<typeof createBooking>[1]['splits'][number];
const book = (date: string, splits: Split[]) =>
  createBooking(
    opened.db,
    {
      accountId: 'giro',
      date,
      amountCents: splits.reduce((a, s) => a + s.amountCents, 0),
      splits,
    },
    ctx,
  );
const income = (date: string, cents: number, type: keyof typeof INCOME_TYPES = 'salary') =>
  book(date, [{ amountCents: cents, incomeTypeId: INCOME_TYPES[type].id }]);
const spend = (date: string, cents: number, categoryId: string) =>
  book(date, [{ amountCents: -cents, categoryId }]);
async function get(path = '', query = '') {
  const res = await app.request(`/reports/normal-month${path}${query ? `?${query}` : ''}`);
  return { status: res.status, body: (await res.json()) as any };
}
const sum = (items: { cents: number }[]) => items.reduce((a, i) => a + i.cents, 0);
// The twelve completed months before TODAY: 2033-03 … 2034-02.
const YEAR = Array.from({ length: 12 }, (_, i) => {
  const index = 2 + i;
  return `${2033 + Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
});
function reference() {
  for (const m of YEAR) {
    income(`${m}-15`, 300_000);
    spend(`${m}-03`, 200_000, 'miete');
    spend(`${m}-20`, 90_000, 'essen');
  }
  income('2033-06-15', 300_000, 'special');
  income('2033-11-15', 300_000, 'special');
  spend('2033-04-01', 240_000, 'versicherung');
  spend('2033-09-01', 120_000, 'versicherung');
}

it('returns the reference case from booked splits, and every line adds up to its bookings', async () => {
  reference();
  income('2034-03-15', 300_000); // the month in progress counts nowhere
  const { status, body } = await get();
  expect(status).toBe(200);
  expect(body.currentMonth).toBe('2034-03');
  expect(body.months.map((m: any) => m.month)).toEqual(YEAR);
  expect(body.average).toMatchObject({
    salaryCents: 300_000,
    runningCents: 290_000,
    periodicTwelfthCents: 30_000,
    withoutPeriodicCents: 10_000,
    withPeriodicCents: -20_000,
  });
  expect(body.balance).toEqual({
    gapCents: 240_000,
    specialCents: 600_000,
    filledCents: 240_000,
    remainingCents: 360_000,
    remainingBp: 6000,
  });
  for (const [scope, cents] of [
    ['salary', body.totals.salaryCents],
    ['special', body.totals.specialCents],
    ['running', body.totals.runningCents],
    ['periodic', body.totals.periodicCents],
    ['debt', 0],
  ] as const)
    expect(sum((await get('/bookings', `scope=${scope}`)).body.items)).toBe(cents);
  const april = (await get('/bookings', 'scope=periodic&month=2033-04')).body.items;
  expect(april).toMatchObject([{ date: '2033-04-01', name: 'Versicherung', cents: 240_000 }]);
});

it('all lines together are the cashflow of the same months in the existing report', async () => {
  reference();
  income('2033-05-10', 50_000, 'gift');
  income('2033-05-11', 7_700, 'capital'); // no household income: in neither report
  spend('2033-07-02', 40_000, 'kredit');
  book('2033-08-05', [{ amountCents: 12_345, categoryId: 'essen' }]); // refund
  spend('2033-10-10', 5_000, 'reise');
  const { body } = await get();
  const table = (await (await app.request('/report-tables/income-expense')).json()) as any;
  const cashflow = table.months
    .filter((m: any) => YEAR.includes(m.month))
    .reduce((a: number, m: any) => a + incomeExpenseNet(m, table), 0);
  expect(body.totals.cashflowCents).toBe(cashflow);
  expect(body.totals).toMatchObject({ otherCents: 50_000, debtCents: 40_000 });
  expect(body.other).toEqual([{ key: INCOME_TYPES.gift.id, cents: 50_000 }]);
  expect(body.names).toContainEqual({ key: INCOME_TYPES.gift.id, name: 'Geschenke' });
  expect(sum((await get('/bookings', `scope=income:${INCOME_TYPES.gift.id}`)).body.items)).toBe(
    50_000,
  );
  expect(sum((await get('/bookings', 'scope=debt')).body.items)).toBe(40_000);
});

it('a booking linked to a yearly planned payment is periodic, once', async () => {
  reference();
  const paid = spend('2034-02-05', 60_000, 'reise');
  createExpectedPayment(
    opened.db,
    {
      id: 'jahr',
      name: 'Jahresbeitrag',
      kind: 'outflow',
      accountId: 'giro',
      categoryId: 'reise',
      rhythm: 'yearly',
      startDate: '2034-02-05',
      dueDay: 5,
    },
    { validFrom: '2034-02-01', amountCents: 60_000 },
    ctx,
    TODAY,
  );
  linkOccurrence(
    opened.db,
    upcoming(opened.db, '2034-02-05', '2034-02-05')[0]!.occurrenceId,
    paid,
    ctx,
  );
  spend('2034-02-06', 1_000, 'reise'); // the same category, not linked: running
  const { body } = await get();
  const february = body.months.find((m: any) => m.month === '2034-02');
  expect(february).toMatchObject({ periodicCents: 60_000, runningCents: 291_000 });
  expect(body.totals.periodicCents).toBe(360_000 + 60_000);
  expect(body.totals.runningCents).toBe(12 * 290_000 + 1_000);
});

it('only the planned part of a split booking is periodic; an instalment stays an instalment', async () => {
  reference();
  const mixed = book('2034-02-10', [
    { amountCents: -10_000, categoryId: 'reise' },
    { amountCents: -50_000, categoryId: 'essen' },
  ]);
  const instalment = spend('2034-02-12', 70_000, 'kredit');
  for (const [id, categoryId, bookingId, day] of [
    ['halbjahr', 'reise', mixed, 10],
    ['quartal', 'kredit', instalment, 12],
  ] as const) {
    createExpectedPayment(
      opened.db,
      {
        id,
        name: id,
        kind: 'outflow',
        accountId: 'giro',
        categoryId,
        rhythm: 'yearly',
        startDate: `2034-02-${day}`,
        dueDay: day,
      },
      { validFrom: '2034-02-01', amountCents: 10_000 },
      ctx,
      TODAY,
    );
    const due = upcoming(opened.db, `2034-02-${day}`, `2034-02-${day}`).find(
      (o) => o.paymentId === id,
    )!;
    linkOccurrence(opened.db, due.occurrenceId, bookingId, ctx);
  }
  const february = (await get()).body.months.find((m: any) => m.month === '2034-02');
  expect(february).toMatchObject({
    periodicCents: 10_000,
    runningCents: 290_000 + 50_000,
    debtCents: 70_000,
  });
  // Every month scope lists exactly the bookings of its figure.
  for (const [scope, cents] of [
    ['periodic', 10_000],
    ['running', 340_000],
    ['debt', 70_000],
    ['salary', 300_000],
  ] as const)
    expect(sum((await get('/bookings', `scope=${scope}&month=2034-02`)).body.items)).toBe(cents);
});

it('a special payment on the payslip without a booked part makes the month inseparable', async () => {
  reference();
  // October gets a second salary booking that carries the special payment.
  const combined = income('2033-10-15', 250_000);
  createEntity(
    opened.db,
    schema.payslip,
    {
      month: '2033-10',
      kind: 'special',
      specialType: 'salary14',
      grossCents: 300_000,
      netCents: 250_000,
      bookingId: combined,
    },
    ctx,
  );
  const { body } = await get();
  const october = body.months.find((m: any) => m.month === '2033-10');
  expect(october).toMatchObject({ inseparable: true, salaryCents: 0, inseparableCents: 550_000 });
  expect(body.separableMonths).toBe(11);
  expect(body.average.salaryCents).toBe(300_000);
  expect(body.balance).toBeNull();
  expect(body.balanceMissing).toBe('inseparable');
  expect(sum((await get('/bookings', 'scope=inseparable')).body.items)).toBe(550_000);
  expect(sum((await get('/bookings', 'scope=salary')).body.items)).toBe(11 * 300_000);
  // June and November carry a booked special part: they stay separable.
  expect(body.months.filter((m: any) => m.inseparable)).toHaveLength(1);
});

it('compares categories with their own twelve months before, and lists those bookings', async () => {
  reference();
  for (let i = 0; i < 12; i++) {
    const index = 2 + i;
    const m = `${2032 + Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
    spend(`${m}-03`, 180_000, 'miete');
    spend(`${m}-20`, 95_000, 'essen');
  }
  const { body } = await get();
  expect(body.priorMonths).toBe(12);
  expect(body.drivers).toEqual([
    { key: 'versicherung', cents: 360_000, priorCents: 0, changeCents: 360_000 },
    { key: 'miete', cents: 2_400_000, priorCents: 2_160_000, changeCents: 240_000 },
  ]);
  expect(sum((await get('/bookings', 'scope=category:miete')).body.items)).toBe(2_400_000);
  expect(sum((await get('/bookings', 'scope=category:miete&prior=1')).body.items)).toBe(2_160_000);
});

it('an empty ledger and too few months are gaps, not zeros; bad input is refused', async () => {
  const empty = (await get()).body;
  expect(empty.average.salaryCents).toBeNull();
  expect(empty.missingMonths).toBe(12);
  expect(empty.balanceMissing).toBe('missing');
  income('2034-01-15', 300_000);
  spend('2034-01-20', 100_000, 'essen');
  const { body } = await get();
  expect(body.complete).toBe(true); // the accounts open in 2023: twelve months exist
  expect(body.totals.salaryCents).toBe(300_000);
  expect(body).toMatchObject({ separableMonths: 1, missingMonths: 11, balance: null });
  expect(body.average.salaryCents).toBe(300_000);
  expect((await get('/bookings', 'scope=nope')).status).toBe(400);
  expect((await get('/bookings', 'scope=salary&month=2034-13')).status).toBe(400);
  expect((await get('', 'x=1')).status).toBe(400);
  // The twelve months before belong to the category comparison only, and only as a whole.
  expect((await get('/bookings', 'scope=salary&prior=1')).status).toBe(400);
  expect((await get('/bookings', 'scope=category:essen&prior=1&month=2034-01')).status).toBe(400);
  expect((await get('/bookings', 'scope=running&month=2031-01')).status).toBe(422);
});

it('averages six linked payments every two months as half a payment per month', async () => {
  reference();
  createExpectedPayment(
    opened.db,
    {
      name: 'Beitrag',
      accountId: 'giro',
      categoryId: 'reise',
      intervalMonths: 2,
      startDate: '2033-03-05',
      dueDay: 5,
    },
    { validFrom: '2033-03-01', amountCents: 10000 },
    ctx,
    '2033-03-01',
  );
  const dates = upcoming(opened.db, '2033-03-01', '2034-02-28');
  expect(dates).toHaveLength(6);
  for (const o of dates)
    linkOccurrence(opened.db, o.occurrenceId, spend(o.dueDate, 10000, 'reise'), ctx);
  expect((await get()).body.average).toMatchObject({
    periodicTwelfthCents: 35000,
    runningCents: 290000,
  });
});
