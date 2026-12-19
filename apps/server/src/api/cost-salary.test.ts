/* eslint-disable @typescript-eslint/no-explicit-any -- JSON answers are inspected, not typed */
import {
  categories,
  createBooking,
  createEntity,
  createTestDatabase,
  deleteBooking,
  INCOME_TYPES,
  overviewData,
  reallocateContactRepayment,
  schema,
  settleContact,
  type OpenedDatabase,
} from '@budget/db';
import type { Hono } from 'hono';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { seedBasics } from '../../../../packages/db/src/repos/test-helpers';
import { createLedgerApi } from './index';

// Synthetic ledger with invented figures: one tenant, one contact, one employer.
const ctx = { actor: 'test' };
const TODAY = '2034-03-20';
let opened: OpenedDatabase;
let app: Hono;
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
  categories.update(opened.db, 'miete', { kind: 'fixed' }, ctx);
  createEntity(opened.db, schema.payee, { id: 'freund', name: 'Freund', contactId: 'k1' }, ctx);
  app = createLedgerApi({ db: opened.db, today: () => TODAY, stepUp: async (_c, next) => next() });
});
afterEach(() => opened.close());

type Split = Parameters<typeof createBooking>[1]['splits'][number];
const book = (date: string, splits: Split[], payeeId?: string) =>
  createBooking(
    opened.db,
    {
      accountId: 'giro',
      date,
      amountCents: splits.reduce((a, s) => a + s.amountCents, 0),
      ...(payeeId ? { payeeId } : {}),
      splits,
    },
    ctx,
  );
const salary = (date: string, cents: number, extra: Split[] = []) =>
  book(date, [{ amountCents: cents, incomeTypeId: INCOME_TYPES.salary.id }, ...extra]);
const rent = (date: string, cents: number) =>
  book(date, [{ amountCents: -cents, categoryId: 'miete' }], 'p1');
const share = (date: string, cents: number) =>
  book(date, [{ amountCents: cents, categoryId: 'miete' }], 'freund');
async function get(query: string, path = '') {
  const res = await app.request(`/reports/cost-salary${path}?${query}`);
  return { status: res.status, body: (await res.json()) as any };
}
const monthsOf2033 = Array.from({ length: 12 }, (_, i) => `2033-${String(i + 1).padStart(2, '0')}`);

it('returns the reference case from booked splits, and the bookings add up to it', async () => {
  for (const m of monthsOf2033) {
    // A reimbursement in the same salary booking never changes the salary.
    salary(`${m}-15`, 300_000, [{ amountCents: 4_500, incomeTypeId: INCOME_TYPES.refund.id }]);
    rent(`${m}-03`, 120_000);
    share(`${m}-02`, 40_000);
  }
  for (const m of ['2033-06', '2033-11'])
    book(`${m}-15`, [{ amountCents: 300_000, incomeTypeId: INCOME_TYPES.special.id }]);
  const { status, body } = await get('categories=miete&period=2033-01..2033-12');
  expect(status).toBe(200);
  expect(body.years).toHaveLength(1);
  expect(body.years[0]).toMatchObject({
    averageSalaryCents: 350_000,
    averageCostCents: 120_000,
    averageOwnCents: 80_000,
    totalBp: 3430,
    ownBp: 2290,
  });
  expect(body.normal).toMatchObject({ months: 10, totalBp: 4000, ownBp: 2670 });
  expect(body.hints).toEqual([]);
  expect(body.categories.find((c: any) => c.id === 'miete')).toMatchObject({ fixed: true });

  const list = await get('categories=miete&period=2033-01..2033-12&scope=2033', '/bookings');
  const sum = (role: string) =>
    list.body.items
      .filter((i: any) => i.role === role)
      .reduce((a: number, i: any) => a + i.cents, 0);
  expect([sum('salary'), sum('cost'), sum('contribution')]).toEqual([
    4_200_000, 1_440_000, 480_000,
  ]);
});

it('keeps contributions out of the costs and the income, provider credits reduce both', async () => {
  salary('2033-01-15', 300_000);
  rent('2033-01-03', 120_000);
  share('2033-01-02', 40_000);
  book('2033-01-20', [{ amountCents: 30_000, categoryId: 'miete' }], 'p1');
  const { body } = await get('categories=miete&period=2033-01..2033-01');
  expect(body.total).toMatchObject({
    salaryCents: 300_000,
    costCents: 90_000,
    contributionCents: 40_000,
    ownCents: 50_000,
  });
});

it('hints at a contact that is also paid from the selected categories', async () => {
  salary('2033-01-15', 300_000);
  book('2033-01-03', [{ amountCents: -120_000, categoryId: 'miete' }], 'freund');
  share('2033-01-20', 30_000);
  const { body } = await get('categories=miete&period=2033-01..2033-12');
  expect(body.hints).toEqual([{ hint: 'provider', count: 1, cents: 30_000 }]);
  expect(body.years[0]).toMatchObject({ costCents: 120_000, ownCents: 90_000 });
  const rows = await get('categories=miete&period=2033-01..2033-12&scope=provider', '/bookings');
  expect(rows.body.items).toHaveLength(1);
});

