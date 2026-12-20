/* eslint-disable @typescript-eslint/no-explicit-any -- Inspect real JSON boundary results. */
import { createBooking, createTestDatabase, schema, type OpenedDatabase } from '@budget/db';
import type { Hono } from 'hono';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { seedBasics } from '../../../../packages/db/src/repos/test-helpers';
import { createLedgerApi } from './index';

// Invented names and amounts. The seeded contact k1 is called "Freund".
const TODAY = '2027-01-20';
let opened: OpenedDatabase;
let app: Hono;
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
  app = createLedgerApi({ db: opened.db, today: () => TODAY, stepUp: async (_c, next) => next() });
});
afterEach(() => opened.close());
async function call(method: string, path: string, body?: unknown) {
  const response = await app.request(path, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json().catch(() => null)) as any };
}
const outlay = (amountCents: number, date: string) =>
  createBooking(
    opened.db,
    {
      accountId: 'giro',
      date,
      amountCents: -amountCents,
      splits: [{ categoryId: 'auslagen', contactId: 'k1', amountCents: -amountCents }],
    },
    { actor: 'test' },
  );
const statement = async () => (await call('GET', '/contacts/k1')).body;
const open = async () =>
  (await statement()).outlays
    .filter((o: any) => o.remainingCents > 0)
    .map((o: any) => [o.date, o.remainingCents]);

it('a short payment settles the newest outlay first and leaves the oldest open', async () => {
  outlay(1000, '2027-01-03');
  outlay(2000, '2027-01-08');
  outlay(4000, '2027-01-12');
  const paid = await call('POST', '/contacts/k1/settlements', {
    accountId: 'giro',
    date: '2027-01-15',
    amountCents: 5500,
  });
  expect(paid.status).toBe(201);
  expect(await open()).toEqual([
    ['2027-01-03', 1000],
    ['2027-01-08', 500],
  ]);
  expect((await statement()).balanceCents).toBe(1500);
});

it('a receipt before the switch day keeps the oldest-first order', async () => {
  outlay(1000, '2026-11-03');
  outlay(2000, '2026-11-08');
  await call('POST', '/contacts/k1/settlements', {
    accountId: 'giro',
    date: '2026-11-20',
    amountCents: 1500,
  });
  expect(await open()).toEqual([['2026-11-08', 1500]]);
});

it('offers a plain incoming payment of the contact and books it as repayment on request', async () => {
  outlay(3000, '2027-01-05');
  opened.db.insert(schema.payee).values({ id: 'pf', name: 'Freund Beispiel' }).run();
  const plain = createBooking(
    opened.db,
    {
      accountId: 'giro',
      date: '2027-01-18',
      amountCents: 2500,
      payeeId: 'pf',
      splits: [{ categoryId: null, amountCents: 2500 }],
    },
    { actor: 'test' },
  );
  // Somebody else's payment and a categorised one are never offered.
  createBooking(
    opened.db,
    {
      accountId: 'giro',
      date: '2027-01-18',
      amountCents: 900,
      payeeId: 'p1',
      splits: [{ categoryId: null, amountCents: 900 }],
    },
    { actor: 'test' },
  );
  const offered = (await call('GET', '/contacts/k1/unassigned-receipts')).body.items;
  expect(offered).toEqual([
    { bookingId: plain, date: '2027-01-18', amountCents: 2500, label: 'Freund Beispiel' },
  ]);
  expect((await statement()).balanceCents).toBe(3000);
  const assigned = await call('POST', `/contacts/k1/unassigned-receipts/${plain}/assign`);
  expect(assigned.status).toBe(201);
  expect((await statement()).balanceCents).toBe(500);
  expect((await call('GET', '/contacts/k1/unassigned-receipts')).body.items).toEqual([]);
  // Twice is refused; undo restores the plain booking.
  expect((await call('POST', `/contacts/k1/unassigned-receipts/${plain}/assign`)).status).toBe(422);
  expect((await call('POST', '/undo', { groupId: assigned.body.groupId })).status).toBe(200);
  expect((await statement()).balanceCents).toBe(3000);
});

it('gifts the rest of several outlays in one change that one undo takes back', async () => {
  outlay(1000, '2027-01-03');
  outlay(2000, '2027-01-08');
  const before = await statement();
  const result = await call('POST', '/contacts/k1/outlays/gifts', {
    items: before.outlays.map((o: any) => ({
      outlaySplitId: o.splitId,
      amountCents: o.remainingCents,
    })),
    categoryId: 'reise',
  });
  expect(result.status).toBe(201);
  expect((await statement()).balanceCents).toBe(0);
  expect(await open()).toEqual([]);
  expect((await call('POST', '/undo', { groupId: result.body.groupId })).status).toBe(200);
  expect((await statement()).balanceCents).toBe(3000);
  // More than the open rest is refused and nothing is written.
  const tooMuch = await call('POST', '/contacts/k1/outlays/gifts', {
    items: [{ outlaySplitId: before.outlays[0].splitId, amountCents: 999_999 }],
    categoryId: 'reise',
  });
  expect(tooMuch.status).toBe(422);
  expect((await statement()).balanceCents).toBe(3000);
});
