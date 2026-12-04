/* eslint-disable @typescript-eslint/no-explicit-any -- Inspect JSON boundary answers. */
import { createTestDatabase, createBooking, type OpenedDatabase } from '@budget/db';
import type { Hono } from 'hono';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createLedgerApi } from './index';
import { seedBasics } from '../../../../packages/db/src/repos/test-helpers';

let opened: OpenedDatabase;
let app: Hono;
beforeEach(() => {
  opened = createTestDatabase();
  const { ctx } = seedBasics(opened.db);
  void ctx;
  app = createLedgerApi({
    db: opened.db,
    today: () => '2026-10-20',
    stepUp: async (_c, next) => next(),
  });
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
const draft = (over: Record<string, unknown> = {}, shareMemo?: string) => ({
  type: 'booking',
  accountId: 'giro',
  date: '2026-10-05',
  amountCents: -1000,
  splits: [
    {
      categoryId: 'essen',
      contactId: 'k1',
      amountCents: -1000,
      ...(shareMemo ? { memo: shareMemo } : {}),
    },
  ],
  ...over,
});
const MESSAGE = 'Kontakt-Buchungen brauchen Empfänger und Notiz.';

it('refuses an owner contact booking without payee or without any note', async () => {
  const noPayee = await call('POST', '/bookings', draft({ memo: 'Notiz' }));
  expect(noPayee.status).toBe(422);
  expect(noPayee.body.message).toBe(MESSAGE);
  expect((await call('POST', '/bookings', draft({ payeeName: 'Händler X' }))).status).toBe(422);
  expect((await call('GET', '/bookings')).body.items).toHaveLength(0);
});

it('accepts a booking note or the share note, and ignores bookings without contact share', async () => {
  expect(
    (await call('POST', '/bookings', draft({ payeeName: 'Händler X', memo: 'Notiz' }))).status,
  ).toBe(201);
  expect((await call('POST', '/bookings', draft({ payeeName: 'Händler X' }, 'Teil'))).status).toBe(
    201,
  );
  const plain = draft({ splits: [{ categoryId: 'essen', amountCents: -1000 }] });
  expect((await call('POST', '/bookings', plain)).status).toBe(201);
});

it('checks the resulting booking on content edits only', async () => {
  const id = createBooking(
    opened.db,
    {
      accountId: 'giro',
      date: '2026-10-05',
      amountCents: -1000,
      splits: [{ categoryId: 'essen', contactId: 'k1', amountCents: -1000 }],
    },
    { actor: 'tester' },
    { contactModel: true },
  );
  // A status change never trips over an older contact booking.
  expect((await call('PATCH', `/bookings/${id}`, { status: 'confirmed' })).status).toBe(200);
  const memoOnly = await call('PATCH', `/bookings/${id}`, { memo: 'Notiz' });
  expect(memoOnly.status).toBe(422);
  expect(memoOnly.body.message).toBe(MESSAGE);
});