it('refuses malformed input', async () => {
  const many = Array.from({ length: 51 }, (_, i) => `c${i}`).join(',');
  for (const query of [
    `categories=${many}`,
    `categories=${'x'.repeat(65)}`,
    'period=gestern',
    'unbekannt=1',
  ])
    expect((await get(query)).status, query.slice(0, 30)).toBe(400);
});

it('leaves deleted bookings out, and the own share is the net category spending', async () => {
  salary('2033-01-15', 300_000);
  rent('2033-01-03', 120_000);
  share('2033-01-20', 30_000);
  deleteBooking(opened.db, rent('2033-01-04', 50_000), ctx);
  const { body } = await get('categories=miete&period=2033-01..2033-01');
  expect(body.years[0]).toMatchObject({ costCents: 120_000, ownCents: 90_000 });
  const net = overviewData(opened.db)
    .splits.filter((s) => s.kind !== 'income' && s.categoryId === 'miete')
    .reduce((a, s) => a + s.amountCents, 0);
  expect(body.years[0].ownCents).toBe(net);
});

it('recognises a repaid contact share and its later correction', async () => {
  salary('2033-01-15', 300_000);
  rent('2033-01-03', 80_000);
  const outlay = (date: string, categoryId: string) =>
    createBooking(
      opened.db,
      {
        accountId: 'giro',
        date,
        amountCents: -40_000,
        splits: [{ categoryId, contactId: 'k1', amountCents: -40_000 }],
      },
      ctx,
      { contactModel: true },
    );
  // A repayment settles the newest open outlay first (#1463), here the rent share.
  const other = outlay('2033-01-03', 'essen');
  outlay('2033-01-04', 'miete');
  const receipt = settleContact(
    opened.db,
    'k1',
    { accountId: 'giro', date: '2033-01-10', amountCents: 40_000 },
    ctx,
  );
  const q = 'categories=miete&period=2033-01..2033-01';
  expect((await get(q)).body.total).toMatchObject({
    costCents: 120_000,
    contributionCents: 40_000,
    ownCents: 80_000,
  });
  // The owner moves the repayment to the other purchase: the contribution is taken back.
  const split = (id: string) =>
    opened.sqlite
      .prepare('SELECT id FROM booking_split WHERE booking_id = ? AND contact_id IS NOT NULL')
      .get(id) as { id: string };
  reallocateContactRepayment(
    opened.db,
    'k1',
    split(receipt.bookingId).id,
    { allocations: [{ outlaySplitId: split(other).id, amountCents: 40_000 }] },
    ctx,
    '2033-01-25',
  );
  expect((await get(q)).body.total).toMatchObject({
    costCents: 120_000,
    contributionCents: 0,
    ownCents: 120_000,
  });
});

it('names gaps and hints instead of guessing', async () => {
  salary('2033-01-15', 300_000);
  rent('2033-01-03', 120_000);
  rent('2033-02-03', 120_000);
  book('2033-02-10', [{ amountCents: 1_100 }]);
  book(
    '2033-01-11',
    [{ amountCents: 2_200, incomeTypeId: INCOME_TYPES.contribution.id }],
    'freund',
  );
  book('2033-01-12', [{ amountCents: 3_300, categoryId: 'miete' }]);
  const q = 'categories=miete&period=2033-01..2033-02';
  const { body } = await get(q);
  expect(body.gaps).toEqual(['2033-02']);
  expect(body.total).toMatchObject({ costCents: 116_700, salaryCents: 300_000 });
  expect(body.hints).toEqual([
    { hint: 'untyped', count: 1, cents: 1_100 },
    { hint: 'unassigned', count: 1, cents: 2_200 },
    { hint: 'unclear', count: 1, cents: 3_300 },
  ]);
  const hint = await get(`${q}&scope=unassigned`, '/bookings');
  expect(hint.body.items).toMatchObject([{ date: '2033-01-11', cents: 2_200, role: 'unassigned' }]);
  // The gap itself can be opened, the year lists counted months only.
  expect((await get(`${q}&scope=2033-02`, '/bookings')).body.items).toHaveLength(1);
  expect(
    (await get(`${q}&scope=2033`, '/bookings')).body.items.every((i: any) =>
      i.date.startsWith('2033-01'),
    ),
  ).toBe(true);
});

it('reports a deleted category, trims to the records and answers an empty selection', async () => {
  salary('2033-01-15', 300_000);
  const { body } = await get('categories=miete,weg&period=2020-01..2023-12');
  expect(body).toMatchObject({ selected: ['miete'], unknownCategories: 1, firstMonth: '2023-10' });
  expect(body.months.map((m: any) => m.month)).toEqual(['2023-10', '2023-11', '2023-12']);
  const empty = await get('period=Alles');
  expect(empty.status).toBe(200);
  expect(empty.body).toMatchObject({ selected: [], unknownCategories: 0 });
  expect(empty.body.months.at(-1).month).toBe('2034-03');
});

it.each(['scope=', 'scope=2033-13', 'scope=2033&extra=1', 'scope=2033&period=2034-01..2034-04'])(
  'refuses %s',
  async (query) => {
    expect((await get(query, '/bookings')).status).toBe(400);
  },
);
