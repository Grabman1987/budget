/* eslint-disable @typescript-eslint/no-explicit-any -- JSON answers are inspected, not typed */
// F20 (issue #1499): the booking API refuses amounts that would break the sums of every page.
import { categories, createEntity, createTestDatabase, schema } from '@budget/db';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { expect, it } from 'vitest';
import { createApp, type AuthGate } from '../app';

it('F20: booking API refuses zero and very large amounts', async () => {
  const webDir = mkdtempSync(join(tmpdir(), 'budget-api-'));
  writeFileSync(join(webDir, 'index.html'), '<!doctype html>');
  const auth: AuthGate = {
    originGuard: async (_c, next) => next(),
    requireSession: async (_c, next) => next(),
    requireStepUp: async (_c, next) => next(),
    routes: new Hono(),
  };
  const db = createTestDatabase().db;
  const ctx = { actor: 'tester' };
  createEntity(db, schema.categoryGroup, { id: 'g', name: 'Fix' }, ctx);
  categories.create(db, { id: 'c', name: 'Essen', groupId: 'g', class: 'need' }, ctx);
  const app = createApp({ webDir, auth, ledger: { db, today: () => '2026-03-31' } });
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, {
      method,
      ...(body
        ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
    });
    const text = await res.text();
    return { status: res.status, text };
  };
  const ids: string[] = [];
  for (const name of ['Giro', 'Spar']) {
    const res = await call('POST', '/accounts', {
      name,
      type: 'checking',
      openingDate: '2026-01-01',
      openingBalanceCents: 100_000,
    });
    ids.push(JSON.parse(res.text).account.id);
  }
  const booking = { type: 'booking', accountId: ids[0], date: '2026-03-01', categoryId: 'c' };
  const transfer = {
    type: 'transfer',
    fromAccountId: ids[0],
    toAccountId: ids[1],
    date: '2026-03-01',
  };
  const zero = (...cents: number[]) => ({
    ...booking,
    amountCents: 0,
    categoryId: undefined,
    splits: cents.map((amountCents) => ({ categoryId: 'c', amountCents })),
  });
  const limit = /Höchstens 1 Milliarde Euro/;
  const refused: Array<[string, unknown, RegExp]> = [
    ['zero', { ...booking, amountCents: 0 }, /darf nicht 0 sein/],
    ['zero with one line', zero(0), /darf nicht 0 sein/],
    ['too large', { ...booking, amountCents: 100_000_000_001 }, limit],
    ['too large, negative', { ...booking, amountCents: -9_000_000_000_000_000 }, limit],
    ['too large line', zero(9e15, -9e15), limit],
    ['too large transfer', { ...transfer, amountCents: 9e15 }, limit],
    [
      'split mismatch',
      { ...booking, amountCents: 100, splits: [{ categoryId: 'c', amountCents: -100 }] },
      /./,
    ],
    ['transfer zero', { ...transfer, amountCents: 0 }, /größer als null/],
    ['transfer negative', { ...transfer, amountCents: -100 }, /größer als null/],
  ];
  for (const [name, body, message] of refused) {
    const res = await call('POST', '/bookings', body);
    expect([name, res.status >= 400 && res.status < 500], res.text).toEqual([name, true]);
    expect(res.text, name).toMatch(message);
  }

  // The largest amount, a cancelling split (#1445) and edits within the rules are stored.
  expect(
    (await call('POST', '/bookings', { ...booking, amountCents: 100_000_000_000 })).status,
  ).toBe(201);
  expect((await call('POST', '/bookings', zero(-500, 500))).status).toBe(201);
  const small = await call('POST', '/bookings', { ...booking, amountCents: -500 });
  expect(small.status).toBe(201);
  const { items } = JSON.parse((await call('GET', '/bookings')).text);
  const id = items.find((b: any) => b.amountCents === -500).id;
  expect((await call('PATCH', `/bookings/${id}`, { amountCents: 0 })).text).toMatch(
    /darf nicht 0 sein/,
  );
  expect((await call('PATCH', `/bookings/${id}`, { memo: 'x' })).status).toBe(200);
  expect((await call('GET', '/accounts')).status).toBe(200);
});
