import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import {
  accounts,
  createBooking,
  createTestDatabase,
  ensureDefaultRules,
  schema,
  type OpenedDatabase,
} from '@budget/db';
import { createApp, type AuthGate } from '../app';
import type { AccountView } from './accounts';

const auth: AuthGate = {
  originGuard: async (_c, next) => next(),
  requireSession: async (_c, next) => next(),
  requireStepUp: async (_c, next) => next(),
  routes: new Hono(),
};
let opened: OpenedDatabase;
let app: ReturnType<typeof createApp>;
let webDir: string;
let today: string;
beforeEach(() => {
  opened = createTestDatabase();
  ensureDefaultRules(opened.db);
  webDir = mkdtempSync(join(tmpdir(), 'synthetic-review-578-'));
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>Synthetic</title>');
  today = '2026-09-17';
  app = createApp({ webDir, auth, ledger: { db: opened.db, today: () => today } });
});
afterEach(() => {
  opened.close();
  rmSync(webDir, { recursive: true, force: true });
});
async function get<T>(path: string): Promise<T> {
  const res = await app.request('/api' + path);
  expect(res.status).toBe(200);
  return res.json() as Promise<T>;
}
async function write<T = { groupId: string }>(
  path: string,
  data: unknown,
  method = 'POST',
  expectedStatus = 200,
) {
  const res = await app.request('/api' + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data),
  });
  expect(res.status, await res.clone().text()).toBe(expectedStatus);
  return res.json() as Promise<T>;
}
function seed(
  id: string,
  type: typeof schema.account.$inferSelect.type,
  openingDate: string,
  onBudget = type === 'checking',
) {
  accounts.create(
    opened.db,
    {
      id,
      name: `Synthetic ${id}`,
      type,
      role: onBudget ? 'budget' : type === 'loan' ? 'debt' : 'investment',
      onBudget,
      openingDate,
      openingBalanceCents: 10000,
    },
    { actor: 'synthetic-api', groupId: `account-${id}` },
  );
  createBooking(
    opened.db,
    {
      accountId: id,
      date: openingDate,
      amountCents: -100,
      status: 'confirmed',
      splits: [{ categoryId: null, amountCents: -100 }],
    },
    { actor: 'synthetic-api', groupId: `booking-${id}` },
  );
}
type Value = { accountId: string; valueCents: number; previousValueCents: number };
const change = (accountId: string, valueCents: number, previousValueCents: number) => ({
  accountId,
  valueCents,
  previousValueCents,
  previousDate: null as string | null,
});
const view = async (id: string) =>
  (await get<{ accounts: AccountView[] }>('/accounts')).accounts.find((a) => a.id === id)!;
const save = (values: Value[], expectedStatus = 200, date = '2026-09-17') =>
  write<{ groupId: string; count: number; message: string }>(
    '/accounts/valuations',
    { date, values },
    'PUT',
    expectedStatus,
  );
const stored = () => opened.db.select().from(schema.valuation).all();
const audits = () => opened.db.select().from(schema.auditLog).all().length;

beforeEach(() => {
  seed('one', 'p2p', '2026-08-01');
  seed('two', 'other_asset', '2026-08-01', false);
  seed('three', 'p2p', '2026-08-01');
});

it('saves the filled values of one day in one undo and leaves the others alone', async () => {
  const saved = await save([change('one', 12_345, 9_900), change('two', 0, 9_900)]);
  expect(saved.count).toBe(2);
  expect(await view('one')).toMatchObject({
    balanceCents: 9_900,
    manualValueCents: 12_345,
    lastValuedOn: '2026-09-17',
  });
  expect((await view('two')).manualValueCents).toBe(0);
  expect(await view('three')).toMatchObject({ manualValueCents: 9_900, lastValuedOn: null });
  expect(stored().map((row) => row.source)).toEqual(['manual', 'manual']);
  await write('/undo', { groupId: saved.groupId });
  for (const id of ['one', 'two'])
    expect(await view(id)).toMatchObject({ manualValueCents: 9_900, lastValuedOn: null });
});

it('refuses everything when one old value changed meanwhile, also when only its day did', async () => {
  await write('/accounts/two/valuation', { date: '2026-09-10', valueCents: 9_900 }, 'PUT');
  const before = [stored(), audits()];
  const refused = await save([change('one', 12_345, 9_900), change('two', 1, 9_900)], 409);
  expect(refused.message).toBe(
    'Synthetic two: Der bisherige Wert hat sich inzwischen geändert. Es wurde nichts gespeichert.',
  );
  await save([change('one', 12_345, 9_800)], 409);
  expect([stored(), audits()]).toEqual(before);
  await save([{ ...change('two', 1, 9_900), previousDate: '2026-09-10' } as Value]);
  expect((await view('two')).manualValueCents).toBe(1);
});

it('applies the rules of the single value to every row and names the account', async () => {
  seed('bank', 'checking', '2026-08-01');
  opened.db
    .insert(schema.accountReconciliation)
    .values({
      id: 'lock',
      accountId: 'two',
      date: '2026-09-15',
      statementBalanceCents: 9_900,
      clearedBalanceCents: 9_900,
    })
    .run();
  const before = [stored(), audits()];
  const first = change('one', 12_345, 9_900);
  expect((await save([first, change('two', 1, 9_900)], 409, '2026-09-15')).message).toBe(
    'Synthetic two: Der Stichtag ist bereits festgeschrieben.',
  );
  expect((await save([first, change('bank', 1, 9_900)], 422)).message).toContain(
    'Synthetic bank: Dieses Konto verwendet keine manuelle Bewertung.',
  );
  await save([first], 422, '2026-09-18');
  await save([first], 422, '2026-07-31');
  await save([first, first], 422);
  await save([change('one', -1, 9_900)], 400);
  await save([], 400);
  await save([first, change('missing', 1, 0)], 404);
  expect([stored(), audits()]).toEqual(before);
});
