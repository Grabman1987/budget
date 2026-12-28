/* eslint-disable @typescript-eslint/no-explicit-any -- JSON test responses are asserted below. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  createBooking,
  createEntity,
  createTestDatabase,
  createTransfer,
  recordBookingReview,
  schema,
  updateBooking,
  type OpenedDatabase,
} from '@budget/db';
import { seedBasics, testCtx } from '../../../../packages/db/src/repos/test-helpers';
import { createLedgerApi } from './index';

const DAY = '2026-10-02';
let opened: OpenedDatabase;
let api: ReturnType<typeof createLedgerApi>;
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
  api = createLedgerApi({ db: opened.db, today: () => DAY, stepUp: async (_c, next) => next() });
});
afterEach(() => opened.close());

const call = async (method: string, path: string, body?: unknown) => {
  const response = await api.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as any };
};
const overview = async () => {
  const { body } = await call('GET', '/accounts/reconciliation');
  expect(body.date).toBe(DAY);
  return Object.fromEntries(body.accounts.map((row: any) => [row.accountId, row]));
};
const checkAll = (accounts: unknown[], date = DAY) =>
  call('POST', '/accounts/reconciliation', { date, accounts });
const pending = (accountId: string, amountCents: number, date = '2026-09-30') =>
  createBooking(
    opened.db,
    {
      accountId,
      date,
      amountCents,
      status: 'pending',
      splits: [{ categoryId: 'essen', amountCents }],
    },
    testCtx,
  );
const state = () => ({
  bookings: opened.db.select().from(schema.booking).all(),
  checks: opened.db.select().from(schema.accountReconciliation).all(),
  audit: opened.db.select().from(schema.auditLog).all().length,
});
/** What the page sends for an account without a difference. */
const item = (row: any) => ({
  accountId: row.accountId,
  statementBalanceCents: row.bookedBalanceCents + row.pendingCents,
  confirmBookingIds: row.pendingIds,
});

it('reads open accounts with pending bookings up to today, without refused ones and depots', async () => {
  const taken = pending('giro', -3000);
  const reviewed = pending('giro', -200);
  recordBookingReview(opened.db, reviewed, DAY, testCtx);
  pending('giro', -700, '2026-10-03');
  createEntity(
    opened.db,
    schema.account,
    {
      id: 'depot',
      name: 'Synthetic depot',
      type: 'brokerage',
      role: 'investment',
      openingDate: '2026-01-01',
      onBudget: false,
      referenceAccountId: 'giro',
    },
    testCtx,
  );
  const rows = await overview();
  expect(rows['giro']).toMatchObject({ pendingIds: [taken], pendingCents: -3000, openCount: 1 });
  expect(rows['spar']).toMatchObject({ pendingIds: [], pendingCents: 0 });
  expect(rows['depot']).toBeUndefined();
});

it('checks several accounts in one group, both legs of a transfer included, and undoes all', async () => {
  pending('giro', -3000);
  createTransfer(
    opened.db,
    {
      fromAccountId: 'giro',
      toAccountId: 'spar',
      date: '2026-09-29',
      amountCents: 500,
      status: 'pending',
    },
    testCtx,
  );
  const before = state();
  const rows = await overview();
  expect(rows['spar'].pendingIds).toHaveLength(1);
  const { status, body } = await checkAll([item(rows['giro']), item(rows['spar'])]);
  expect(status, JSON.stringify(body)).toBe(201);
  expect(body).toMatchObject({ accountCount: 2, reconciledCount: 3 });
  const after = state();
  expect(after.checks).toHaveLength(before.checks.length + 2);
  expect(after.bookings.every((row) => row.status === 'reconciled')).toBe(true);
  expect((await overview())['giro']).toMatchObject({ openCount: 0, pendingIds: [] });
  expect((await call('POST', '/undo', { groupId: body.groupId })).status).toBe(200);
  const undone = state();
  expect(undone.bookings.map((row) => [row.id, row.status])).toEqual(
    before.bookings.map((row) => [row.id, row.status]),
  );
  expect(undone.checks.filter((row) => row.deletedAt === null)).toEqual(
    before.checks.filter((row) => row.deletedAt === null),
  );
});

it.each([
  ['a difference in the last account', { statementBalanceCents: 1 }],
  ['a booking that changed meanwhile', {}],
])('writes nothing for any account after %s', async (what, over) => {
  const id = pending('spar', -100);
  const rows = await overview();
  if (what.startsWith('a booking')) updateBooking(opened.db, id, { status: 'confirmed' }, testCtx);
  const before = state();
  const answer = await checkAll([item(rows['giro']), { ...item(rows['spar']), ...over }]);
  expect(answer).toMatchObject({ status: 409, body: { error: 'conflict' } });
  expect(state()).toEqual(before);
});

it('refuses another day, a repeated account and an adjustment', async () => {
  const rows = await overview();
  const giro = item(rows['giro']);
  const before = state();
  expect((await checkAll([giro], '2026-10-01')).status).toBe(409);
  expect((await checkAll([giro, giro])).status).toBe(422);
  expect((await checkAll([{ ...giro, adjust: true }])).status).toBe(400);
  expect((await checkAll([])).status).toBe(400);
  expect(state()).toEqual(before);
});

it('marks the reminder of a depot that is checked by quantity', async () => {
  for (const [id, type, referenceAccountId] of [
    ['depot', 'brokerage', 'giro'],
    ['zweit', 'checking', null],
  ] as const) {
    createEntity(
      opened.db,
      schema.account,
      {
        id,
        name: `Synthetic ${id}`,
        type,
        role: 'investment',
        openingDate: '2026-01-01',
        onBudget: false,
        referenceAccountId,
      },
      testCtx,
    );
    createBooking(
      opened.db,
      {
        accountId: id,
        date: '2026-02-01',
        amountCents: 100,
        status: 'confirmed',
        splits: [{ amountCents: 100, categoryId: null }],
      },
      testCtx,
    );
  }
  const { body } = await call('GET', '/accounts/reminders');
  const marks = Object.fromEntries(
    body.reminders.map((row: any) => [row.accountId, row.unitsCheck]),
  );
  expect(marks).toMatchObject({ depot: true });
  expect(Object.keys(marks)).toContain('zweit');
  expect(marks['zweit']).toBeUndefined();
});
