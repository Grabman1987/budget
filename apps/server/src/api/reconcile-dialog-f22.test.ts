/* eslint-disable @typescript-eslint/no-explicit-any -- JSON test responses are asserted below. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  createBooking,
  createTestDatabase,
  createTransfer,
  deleteBooking,
  recordBookingReview,
  schema,
  updateBooking,
  type OpenedDatabase,
  type ReconciliationPreview,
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

const post = async (path: string, body: unknown) => {
  const response = await api.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
};
const check = (body: Record<string, unknown>) =>
  post('/accounts/giro/reconciliation', { date: DAY, ...body });
const preview = async (body: Record<string, unknown> = {}) =>
  (await post('/accounts/giro/reconciliation/preview', { date: DAY, ...body })).body
    .preview as ReconciliationPreview;
const pending = (amountCents: number, date = '2026-09-30') =>
  createBooking(
    opened.db,
    {
      accountId: 'giro',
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
const status = (id: string) =>
  opened.db
    .select()
    .from(schema.booking)
    .all()
    .find((row) => row.id === id)?.status;

it('answers without a bank balance, names both sides of a transfer and lists confirmed rows', async () => {
  pending(-3000);
  createTransfer(
    opened.db,
    { fromAccountId: 'giro', toAccountId: 'spar', date: '2026-09-29', amountCents: 500 },
    testCtx,
  );
  const result = await preview();
  expect(result).toMatchObject({ statementBalanceCents: 99_500, differenceCents: 0 });
  const rows = [...result.pendingBookings, ...result.confirmedBookings];
  const spar = opened.db
    .select()
    .from(schema.account)
    .all()
    .find((row) => row.id === 'spar')!.name;
  expect(rows.find((row) => row.amountCents === -500)).toMatchObject({
    transferId: expect.any(String),
    transferAccountName: spar,
  });
  expect(rows.find((row) => row.amountCents === -3000)).toMatchObject({
    transferId: null,
    transferAccountName: null,
    blocked: null,
  });
});

it('confirms the selected bookings and locks in one group; one undo restores everything', async () => {
  const [first, second, left] = [pending(-1000), pending(-200), pending(-7)];
  const before = state();
  const done = await check({ statementBalanceCents: 98_800, confirmBookingIds: [first, second] });
  expect(done.status, JSON.stringify(done.body)).toBe(201);
  expect(done.body.result).toMatchObject({ reconciledCount: 2, adjustmentBookingId: null });
  expect([first, second, left].map(status)).toEqual(['reconciled', 'reconciled', 'pending']);
  const groups = opened.db.select().from(schema.auditLog).all().slice(before.audit);
  expect(new Set(groups.map((row) => row.groupId))).toEqual(new Set([done.body.result.groupId]));
  expect((await post('/undo', { groupId: done.body.result.groupId })).status).toBe(200);
  const after = state();
  expect(after.bookings).toEqual(before.bookings);
  expect(after.checks.every((row) => row.deletedAt !== null)).toBe(true);
});

it.each([
  ['deleted', (id: string) => deleteBooking(opened.db, id, testCtx)],
  [
    'confirmed elsewhere',
    (id: string) => updateBooking(opened.db, id, { status: 'confirmed' }, testCtx),
  ],
  ['another amount', (id: string) => updateBooking(opened.db, id, { amountCents: -999 }, testCtx)],
  [
    'moved past the day',
    (id: string) => updateBooking(opened.db, id, { date: '2026-10-05' }, testCtx),
  ],
])('answers 409 and writes nothing when a selected booking was %s', async (_name, change) => {
  const kept = pending(-200);
  const changed = pending(-1000);
  change(changed);
  const before = state();
  const refused = await check({
    statementBalanceCents: 98_800,
    confirmBookingIds: [kept, changed],
  });
  expect(refused).toMatchObject({ status: 409, body: { error: 'conflict' } });
  expect(state()).toEqual(before);
});

it('shows a booking accepted in Prüfen as blocked and refuses to confirm it here', async () => {
  const id = pending(-1000);
  recordBookingReview(opened.db, id, DAY, { ...testCtx, groupId: 'synthetic-review' });
  expect((await preview()).pendingBookings).toMatchObject([{ id, blocked: 'reviewed' }]);
  const before = state();
  const refused = await check({ statementBalanceCents: 99_000, confirmBookingIds: [id] });
  expect(refused).toMatchObject({ status: 409, body: { error: 'reconciled_locked' } });
  expect(state()).toEqual(before);
});

it('books exactly the difference that was shown, with the note as memo', async () => {
  const selected = pending(-1000);
  const before = state();
  const input = {
    statementBalanceCents: 98_500,
    confirmBookingIds: [selected],
    adjust: true,
    note: 'Synthetic note',
  };
  expect(await check({ ...input, expectedAdjustmentCents: -501 })).toMatchObject({ status: 409 });
  expect(state()).toEqual(before);
  const done = await check({ ...input, expectedAdjustmentCents: -500 });
  expect(done.status, JSON.stringify(done.body)).toBe(201);
  expect(
    state().bookings.find((row) => row.id === done.body.result.adjustmentBookingId),
  ).toMatchObject({ amountCents: -500, memo: 'Synthetic note', status: 'reconciled' });
  await post('/undo', { groupId: done.body.result.groupId });
  expect(status(selected)).toBe('pending');
});

it('needs a separate confirmation for a large difference', async () => {
  const before = state();
  const input = { statementBalanceCents: 90_000, adjust: true, expectedAdjustmentCents: -10_000 };
  expect(await check(input)).toMatchObject({ status: 409, body: { error: 'conflict' } });
  expect(state()).toEqual(before);
  expect((await check({ ...input, confirmLargeDifference: true })).status).toBe(201);
});
