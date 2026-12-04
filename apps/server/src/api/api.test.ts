/* eslint-disable @typescript-eslint/no-explicit-any -- JSON answers are inspected, not typed */
import {
  categories,
  createEntity,
  createTestDatabase,
  schema,
  sqliteOf,
  type Db,
} from '@budget/db';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, type AuthGate } from '../app';
import { withContactNote } from './contact-note-fixture';

const TODAY = '2026-03-31';
const webDir = mkdtempSync(join(tmpdir(), 'budget-api-'));
writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>Budget</title>');

/** The session guard has its own tests (auth.test.ts); here every request is signed in. */
const signedIn: AuthGate = {
  originGuard: async (_c, next) => next(),
  requireSession: async (_c, next) => next(),
  requireStepUp: async (_c, next) => next(),
  routes: new Hono(),
};

let db: Db;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  db = createTestDatabase().db;
  const ctx = { actor: 'tester' };
  createEntity(db, schema.categoryGroup, { id: 'g', name: 'Fixkosten' }, ctx);
  for (const [id, name] of [
    ['essen', 'Essen'],
    ['miete', 'Miete'],
  ] as const) {
    categories.create(db, { id, name, groupId: 'g', class: 'need' }, ctx);
  }
  categories.create(
    db,
    { id: 'auslagen', name: 'Auslagen', groupId: 'g', class: null, kind: 'advance' },
    ctx,
  );
  createEntity(db, schema.payee, { id: 'p1', name: 'Vermieter' }, ctx);
  app = createApp({ webDir, auth: signedIn, ledger: { db, today: () => TODAY } });
});

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(`/api${path}`, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(withContactNote(method, path, body)),
        }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

const newAccount = async (over: Record<string, unknown> = {}) => {
  const res = await call('POST', '/accounts', {
    name: 'Giro',
    type: 'checking',
    openingDate: '2026-01-01',
    openingBalanceCents: 100_000,
    ...over,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body['account'] as { id: string };
};
const newBooking = async (accountId: string, over: Record<string, unknown> = {}) => {
  const res = await call('POST', '/bookings', {
    type: 'booking',
    accountId,
    date: '2026-03-10',
    amountCents: -1000,
    categoryId: 'essen',
    ...over,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; groupId: string; bookings: Array<Record<string, any>> };
};

describe('booking delivery keys', () => {
  const send = async (key: string, body: unknown) => {
    const response = await app.request('/api/bookings', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const bodyFor = (accountId: string) => ({
    type: 'booking',
    accountId,
    date: '2026-03-10',
    amountCents: -1250,
    categoryId: 'essen',
    payeeName: 'Queue shop',
  });
  it('replays one booking/payee/audit group, including after undo, and rejects a different payload', async () => {
    const account = await newAccount();
    const body = bodyFor(account.id);
    const first = await send('synthetic-booking-key-01', body);
    expect(first.status).toBe(201);
    const auditCount = db.select().from(schema.auditLog).all().length;
    const replay = await send('synthetic-booking-key-01', body);
    expect(replay).toEqual(first);
    expect(db.select().from(schema.auditLog).all()).toHaveLength(auditCount);
    expect(
      db
        .select()
        .from(schema.payee)
        .all()
        .filter((p) => p.name === 'Queue shop'),
    ).toHaveLength(1);
    expect((await send('synthetic-booking-key-01', { ...body, amountCents: -1400 })).status).toBe(
      409,
    );
    expect((await call('POST', '/undo', { groupId: first.body['groupId'] })).status).toBe(200);
    expect(await send('synthetic-booking-key-01', body)).toEqual(first);
    expect(
      db.select().from(schema.booking).where(eq(schema.booking.id, first.body['id'])).get()
        ?.deletedAt,
    ).not.toBeNull();
  });
  it('replays both transfer legs under concurrent requests without duplicate audit', async () => {
    const from = await newAccount();
    const to = await newAccount({ name: 'Queue savings' });
    const body = {
      type: 'transfer',
      fromAccountId: from.id,
      toAccountId: to.id,
      date: '2026-03-10',
      amountCents: 400,
    };
    const [first, second] = await Promise.all([
      send('synthetic-transfer-key-01', body),
      send('synthetic-transfer-key-01', body),
    ]);
    expect(first.status).toBe(201);
    expect(second).toEqual(first);
    expect(first.body['bookings']).toHaveLength(2);
    expect(db.select().from(schema.bookingDelivery).all()).toHaveLength(1);
    expect(db.select().from(schema.transfer).all()).toHaveLength(1);
  });
  it('rolls back payee, receipt and audit on invalid splits; the key remains usable', async () => {
    const account = await newAccount();
    const body = bodyFor(account.id);
    const auditCount = db.select().from(schema.auditLog).all().length;
    const bad = await send('synthetic-rollback-key-01', {
      ...body,
      splits: [{ categoryId: 'essen', amountCents: -100 }],
    });
    expect(bad.status).toBe(422);
    expect(db.select().from(schema.bookingDelivery).all()).toEqual([]);
    expect(db.select().from(schema.auditLog).all()).toHaveLength(auditCount);
    expect(
      db
        .select()
        .from(schema.payee)
        .all()
        .some((p) => p.name === 'Queue shop'),
    ).toBe(false);
    expect((await send('synthetic-rollback-key-01', body)).status).toBe(201);
  });
  it('retains actionable closed-account and deleted-category conflicts without claiming the key', async () => {
    const account = await newAccount();
    const body = bodyFor(account.id);
    expect((await call('POST', `/accounts/${account.id}/close`, { force: true })).status).toBe(200);
    expect((await send('synthetic-conflict-key-01', body)).body['error']).toBe('account_closed');
    await call('POST', `/accounts/${account.id}/reopen`, {});
    db.update(schema.category)
      .set({ deletedAt: '2026-03-31T00:00:00Z' })
      .where(eq(schema.category.id, 'essen'))
      .run();
    expect((await send('synthetic-conflict-key-01', body)).body['error']).toBe('category_deleted');
    db.update(schema.account)
      .set({ deletedAt: '2026-03-31T00:00:00Z' })
      .where(eq(schema.account.id, account.id))
      .run();
    expect((await send('synthetic-conflict-key-01', body)).body['error']).toBe('account_deleted');
    expect(db.select().from(schema.bookingDelivery).all()).toEqual([]);
  });
  it('bounds the header before performing any writes', async () => {
    const account = await newAccount();
    expect((await send('invalid', bodyFor(account.id))).status).toBe(400);
    expect(db.select().from(schema.bookingDelivery).all()).toEqual([]);
  });
});

describe('accounts', () => {
  it('rejects USD budget accounts with a readable 422 and accepts USD tracking accounts', async () => {
    const rejected = await call('POST', '/accounts', {
      name: 'Dollar budget',
      type: 'checking',
      currency: 'USD',
      openingDate: '2026-01-01',
    });
    expect(rejected.status).toBe(422);
    expect(rejected.body['message']).toMatch(/Euro/i);

    const accepted = await call('POST', '/accounts', {
      name: 'Dollar tracking',
      type: 'checking',
      currency: 'USD',
      onBudget: false,
      openingDate: '2026-01-01',
    });
    expect(accepted.status).toBe(201);
    expect(accepted.body['account']).toMatchObject({ currency: 'USD', onBudget: false });
  });

  it('creates with role and budget membership from the type, and lists balances', async () => {
    const giro = await newAccount();
    const loan = await newAccount({ name: 'Kredit', type: 'loan', openingBalanceCents: -500_000 });
    const list = (await call('GET', '/accounts')).body;
    expect(list['asOf']).toBe(TODAY);
    const byId = Object.fromEntries(
      (list['accounts'] as Array<Record<string, any>>).map((a) => [a['id'], a]),
    );
    expect(byId[giro.id]).toMatchObject({
      role: 'budget',
      onBudget: true,
      balanceCents: 100_000,
      clearedCents: 100_000,
      unclearedCents: 0,
      sortOrder: 1,
    });
    expect(byId[loan.id]).toMatchObject({ role: 'debt', onBudget: false, sortOrder: 2 });
  });

  it('keeps account reads and writes usable with an unvalued USD account', async () => {
    const usd = await newAccount({
      name: 'Dollar tracking',
      currency: 'USD',
      onBudget: false,
      openingBalanceCents: 0,
    });
    const cash = await newBooking(usd.id, { amountCents: 10_000, categoryId: null });
    const list = await call('GET', '/accounts');
    expect(list.status).toBe(200);
    expect(list.body['netWorthEurCents']).toBeNull();
    expect(list.body['missingFxCurrencies']).toEqual(['USD']);
    expect(
      (list.body['accounts'] as Array<Record<string, unknown>>).find((a) => a['id'] === usd.id),
    ).toMatchObject({
      currency: 'USD',
      balanceCents: 10_000,
      valueEurCents: null,
      missingFxCurrencies: ['USD'],
    });

    const euro = await newAccount({ name: 'Unrelated EUR', openingBalanceCents: 20_000 });
    const patch = await call('PATCH', `/accounts/${euro.id}`, { name: 'Renamed EUR' });
    expect(patch.status).toBe(200);
    // A rename leaves the opening balance (and so the value) alone.
    expect(patch.body['account']).toMatchObject({ name: 'Renamed EUR', valueEurCents: 20_000 });
    expect((await call('POST', '/undo', { groupId: patch.body['groupId'] })).status).toBe(200);
    expect((await call('GET', '/accounts')).status).toBe(200);
    expect((await call('GET', `/wealth/networth`)).status).toBe(503);

    const closed = await call('POST', `/accounts/${usd.id}/close`, { force: true });
    expect(closed.status).toBe(200);
    expect(closed.body['account'] as Record<string, unknown>).toMatchObject({
      balanceCents: 10_000,
      valueEurCents: null,
      missingFxCurrencies: ['USD'],
    });
    expect((await call('GET', `/accounts`)).status).toBe(200);
    expect(cash.id).toBeTruthy();
  });

  it('preserves positive and negative residuals through force-close and reopen', async () => {
    for (const amountCents of [12_345, -12_345]) {
      const account = await newAccount({
        name: `Residual ${amountCents}`,
        openingBalanceCents: 0,
      });
      await newBooking(account.id, { amountCents, categoryId: null });
      const before = (await call('GET', '/wealth/networth')).body['chain']['nowCents'];
      const closed = await call('POST', `/accounts/${account.id}/close`, { force: true });
      expect(closed.status).toBe(200);
      const afterClose = (await call('GET', '/wealth/networth')).body['chain']['nowCents'];
      expect(afterClose).toBe(before);
      const reopened = await call('POST', `/accounts/${account.id}/reopen`);
      expect(reopened.status).toBe(200);
      expect((await call('GET', '/wealth/networth')).body['chain']['nowCents']).toBe(before);
    }
  });

  it('refuses a loan as budget account and bad input with readable errors', async () => {
    const tracked = await call('POST', '/accounts', {
      name: 'K',
      type: 'loan',
      onBudget: true,
      openingDate: '2026-01-01',
    });
    expect(tracked.status).toBe(422);
    const bad = await call('POST', '/accounts', {
      name: '',
      type: 'nope',
      openingDate: '2026-02-30',
    });
    expect(bad.status).toBe(400);
    expect(bad.body['issues'].map((i: { path: string }) => i.path).sort()).toEqual([
      'name',
      'openingDate',
      'type',
    ]);
    const floats = await call('POST', '/accounts', {
      name: 'F',
      type: 'cash',
      openingDate: '2026-01-01',
      openingBalanceCents: 10.5,
    });
    expect(floats.status).toBe(400);
  });

  it('edits terms and sorts', async () => {
    const a = await newAccount();
    const b = await newAccount({ name: 'Spar', type: 'savings' });
    const patched = await call('PATCH', `/accounts/${a.id}`, {
      name: 'Girokonto',
      overdraftLimitCents: 200_000,
      interestRateBp: 950,
      termEnd: '2030-12-31',
    });
    expect(patched.body['account']).toMatchObject({
      name: 'Girokonto',
      overdraftLimitCents: 200_000,
      interestRateBp: 950,
    });
    const sorted = await call('POST', '/accounts/sort', { ids: [b.id, a.id] });
    expect((sorted.body['accounts'] as Array<{ id: string }>).map((x) => x.id)).toEqual([
      b.id,
      a.id,
    ]);
    // One transaction: an unknown id leaves the order as it was.
    expect((await call('POST', '/accounts/sort', { ids: [a.id, 'none'] })).status).toBe(404);
    expect(
      ((await call('GET', '/accounts')).body['accounts'] as Array<{ id: string }>).map((x) => x.id),
    ).toEqual([b.id, a.id]);
    expect((await call('PATCH', `/accounts/${a.id}`, { type: 'brokerage' })).status).toBe(422);
    expect((await call('PATCH', '/accounts/none', { name: 'x' })).status).toBe(404);
  });

  it('sets a separate settlement account, validates it, and preserves the link through undo', async () => {
    const settlement = await newAccount({ name: 'Settlement', type: 'checking' });
    const invalidOwner = await call('POST', '/accounts', {
      name: 'Cash with reference',
      type: 'checking',
      openingDate: '2026-01-01',
      referenceAccountId: settlement.id,
    });
    expect(invalidOwner.status).toBe(422);
    const brokerageTarget = await newAccount({
      name: 'Depot target',
      type: 'brokerage',
      onBudget: false,
    });
    const invalidTarget = await call('POST', '/accounts', {
      name: 'Depot with depot settlement',
      type: 'brokerage',
      openingDate: '2026-01-01',
      referenceAccountId: brokerageTarget.id,
    });
    expect(invalidTarget.status).toBe(422);
    const creditCardTarget = await newAccount({
      name: 'Credit card target',
      type: 'credit_card',
    });
    expect(
      (
        await call('POST', '/accounts', {
          name: 'Depot with card reference',
          type: 'brokerage',
          openingDate: '2026-01-01',
          referenceAccountId: creditCardTarget.id,
        })
      ).status,
    ).toBe(422);
    const depotResponse = await call('POST', '/accounts', {
      name: 'Depot',
      type: 'brokerage',
      openingDate: '2026-01-01',
      referenceAccountId: settlement.id,
    });
    expect(depotResponse.status).toBe(201);
    const depot = depotResponse.body['account'] as { id: string; referenceAccountId: string };
    expect(depot.referenceAccountId).toBe(settlement.id);
    expect(
      (await call('PATCH', `/accounts/${settlement.id}`, { type: 'credit_card' })).status,
    ).toBe(422);

    const typeDepotResponse = await call('POST', '/accounts', {
      name: 'Type change depot',
      type: 'brokerage',
      openingDate: '2026-01-01',
      referenceAccountId: settlement.id,
    });
    const typeDepot = typeDepotResponse.body['account'] as { id: string };
    expect((await call('PATCH', `/accounts/${typeDepot.id}`, { type: 'checking' })).status).toBe(
      422,
    );
    const typeChange = await call('PATCH', `/accounts/${typeDepot.id}`, {
      type: 'checking',
      onBudget: true,
      referenceAccountId: null,
    });
    expect(typeChange.status).toBe(200);
    expect(typeChange.body['account']).toMatchObject({
      type: 'checking',
      referenceAccountId: null,
    });

    const changed = await call('PATCH', `/accounts/${depot.id}`, { referenceAccountId: null });
    expect(changed.body['account']).toMatchObject({ referenceAccountId: null });
    expect((await call('POST', '/undo', { groupId: changed.body['groupId'] })).status).toBe(200);
    expect((await call('GET', `/accounts/${depot.id}`)).body['account']).toMatchObject({
      referenceAccountId: settlement.id,
    });

    expect(
      (await call('PATCH', `/accounts/${depot.id}`, { referenceAccountId: depot.id })).status,
    ).toBe(422);
    const closed = await newAccount({ name: 'Closed settlement' });
    await call('POST', `/accounts/${closed.id}/close`, { force: true });
    expect(
      (await call('PATCH', `/accounts/${depot.id}`, { referenceAccountId: closed.id })).status,
    ).toBe(422);
    const foreign = await newAccount({
      name: 'Foreign settlement',
      currency: 'USD',
      onBudget: false,
    });
    expect(
      (await call('PATCH', `/accounts/${depot.id}`, { referenceAccountId: foreign.id })).status,
    ).toBe(422);
    const usdSettlement = await newAccount({
      name: 'USD settlement',
      currency: 'USD',
      onBudget: false,
      role: 'investment',
    });
    const usdDepot = await call('POST', '/accounts', {
      name: 'USD depot',
      type: 'brokerage',
      currency: 'USD',
      openingDate: '2026-01-01',
      referenceAccountId: usdSettlement.id,
    });
    expect(usdDepot.status).toBe(201);
    expect((await call('PATCH', `/accounts/${usdSettlement.id}`, { currency: 'EUR' })).status).toBe(
      422,
    );
  });

  it('an edit that does not name the opening balance leaves it alone', async () => {
    const a = await newAccount({ openingBalanceCents: 123_456 });
    const renamed = await call('PATCH', `/accounts/${a.id}`, { name: 'Girokonto' });
    expect(renamed.status).toBe(200);
    expect(renamed.body['account']).toMatchObject({
      name: 'Girokonto',
      openingBalanceCents: 123_456,
      balanceCents: 123_456,
    });
    expect(
      (await call('PATCH', `/accounts/${a.id}`, { openingBalanceCents: 1_000 })).body['account'],
    ).toMatchObject({ openingBalanceCents: 1_000 });
  });

  it('stores loan terms, validates their order and undoes the edit as one group', async () => {
    const loan = await newAccount({ name: 'Kredit', type: 'loan', openingBalanceCents: -500_000 });
    const terms = {
      interestRateBp: 450,
      interestKind: 'variable',
      installmentCents: 25_000,
      termStart: '2024-01-01',
      termEnd: '2034-01-01',
      originalAmountCents: 600_000,
      monthlyFeeCents: 300,
    };
    const patched = await call('PATCH', `/accounts/${loan.id}`, terms);
    expect(patched.status).toBe(200);
    expect(patched.body['account']).toMatchObject(terms);
    // The end of the term must not precede its start, also against the stored other date.
    expect((await call('PATCH', `/accounts/${loan.id}`, { termEnd: '2023-01-01' })).status).toBe(
      422,
    );
    expect((await call('PATCH', `/accounts/${loan.id}`, { interestKind: 'floating' })).status).toBe(
      400,
    );
    expect(
      (
        await call('POST', '/accounts', {
          name: 'Kredit 2',
          type: 'loan',
          openingDate: '2026-01-01',
          termStart: '2030-01-01',
          termEnd: '2029-01-01',
        })
      ).status,
    ).toBe(422);
    // Clearing a term is explicit.
    const cleared = await call('PATCH', `/accounts/${loan.id}`, {
      interestKind: null,
      installmentCents: null,
    });
    expect(cleared.body['account']).toMatchObject({ interestKind: null, installmentCents: null });
    expect((await call('POST', '/undo', { groupId: cleared.body['groupId'] })).status).toBe(200);
    expect((await call('GET', `/accounts/${loan.id}`)).body['account']).toMatchObject({
      interestKind: 'variable',
      installmentCents: 25_000,
    });
  });

  it('reorders accounts by PATCH /accounts/order as one undoable audit group', async () => {
    const a = await newAccount({ name: 'A' });
    const b = await newAccount({ name: 'B' });
    const c = await newAccount({ name: 'C' });
    const ids = async () =>
      ((await call('GET', '/accounts')).body['accounts'] as Array<{ id: string }>).map((x) => x.id);
    expect(await ids()).toEqual([a.id, b.id, c.id]);
    const moved = await call('PATCH', '/accounts/order', { ids: [c.id, a.id, b.id] });
    expect(moved.status).toBe(200);
    expect((moved.body['accounts'] as Array<{ id: string }>).map((x) => x.id)).toEqual([
      c.id,
      a.id,
      b.id,
    ]);
    // Accounts left out follow in their current order.
    expect((await call('PATCH', '/accounts/order', { ids: [b.id] })).status).toBe(200);
    expect(await ids()).toEqual([b.id, c.id, a.id]);
    // Bad input changes nothing: unknown id, duplicate id, empty list.
    expect((await call('PATCH', '/accounts/order', { ids: [a.id, 'none'] })).status).toBe(404);
    expect((await call('PATCH', '/accounts/order', { ids: [a.id, a.id] })).status).toBe(400);
    expect((await call('PATCH', '/accounts/order', { ids: [] })).status).toBe(400);
    expect(await ids()).toEqual([b.id, c.id, a.id]);
    // One undo for the whole move.
    const again = await call('PATCH', '/accounts/order', { ids: [a.id, b.id, c.id] });
    expect(await ids()).toEqual([a.id, b.id, c.id]);
    expect((await call('POST', '/undo', { groupId: again.body['groupId'] })).status).toBe(200);
    expect(await ids()).toEqual([b.id, c.id, a.id]);
  });

  it('closes only an empty account, unless forced, reopens, and refuses bookings on a closed one', async () => {
    const a = await newAccount();
    expect((await call('POST', `/accounts/${a.id}/close`, {})).body['error']).toBe(
      'account_not_empty',
    );
    const closed = await call('POST', `/accounts/${a.id}/close`, { force: true });
    expect(closed.body['account'].closedAt).not.toBeNull();
    const blocked = await call('POST', '/bookings', {
      type: 'booking',
      accountId: a.id,
      date: '2026-03-01',
      amountCents: -100,
    });
    expect(blocked).toMatchObject({ status: 409, body: { error: 'account_closed' } });
    expect((await call('POST', `/accounts/${a.id}/reopen`)).body['account'].closedAt).toBeNull();
    expect((await call('POST', `/accounts/${a.id}/reopen`)).status).toBe(409);
  });

  it('keeps the currency once there are bookings, and undoes an edit by group', async () => {
    const a = await newAccount();
    await newBooking(a.id);
    expect((await call('PATCH', `/accounts/${a.id}`, { currency: 'USD' })).status).toBe(409);
    const renamed = await call('PATCH', `/accounts/${a.id}`, { name: 'Neu' });
    await call('POST', '/undo', { groupId: renamed.body['groupId'] });
    expect((await call('GET', `/accounts/${a.id}`)).body['account'].name).toBe('Giro');
  });

  it('locks opening balance and date once a check is stored, unless unlocked', async () => {
    const a = await newAccount();
    await call('POST', `/accounts/${a.id}/reconciliation`, {
      date: '2026-02-01',
      statementBalanceCents: 100_000,
    });
    for (const patch of [{ openingBalanceCents: 90_000 }, { openingDate: '2025-12-01' }]) {
      const refused = await call('PATCH', `/accounts/${a.id}`, patch);
      expect(refused).toMatchObject({ status: 409, body: { error: 'reconciled_locked' } });
      expect(refused.body['reconciliationIds']).toHaveLength(1);
    }
    // Unchanged values and other fields stay free.
    expect(
      (await call('PATCH', `/accounts/${a.id}`, { name: 'Neu', openingBalanceCents: 100_000 }))
        .status,
    ).toBe(200);
    const unlocked = await call('PATCH', `/accounts/${a.id}`, {
      openingBalanceCents: 90_000,
      unlockReconciled: true,
    });
    expect(unlocked.status).toBe(200);
    expect(unlocked.body['account']).toMatchObject({ openingBalanceCents: 90_000 });
  });

  it('serves the balance line', async () => {
    const a = await newAccount();
    await newBooking(a.id, { date: '2026-03-02', amountCents: -2500 });
    const res = await call('GET', `/accounts/${a.id}/series?from=2026-03-01&to=2026-03-03`);
    expect(res.body['points'].map((p: { balanceCents: number }) => p.balanceCents)).toEqual([
      100_000, 97_500, 97_500,
    ]);
    expect(
      (await call('GET', `/accounts/${a.id}/series?from=2026-03-05&to=2026-03-01`)).status,
    ).toBe(400);
  });
});

describe('booking validation (#1144)', () => {
  const outlay = { amountCents: -1000, contactId: 'synthetic-open' };
  const receipt = { amountCents: 1000, contactId: 'synthetic-open' };
  const single = { date: '2026-03-10', amountCents: -1000, categoryId: 'essen' };
  const writes = () => ({
    bookings: db.select().from(schema.booking).all(),
    splits: db.select().from(schema.bookingSplit).all(),
    categories: db.select().from(schema.category).all(),
    transfers: db.select().from(schema.transfer).all(),
    payees: db.select().from(schema.payee).all(),
    settlements: db.select().from(schema.contactSettlement).all(),
    allocations: db.select().from(schema.contactAllocation).all(),
    audit: db.select().from(schema.auditLog).all(),
    deliveries: db.select().from(schema.bookingDelivery).all(),
  });

  beforeEach(() => {
    db.insert(schema.contact)
      .values([
        { id: 'synthetic-open', name: 'Offener Kontakt' },
        { id: 'synthetic-archived', name: 'Archivierter Kontakt', archivedAt: '2026-01-01' },
        { id: 'synthetic-deleted', name: 'Gelöschter Kontakt', deletedAt: '2026-01-01' },
      ])
      .run();
    db.insert(schema.incomeType).values({ id: 'synthetic-income', name: 'Einnahmen' }).run();
    db.delete(schema.category).where(eq(schema.category.id, 'auslagen')).run();
  });

  describe.each(['POST', 'PATCH'] as const)('%s', (method) => {
    it.each([
      {
        name: 'sum mismatch',
        input: { splits: [{ ...outlay, amountCents: -999 }] },
        error: 'invariant',
        message: 'Die Summe der Teilbeträge muss dem Buchungsbetrag entsprechen.',
      },
      {
        name: 'unknown contact',
        input: { splits: [{ ...outlay, contactId: 'synthetic-unknown' }] },
        error: 'invariant',
        message: 'Der ausgewählte Kontakt ist nicht verfügbar. Bitte einen anderen Kontakt wählen.',
      },
      {
        name: 'deleted contact',
        input: { splits: [{ ...outlay, contactId: 'synthetic-deleted' }] },
        error: 'invariant',
        message: 'Der ausgewählte Kontakt ist nicht verfügbar. Bitte einen anderen Kontakt wählen.',
      },
      {
        name: 'archived contact',
        input: { splits: [{ ...outlay, contactId: 'synthetic-archived' }] },
        error: 'contact_archived',
        message: 'Der Kontakt ist archiviert. Bitte zuerst wieder öffnen.',
      },
      {
        name: 'zero contact share',
        input: { splits: [{ ...outlay, amountCents: 0 }, { amountCents: -1000 }] },
        error: 'invariant',
        message: 'Ein Kontaktanteil braucht einen Betrag ungleich null.',
      },
      {
        name: 'empty split array',
        input: { splits: [] },
        error: 'invalid',
        message: 'Die Buchung braucht mindestens eine Aufteilung.',
      },
      {
        name: 'empty split',
        input: { splits: [{}] },
        error: 'invalid',
        message: 'Jeder Teilbetrag muss in ganzen Cent angegeben werden.',
      },
      {
        name: 'a percentage share among cent splits',
        input: { splits: [{ ...outlay, amountCents: -500 }, { sharePercent: 50 }] },
        error: 'invalid',
        message: 'Jeder Teilbetrag muss in ganzen Cent angegeben werden.',
      },
      {
        name: 'fractional split amount',
        input: { splits: [{ ...outlay, amountCents: -999.5 }] },
        error: 'invalid',
        message: 'Jeder Teilbetrag muss in ganzen Cent angegeben werden.',
      },
      {
        name: 'unavailable category',
        deliveryKey: false,
        input: { splits: [{ ...outlay, categoryId: 'synthetic-unknown' }] },
        error: 'invariant',
        message:
          'Die ausgewählte Kategorie ist nicht verfügbar. Bitte eine andere Kategorie wählen.',
      },
      {
        name: 'partial FX data',
        input: { originalCurrency: 'USD' },
        error: 'invariant',
        message:
          'Für eine Fremdwährungsbuchung sind Originalbetrag, Originalwährung und Wechselkurs gemeinsam erforderlich.',
      },
      {
        name: 'unexpected FX amount',
        input: { originalCurrency: 'USD', originalAmountCents: -1, fxRateMicro: 1_000_000 },
        error: 'invariant',
        message:
          'Der Buchungsbetrag passt nicht zum Originalbetrag, Wechselkurs und zur Wechselgebühr.',
      },
      {
        name: 'future contact receipt',
        input: { date: '2026-04-01', amountCents: 1000, splits: [receipt] },
        error: 'future_receipt',
        message: 'Eine Rückzahlung von einem Kontakt braucht ein tatsächliches Zahlungsdatum.',
      },
      {
        name: 'contact receipt with an income type',
        input: { amountCents: 1000, splits: [{ ...receipt, incomeTypeId: 'synthetic-income' }] },
        error: 'invariant',
        message: 'Ein Kontaktanteil darf keine Einnahmenart haben.',
      },
      {
        name: 'unknown payee reference',
        input: { payeeId: 'synthetic-unknown' },
        error: 'constraint',
        message: 'Die Buchung verletzt eine Buchungsregel. Bitte die Angaben prüfen.',
      },
    ])(
      'rejects $name with a German 422 and no partial write',
      async ({ input, error, message, deliveryKey = true }) => {
        const a = await newAccount();
        const existing = method === 'PATCH' ? await newBooking(a.id, single) : undefined;
        const path = existing ? `/api/bookings/${existing.id}` : '/api/bookings';
        const before = writes();
        const res = await app.request(path, {
          method,
          headers: {
            'content-type': 'application/json',
            ...(deliveryKey ? { 'idempotency-key': 'synthetic-rejected-1144' } : {}),
          },
          body: JSON.stringify(
            withContactNote(
              method,
              path,
              existing ? input : { type: 'booking', accountId: a.id, ...single, ...input },
            ),
          ),
        });
        expect(res.status).toBe(422);
        expect(await res.json()).toMatchObject({ error, message });
        expect(writes()).toEqual(before);
      },
    );
  });

  it('returns a German 422 for an input date outside the transfer window', async () => {
    const from = await newAccount();
    const to = await newAccount({ name: 'Test-Sparkonto' });
    const create = (arrival: string) =>
      call('POST', '/bookings', {
        type: 'transfer',
        fromAccountId: from.id,
        toAccountId: to.id,
        date: '2026-03-10',
        amountCents: 1000,
        bankLegs: {
          from: { date: '2026-03-10', status: 'confirmed' },
          to: { date: arrival, status: 'confirmed' },
        },
      });
    const refusal = {
      status: 422,
      body: {
        error: 'invariant',
        message: 'Zwischen Abgang und Eingang einer Umbuchung dürfen höchstens fünf Tage liegen.',
      },
    };
    const before = writes();
    expect(await create('2026-03-16')).toEqual(refusal);
    expect(writes()).toEqual(before);

    const valid = await create('2026-03-11');
    expect(valid.status).toBe(201);
    const path = `/bookings/${valid.body.toBookingId}`;
    const created = writes();
    expect(await call('PATCH', path, { date: '2026-03-16' })).toEqual(refusal);
    expect(writes()).toEqual(created);

    db.update(schema.booking)
      .set({ date: '2026-03-16' })
      .where(eq(schema.booking.id, valid.body.toBookingId))
      .run();
    const corrupted = writes();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await call('PATCH', path, { memo: 'Testumbuchung' })).toMatchObject({
        status: 500,
        body: { error: 'server_error', message: 'Die Anfrage konnte nicht verarbeitet werden.' },
      });
      expect(writes()).toEqual(corrupted);
    } finally {
      log.mockRestore();
    }
  });

  it.each(['POST', 'PATCH'] as const)(
    '%s returns a German 500 when saved contact allocations cannot replay',
    async (method) => {
      const a = await newAccount();
      const existing = await newBooking(a.id, { ...single, splits: [outlay] });
      await newBooking(a.id, { date: '2026-03-11', amountCents: 1000, splits: [receipt] });
      db.update(schema.contactSettlement).set({ creditCents: 100 }).run();
      const before = writes();
      const path = method === 'POST' ? '/bookings' : `/bookings/${existing.id}`;
      const input =
        method === 'POST'
          ? {
              type: 'booking',
              accountId: a.id,
              date: '2026-03-12',
              amountCents: 1000,
              splits: [receipt],
            }
          : {};
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const response = await call(method, path, { ...input, memo: 'synthetic-replay-memo' });
        expect(response).toEqual({
          status: 500,
          body: {
            error: 'server_error',
            message: 'Die Anfrage konnte nicht verarbeitet werden.',
            errorId: expect.stringMatching(/^[a-f0-9]{12}$/),
          },
        });
        expect(log).toHaveBeenCalledExactlyOnceWith(
          'Unhandled API error',
          expect.objectContaining({
            errorId: response.body.errorId,
            name: 'BookingIntegrityError',
            message: 'Saved contact allocations could not be replayed',
          }),
        );
        expect(JSON.stringify(log.mock.calls)).not.toContain('synthetic-replay-memo');
        expect(writes()).toEqual(before);
      } finally {
        log.mockRestore();
      }
    },
  );

  it('still accepts a negative outlay and a positive receipt', async () => {
    const a = await newAccount();
    await newBooking(a.id, { ...single, splits: [outlay] });
    const b = await newBooking(a.id, single);
    const edited = await call('PATCH', `/bookings/${b.id}`, {
      date: '2026-03-11',
      amountCents: 1000,
      payeeId: 'p1',
      memo: 'Notiz',
      splits: [receipt],
    });
    expect(edited.status).toBe(200);
    expect(db.select().from(schema.contactAllocation).all()).toMatchObject([{ amountCents: 1000 }]);
  });

  it('returns a correlated German 500 when stored contact data is inconsistent', async () => {
    const a = await newAccount();
    const existing = await newBooking(a.id, { ...single, splits: [outlay] });
    db.update(schema.contact)
      .set({ deletedAt: '2026-03-15' })
      .where(eq(schema.contact.id, outlay.contactId))
      .run();
    const before = writes();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await call('PATCH', `/bookings/${existing.id}`, {
        memo: 'synthetic-private-memo',
      });
      expect(response).toEqual({
        status: 500,
        body: {
          error: 'server_error',
          message: 'Die Anfrage konnte nicht verarbeitet werden.',
          errorId: expect.stringMatching(/^[a-f0-9]{12}$/),
        },
      });
      expect(log).toHaveBeenCalledExactlyOnceWith(
        'Unhandled API error',
        expect.objectContaining({
          errorId: response.body.errorId,
          route: '/api/bookings/:id',
          name: 'BookingIntegrityError',
          message: 'A contact with live ledger movements must retain its identity',
        }),
      );
      const diagnostic = JSON.stringify(log.mock.calls);
      for (const privateValue of [existing.id, outlay.contactId, 'synthetic-private-memo'])
        expect(diagnostic).not.toContain(privateValue);
      expect(writes()).toEqual(before);
    } finally {
      log.mockRestore();
    }
  });
});

describe('bookings', () => {
  it('creates, edits, deletes and undoes, each as one group', async () => {
    const a = await newAccount();
    const created = await newBooking(a.id, { payeeId: 'p1', memo: 'Miete' });
    expect(created.bookings[0]).toMatchObject({
      amountCents: -1000,
      payeeName: 'Vermieter',
      status: 'confirmed',
    });
    expect(created.bookings[0]?.['splits']).toEqual([
      expect.objectContaining({ categoryId: 'essen', categoryName: 'Essen' }),
    ]);

    const edited = await call('PATCH', `/bookings/${created.id}`, {
      amountCents: -1500,
      flag: 'red',
    });
    expect(edited.body['bookings'][0]).toMatchObject({ amountCents: -1500, flag: 'red' });
    await call('POST', '/undo', { groupId: edited.body['groupId'] });
    expect((await call('GET', `/bookings/${created.id}`)).body['booking']).toMatchObject({
      amountCents: -1000,
      flag: null,
    });

    const removed = await call('DELETE', `/bookings/${created.id}`);
    expect((await call('GET', `/bookings/${created.id}`)).status).toBe(404);
    const undone = await call('POST', '/undo', { groupId: removed.body['groupId'] });
    expect(undone.body['undone']).toBeGreaterThan(0);
    expect((await call('GET', `/bookings/${created.id}`)).status).toBe(200);
    // redo: undo the undo
    await call('POST', '/undo', { groupId: undone.body['groupId'] });
    expect((await call('GET', `/bookings/${created.id}`)).status).toBe(404);
    expect((await call('POST', '/undo', { groupId: 'unknown' })).status).toBe(404);
  });

  it('checks that the splits add up and takes several splits', async () => {
    const a = await newAccount();
    const bad = await call('POST', '/bookings', {
      type: 'booking',
      accountId: a.id,
      date: '2026-03-10',
      amountCents: -1000,
      splits: [
        { categoryId: 'essen', amountCents: -600 },
        { categoryId: 'miete', amountCents: -300 },
      ],
    });
    expect(bad).toMatchObject({ status: 422, body: { error: 'invariant' } });
    const good = await newBooking(a.id, {
      categoryId: undefined,
      splits: [
        { categoryId: 'essen', amountCents: -600 },
        { categoryId: 'miete', amountCents: -400 },
      ],
    });
    expect(good.bookings[0]?.['splits']).toHaveLength(2);
    expect(
      (
        await call('POST', '/bookings', {
          type: 'booking',
          accountId: a.id,
          date: '2026-03-10',
          amountCents: -1,
          categoryId: 'nope',
        })
      ).status,
    ).toBe(422);
  });

  it('books a transfer as exactly two legs and moves both when deleted', async () => {
    const a = await newAccount();
    const b = await newAccount({ name: 'Spar', type: 'savings', openingBalanceCents: 0 });
    const res = await call('POST', '/bookings', {
      type: 'transfer',
      fromAccountId: a.id,
      toAccountId: b.id,
      date: '2026-03-10',
      amountCents: 5000,
    });
    expect(res.status).toBe(201);
    const legs = res.body['bookings'] as Array<Record<string, any>>;
    expect(legs.map((l) => l['amountCents']).sort((x, y) => x - y)).toEqual([-5000, 5000]);
    expect(legs.find((l) => l['accountId'] === a.id)).toMatchObject({
      transferAccountId: b.id,
      transferAccountName: 'Spar',
    });
    expect(
      (
        await call('POST', '/bookings', {
          type: 'transfer',
          fromAccountId: a.id,
          toAccountId: a.id,
          date: '2026-03-10',
          amountCents: 1,
        })
      ).status,
    ).toBe(422);
    // A move between currencies would reinterpret the cents: refused, the currency stays.
    const usd = await newAccount({ name: 'Dollar', currency: 'USD', onBudget: false });
    const plain = await newBooking(a.id);
    const moved = await call('PATCH', `/bookings/${plain.id}`, { accountId: usd.id });
    expect(moved).toMatchObject({ status: 422, body: { error: 'invariant' } });
    expect((await call('GET', `/bookings/${plain.id}`)).body['booking']).toMatchObject({
      accountId: a.id,
      currency: 'EUR',
    });
    await call('DELETE', `/bookings/${plain.id}`);
    await call('DELETE', `/bookings/${res.body['fromBookingId']}`);
    const summary = (await call('GET', '/accounts')).body['accounts'] as Array<Record<string, any>>;
    expect(summary.map((s) => s['balanceCents'])).toEqual([100_000, 0, 100_000]);
  });

  it('lists with filters, sums and cursor pagination', async () => {
    const a = await newAccount();
    for (let i = 1; i <= 5; i++) {
      await newBooking(a.id, {
        date: `2026-03-0${i}`,
        amountCents: -100 * i,
        memo: i % 2 ? 'ungerade' : 'gerade',
      });
    }
    const first = (await call('GET', `/bookings?accountId=${a.id}&limit=2`)).body;
    expect(first['items'].map((i: { date: string }) => i.date)).toEqual([
      '2026-03-05',
      '2026-03-04',
    ]);
    expect(first).toMatchObject({ total: 5, sumCents: -1500 });
    expect(first['items'][0].balanceAfterCents).toBe(100_000 - 1500);
    const second = (
      await call('GET', `/bookings?accountId=${a.id}&limit=2&cursor=${first['nextCursor']}`)
    ).body;
    expect(second['items'].map((i: { date: string }) => i.date)).toEqual([
      '2026-03-03',
      '2026-03-02',
    ]);
    const search = (await call('GET', '/bookings?q=ungerade')).body;
    expect(search['total']).toBe(3);
    expect(
      (await call('GET', '/bookings?sort=amount&direction=asc&limit=1')).body['items'][0]
        .amountCents,
    ).toBe(-500);
    expect((await call('GET', '/bookings?status=nope')).status).toBe(400);
    expect((await call('GET', '/bookings?cursor=%25')).status).toBe(400);
  });

  it('locks reconciled bookings until they are unlocked explicitly', async () => {
    const a = await newAccount();
    const b = await newBooking(a.id);
    await call('POST', `/accounts/${a.id}/reconciliation`, {
      date: TODAY,
      statementBalanceCents: 99_000,
    });
    const locked = await call('PATCH', `/bookings/${b.id}`, { amountCents: -2000 });
    expect(locked).toMatchObject({
      status: 409,
      body: { error: 'reconciled_locked', bookingIds: [b.id] },
    });
    expect((await call('DELETE', `/bookings/${b.id}`)).status).toBe(409);
    expect((await call('PATCH', `/bookings/${b.id}`, { flag: 'green', memo: 'ok' })).status).toBe(
      200,
    );
    expect((await call('PATCH', `/bookings/${b.id}`, { status: 'reconciled' })).status).toBe(400);
    const open = await call('PATCH', `/bookings/${b.id}`, {
      amountCents: -2000,
      unlockReconciled: true,
    });
    expect(open.status).toBe(200);
    expect((await call('DELETE', `/bookings/${b.id}?unlock=1`)).status).toBe(200);
  });

  it('redacts a bulk database rejection and rolls its item back', async () => {
    const account = await newAccount();
    const booking = await newBooking(account.id);
    sqliteOf(db).exec(`CREATE TRIGGER synthetic_bulk_failure BEFORE UPDATE ON booking
      WHEN NEW.flag = 'red'
      BEGIN SELECT RAISE(ABORT, 'synthetic-private-driver-detail'); END`);
    const result = await call('POST', '/bookings/bulk', {
      action: 'update',
      ids: [booking.id],
      set: { flag: 'red' },
    });
    expect(result.status).toBe(200);
    expect(result.body['changed']).toEqual([]);
    expect(result.body['skipped']).toEqual([
      expect.objectContaining({
        id: booking.id,
        reason: 'invalid',
        message: 'The data violates a rule of the ledger',
      }),
    ]);
    expect((await call('GET', `/bookings/${booking.id}`)).body['booking']).toMatchObject({
      flag: null,
      amountCents: -1000,
    });
  });

  it('bulk-edits in one undoable group and reports what it skipped', async () => {
    const a = await newAccount();
    const single = await newBooking(a.id, { categoryId: null });
    const split = await newBooking(a.id, {
      categoryId: undefined,
      splits: [
        { categoryId: 'essen', amountCents: -600 },
        { categoryId: 'miete', amountCents: -400 },
      ],
    });
    const done = await newBooking(a.id);
    await call('POST', `/accounts/${a.id}/reconciliation`, {
      date: '2026-03-01',
      statementBalanceCents: 100_000,
    });
    const result = await call('POST', '/bookings/bulk', {
      action: 'update',
      ids: [single.id, split.id, done.id, 'ghost'],
      set: { categoryId: 'miete', flag: 'blue' },
    });
    expect(result.body['changed']).toEqual([single.id, done.id]);
    expect(result.body['skipped']).toEqual([
      expect.objectContaining({
        id: split.id,
        reason: 'split',
        message: expect.stringContaining('single-split'),
      }),
      { id: 'ghost', reason: 'not_found', message: expect.any(String) },
    ]);
    const state = async () => {
      const items = (await call('GET', `/bookings?ids=${single.id},${done.id}`)).body['items'];
      const by = Object.fromEntries(
        items.map((i: any) => [i.id, [i.splits[0].categoryId, i.flag]]),
      );
      return [by[single.id], by[done.id]];
    };
    expect(await state()).toEqual([
      ['miete', 'blue'],
      ['miete', 'blue'],
    ]);
    await call('POST', '/undo', { groupId: result.body['groupId'] });
    expect(await state()).toEqual([
      [null, null],
      ['essen', null],
    ]);
    const removed = await call('POST', '/bookings/bulk', {
      action: 'delete',
      ids: [single.id, split.id],
    });
    expect(removed.body['changed']).toHaveLength(2);
    expect((await call('GET', '/bookings')).body['total']).toBe(1);
    expect(
      (await call('POST', '/bookings/bulk', { action: 'update', ids: [], set: { flag: 'red' } }))
        .status,
    ).toBe(400);
  });

  it('treats both selected legs of a transfer as one Umbuchung', async () => {
    const a = await newAccount();
    const b = await newAccount({ name: 'Spar', type: 'savings', openingBalanceCents: 0 });
    const t = (
      await call('POST', '/bookings', {
        type: 'transfer',
        fromAccountId: a.id,
        toAccountId: b.id,
        date: '2026-03-10',
        amountCents: 5000,
      })
    ).body;
    const legs = [t['fromBookingId'], t['toBookingId']];
    const one = await call('POST', '/bookings/bulk', {
      action: 'update',
      ids: [legs[0]],
      set: { categoryId: 'essen' },
    });
    expect(one.body).toMatchObject({ transferPairs: 0, skipped: [{ reason: 'transfer' }] });
    const both = await call('POST', '/bookings/bulk', {
      action: 'update',
      ids: legs,
      set: { categoryId: 'essen' },
    });
    expect(both.body['transferPairs']).toBe(1);
    expect(both.body['skipped'].map((x: any) => x.reason)).toEqual([
      'transfer_pair',
      'transfer_pair',
    ]);
    const removed = await call('POST', '/bookings/bulk', { action: 'delete', ids: legs });
    expect(removed.body).toMatchObject({ changed: legs, skipped: [], transferPairs: 1 });
    expect((await call('GET', '/bookings')).body['total']).toBe(0);
  });
});

describe('payees', () => {
  it('sets, clears and undoes the default category that capture pre-fills', async () => {
    const id = (await call('POST', '/payees', { name: 'Markt' })).body['payee'].id;
    const set = await call('PATCH', `/payees/${id}`, { defaultCategoryId: 'essen' });
    expect(set.body['payee'].defaultCategoryId).toBe('essen');
    const listed = (await call('GET', '/payees')).body['payees'] as Array<{
      id: string;
      defaultCategoryId: string | null;
    }>;
    expect(listed.find((p) => p.id === id)?.defaultCategoryId).toBe('essen');
    await call('POST', '/undo', { groupId: set.body['groupId'] });
    const after = (await call('GET', '/payees')).body['payees'] as typeof listed;
    expect(after.find((p) => p.id === id)?.defaultCategoryId).toBeNull();
    expect((await call('PATCH', `/payees/${id}`, {})).status).toBe(400);
    expect((await call('PATCH', `/payees/${id}`, { defaultCategoryId: 'nope' })).status).toBe(422);
  });

  it('creates, renames and merges, undoable', async () => {
    const created = await call('POST', '/payees', { name: 'Bäckerei' });
    expect(created.status).toBe(201);
    expect((await call('POST', '/payees', { name: 'bäckerei' })).status).toBe(409);
    const id = created.body['payee'].id;
    expect(
      (await call('PATCH', `/payees/${id}`, { name: 'Bäcker Huber' })).body['payee'].name,
    ).toBe('Bäcker Huber');
    const a = await newAccount();
    await newBooking(a.id, { payeeId: id });
    const merged = await call('POST', '/payees/merge', { sourceIds: [id], targetId: 'p1' });
    expect(merged.body['moved']).toBe(1);
    const names = (await call('GET', '/payees')).body['payees'] as Array<{
      id: string;
      bookingCount: number;
    }>;
    expect(names.find((p) => p.id === 'p1')?.bookingCount).toBe(1);
    expect(names.some((p) => p.id === id)).toBe(false);
    await call('POST', '/undo', { groupId: merged.body['groupId'] });
    // A reconciled booking keeps its payee unless the merge is unlocked.
    const locked = await newBooking(a.id, { payeeId: id, date: '2026-01-10' });
    await call('POST', `/accounts/${a.id}/reconciliation`, {
      date: '2026-01-31',
      statementBalanceCents: 99_000,
    });
    const partial = await call('POST', '/payees/merge', { sourceIds: [id], targetId: 'p1' });
    expect(partial.body).toMatchObject({ moved: 1, skipped: 1, keptSourceIds: [id] });
    expect((await call('GET', `/bookings/${locked.id}`)).body['booking'].payeeId).toBe(id);
    const all = await call('POST', '/payees/merge', {
      sourceIds: [id],
      targetId: 'p1',
      unlockReconciled: true,
    });
    expect(all.body).toMatchObject({ moved: 1, skipped: 0, keptSourceIds: [] });
    await call('POST', '/undo', { groupId: all.body['groupId'] });
    await call('POST', '/undo', { groupId: partial.body['groupId'] });
    expect(
      ((await call('GET', '/payees')).body['payees'] as Array<{ id: string }>).some(
        (p) => p.id === id,
      ),
    ).toBe(true);
    expect((await call('PATCH', '/payees/payee-reconciliation', { name: 'x' })).status).toBe(409);
  });

  it('serves the pick lists', async () => {
    const lookups = (await call('GET', '/lookups')).body;
    expect(lookups['categories'].map((c: { id: string }) => c.id).sort()).toEqual([
      'auslagen',
      'essen',
      'miete',
    ]);
    expect(lookups['categories'].every((c: object) => 'icon' in c)).toBe(true);
    expect(lookups['groups']).toEqual([{ id: 'g', name: 'Fixkosten', sortOrder: 0 }]);
    expect(lookups['incomeTypes'].length).toBeGreaterThan(0);
  });
});

describe('Kontostand prüfen', () => {
  const setup = async () => {
    const a = await newAccount();
    await newBooking(a.id, { date: '2026-03-01', amountCents: 20_000, categoryId: null });
    const spent = await newBooking(a.id, { date: '2026-03-15', amountCents: -3000, payeeId: 'p1' });
    return { a, spent };
  };

  it('previews a duplicate and reconciles after removing it', async () => {
    const { a, spent } = await setup();
    const twin = await newBooking(a.id, { date: '2026-03-15', amountCents: -3000, payeeId: 'p1' });
    // This scenario has an older booking; equal millisecond timestamps are tied by id.
    db.update(schema.booking)
      .set({ createdAt: '2026-03-31T12:00:00.000Z' })
      .where(eq(schema.booking.id, spent.id))
      .run();
    db.update(schema.booking)
      .set({ createdAt: '2026-03-31T12:00:00.001Z' })
      .where(eq(schema.booking.id, twin.id))
      .run();
    const preview = (
      await call('POST', `/accounts/${a.id}/reconciliation/preview`, {
        date: TODAY,
        statementBalanceCents: 117_000,
      })
    ).body['preview'];
    expect(preview).toMatchObject({ differenceCents: 3000, missing: null });
    expect(preview.duplicates[0]).toMatchObject({
      removeId: twin.id,
      keepId: spent.id,
      explainsDifference: true,
    });
    const refused = await call('POST', `/accounts/${a.id}/reconciliation`, {
      date: TODAY,
      statementBalanceCents: 117_000,
    });
    expect(refused).toMatchObject({ status: 409, body: { error: 'conflict' } });
    const done = await call('POST', `/accounts/${a.id}/reconciliation`, {
      date: TODAY,
      statementBalanceCents: 117_000,
      removeBookingIds: [twin.id],
    });
    expect(done.body['result']).toMatchObject({
      differenceCents: 0,
      adjustmentBookingId: null,
      reconciledCount: 2,
    });
    expect(done.body['account']).toMatchObject({ lastReconciledOn: TODAY, balanceCents: 117_000 });
    const history = (await call('GET', `/accounts/${a.id}/reconciliations`)).body[
      'reconciliations'
    ];
    expect(history).toEqual([
      expect.objectContaining({ statementBalanceCents: 117_000, clearedBalanceCents: 117_000 }),
    ]);
  });

  it('books the Ausgleich and undoes the whole check', async () => {
    const { a } = await setup();
    const done = await call('POST', `/accounts/${a.id}/reconciliation`, {
      date: TODAY,
      statementBalanceCents: 116_000,
      adjust: true,
      note: 'März',
    });
    const result = done.body['result'];
    expect(result).toMatchObject({ differenceCents: -1000 });
    const adjustment = (await call('GET', `/bookings/${result.adjustmentBookingId}`)).body[
      'booking'
    ];
    expect(adjustment).toMatchObject({
      date: TODAY,
      splits: [expect.objectContaining({ categoryId: null })],
      amountCents: -1000,
      status: 'reconciled',
      payeeName: 'Korrektur Kontoprüfung',
    });
    await call('POST', '/undo', { groupId: result.groupId });
    expect((await call('GET', `/bookings/${result.adjustmentBookingId}`)).status).toBe(404);
    expect((await call('GET', `/accounts/${a.id}`)).body['account']).toMatchObject({
      lastReconciledOn: null,
      balanceCents: 117_000,
    });
  });

  it('refuses a check day after today', async () => {
    const { a } = await setup();
    const later = await newBooking(a.id, { date: '2026-04-02', amountCents: -500 });
    for (const path of ['reconciliation/preview', 'reconciliation']) {
      const res = await call('POST', `/accounts/${a.id}/${path}`, {
        date: '2026-04-02',
        statementBalanceCents: 116_500,
      });
      expect(res, path).toMatchObject({ status: 422, body: { error: 'invariant' } });
    }
    expect((await call('GET', `/bookings/${later.id}`)).body['booking'].status).toBe('confirmed');
  });

  it('books a dated categorized adjustment, excludes it from inbox and undoes/redoes it', async () => {
    const a = await newAccount();
    const done = await call('POST', `/accounts/${a.id}/reconciliation`, {
      date: TODAY,
      statementBalanceCents: 99_000,
      adjust: true,
      adjustDate: '2026-03-12',
      categoryId: 'essen',
    });
    expect(done.status).toBe(201);
    const result = done.body['result'];
    const read = async () =>
      (await call('GET', `/bookings/${result.adjustmentBookingId}`)).body['booking'];
    expect(await read()).toMatchObject({
      date: '2026-03-12',
      amountCents: -1000,
      status: 'reconciled',
      splits: [expect.objectContaining({ categoryId: 'essen' })],
    });
    expect(JSON.stringify((await call('GET', '/inbox')).body)).not.toContain(
      result.adjustmentBookingId,
    );
    const reverted = await call('POST', '/undo', { groupId: result.groupId });
    expect((await call('GET', `/bookings/${result.adjustmentBookingId}`)).status).toBe(404);
    await call('POST', '/undo', { groupId: reverted.body['groupId'] });
    expect(await read()).toMatchObject({
      date: '2026-03-12',
      splits: [expect.objectContaining({ categoryId: 'essen' })],
    });
  });

  it.each(['2025-12-31', '2026-04-01'])(
    'rejects adjustment date outside the account/statement interval (%s) atomically',
    async (adjustDate) => {
      const a = await newAccount();
      const before = db.select().from(schema.auditLog).all().length;
      const res = await call('POST', `/accounts/${a.id}/reconciliation`, {
        date: TODAY,
        statementBalanceCents: 99_000,
        adjust: true,
        adjustDate,
        categoryId: 'essen',
      });
      expect(res.status).toBe(422);
      expect(db.select().from(schema.booking).all()).toEqual([]);
      expect(db.select().from(schema.auditLog).all()).toHaveLength(before);
    },
  );

  it('rejects an unknown adjustment category without a booking or audit', async () => {
    const a = await newAccount();
    const before = db.select().from(schema.auditLog).all().length;
    const res = await call('POST', `/accounts/${a.id}/reconciliation`, {
      date: TODAY,
      statementBalanceCents: 99_000,
      adjust: true,
      categoryId: 'unknown',
    });
    expect(res.status).toBe(422);
    expect(db.select().from(schema.booking).all()).toEqual([]);
    expect(db.select().from(schema.auditLog).all()).toHaveLength(before);
  });

  describe('adjustment inside an already reconciled period', () => {
    // Opening 0; +1000 EUR on 02-01; check 02-28; +50 EUR on 03-10; check 03-31 shows 10 EUR less.
    const scenario = async () => {
      const a = await newAccount({ openingBalanceCents: 0 });
      await newBooking(a.id, { date: '2026-02-01', amountCents: 100_000, categoryId: null });
      const first = await call('POST', `/accounts/${a.id}/reconciliation`, {
        date: '2026-02-28',
        statementBalanceCents: 100_000,
      });
      expect(first.status, JSON.stringify(first.body)).toBe(201);
      await newBooking(a.id, { date: '2026-03-10', amountCents: 5000, categoryId: null });
      return a;
    };
    const body = {
      date: '2026-03-31',
      statementBalanceCents: 104_000,
      adjust: true,
      adjustDate: '2026-02-12',
    };

    it('refuses a back-dated adjustment with reconciled_locked and writes nothing', async () => {
      const a = await scenario();
      const bookings = db.select().from(schema.booking).all().length;
      const audit = db.select().from(schema.auditLog).all().length;
      const res = await call('POST', `/accounts/${a.id}/reconciliation`, body);
      expect(res).toMatchObject({ status: 409, body: { error: 'reconciled_locked' } });
      expect(db.select().from(schema.booking).all()).toHaveLength(bookings);
      expect(db.select().from(schema.auditLog).all()).toHaveLength(audit);
      // the statement day itself and a later day inside the open period stay possible
      const open = await call('POST', `/accounts/${a.id}/reconciliation`, {
        ...body,
        adjustDate: '2026-03-01',
      });
      expect(open.status, JSON.stringify(open.body)).toBe(201);
    });

    it('allows it with unlockReconciled in one audit group and undoes it', async () => {
      const a = await scenario();
      const audit = db.select().from(schema.auditLog).all().length;
      const res = await call('POST', `/accounts/${a.id}/reconciliation`, {
        ...body,
        unlockReconciled: true,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const result = res.body['result'];
      const added = db.select().from(schema.auditLog).all().slice(audit);
      expect(added.length).toBeGreaterThan(0);
      expect(new Set(added.map((r) => r.groupId))).toEqual(new Set([result.groupId]));
      const read = () => call('GET', `/bookings/${result.adjustmentBookingId}`);
      expect((await read()).body['booking']).toMatchObject({
        date: '2026-02-12',
        amountCents: -1000,
      });
      await call('POST', '/undo', { groupId: result.groupId });
      expect((await read()).status).toBe(404);
      const history = (await call('GET', `/accounts/${a.id}/reconciliations`)).body[
        'reconciliations'
      ];
      expect(history).toHaveLength(1);
    });

    it('rejects a non-boolean unlockReconciled', async () => {
      const a = await scenario();
      const res = await call('POST', `/accounts/${a.id}/reconciliation`, {
        ...body,
        unlockReconciled: 'yes',
      });
      expect(res.status).toBe(400);
    });
  });

  it.each(['advance', 'income', 'card_payment', 'debt', 'invest'] as const)(
    'rejects a %s category for the adjustment without a booking or audit',
    async (kind) => {
      const a = await newAccount();
      db.update(schema.category)
        .set({
          kind,
          class: ['advance', 'income', 'card_payment'].includes(kind) ? null : 'need',
          cardAccountId: kind === 'card_payment' ? a.id : null,
        })
        .where(eq(schema.category.id, 'miete'))
        .run();
      const before = db.select().from(schema.auditLog).all().length;
      const res = await call('POST', `/accounts/${a.id}/reconciliation`, {
        date: TODAY,
        statementBalanceCents: 99_000,
        adjust: true,
        categoryId: 'miete',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(db.select().from(schema.booking).all()).toEqual([]);
      expect(db.select().from(schema.auditLog).all()).toHaveLength(before);
    },
  );

  it.each(['fixed', 'periodic', 'variable', 'project', 'saving'] as const)(
    'accepts a %s category for the adjustment, positive and negative',
    async (kind) => {
      db.update(schema.category).set({ kind }).where(eq(schema.category.id, 'miete')).run();
      for (const statementBalanceCents of [99_000, 101_000]) {
        const a = await newAccount();
        const res = await call('POST', `/accounts/${a.id}/reconciliation`, {
          date: TODAY,
          statementBalanceCents,
          adjust: true,
          categoryId: 'miete',
        });
        expect(res.status, JSON.stringify(res.body)).toBe(201);
      }
    },
  );

  it('answers 404 for unknown accounts and 400 for bad input', async () => {
    expect(
      (
        await call('POST', '/accounts/none/reconciliation/preview', {
          date: TODAY,
          statementBalanceCents: 0,
        })
      ).status,
    ).toBe(404);
    const a = await newAccount();
    expect(
      (
        await call('POST', `/accounts/${a.id}/reconciliation/preview`, {
          date: TODAY,
          statementBalanceCents: 1.5,
        })
      ).status,
    ).toBe(400);
  });
});

describe('protocol', () => {
  it('refuses broken JSON and unknown routes', async () => {
    const res = await app.request('/api/accounts', {
      method: 'POST',
      body: '{nope',
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(400);
    expect((await call('GET', '/accounts/none')).status).toBe(404);
    expect((await call('GET', '/nope')).status).toBe(404);
  });
});

describe('payee defaults are validated before anything is written', () => {
  it('refuses an income or deleted category and keeps the name', async () => {
    categories.create(
      db,
      { id: 'lohn', name: 'Lohn', groupId: 'g', class: null, kind: 'income' },
      { actor: 'tester' },
    );
    categories.create(
      db,
      { id: 'alt', name: 'Alt', groupId: 'g', class: 'need' },
      { actor: 'tester' },
    );
    db.update(schema.category)
      .set({ deletedAt: '2026-01-01T00:00:00Z' })
      .where(eq(schema.category.id, 'alt'))
      .run();
    const id = (await call('POST', '/payees', { name: 'Markt' })).body['payee'].id;
    for (const defaultCategoryId of ['lohn', 'alt']) {
      const res = await call('PATCH', `/payees/${id}`, { name: 'Markt neu', defaultCategoryId });
      expect(res.status).toBe(422);
    }
    const row = ((await call('GET', '/payees')).body['payees'] as Array<Record<string, any>>).find(
      (p) => p['id'] === id,
    );
    expect(row).toMatchObject({ name: 'Markt', defaultCategoryId: null });
    const both = await call('PATCH', `/payees/${id}`, {
      name: 'Markt neu',
      defaultCategoryId: 'essen',
    });
    expect(both.body['payee']).toMatchObject({ name: 'Markt neu', defaultCategoryId: 'essen' });
  });
});

describe('Auslagen is created on the first contact share', () => {
  it('creates it once, inside the booking group, and undo takes it away again', async () => {
    categories.create(db, { id: 'x', name: 'X', groupId: 'g', class: 'need' }, { actor: 'tester' });
    db.update(schema.category)
      .set({ deletedAt: '2026-01-01T00:00:00Z' })
      .where(eq(schema.category.id, 'auslagen'))
      .run();
    createEntity(db, schema.contact, { id: 'anna', name: 'Anna' }, { actor: 'tester' });
    const a = await newAccount();
    const first = await newBooking(a.id, {
      categoryId: null,
      splits: [{ categoryId: null, amountCents: -1000, contactId: 'anna' }],
    });
    const advance = () =>
      db
        .select()
        .from(schema.category)
        .where(eq(schema.category.kind, 'advance'))
        .all()
        .filter((c) => !c.deletedAt);
    expect(advance()).toHaveLength(1);
    expect(advance()[0]).toMatchObject({ name: 'Auslagen', stage: 2 });
    expect(first.bookings[0]?.['splits'][0]).toMatchObject({
      categoryId: advance()[0]?.id,
      contactId: 'anna',
    });
    const second = await newBooking(a.id, {
      amountCents: -500,
      categoryId: null,
      splits: [{ categoryId: null, amountCents: -500, contactId: 'anna' }],
    });
    expect(advance()).toHaveLength(1);
    expect((await call('POST', '/undo', { groupId: first.groupId })).status).toBe(422);
    expect(advance()).toHaveLength(1);
    expect((await call('POST', '/undo', { groupId: second.groupId })).status).toBe(200);
    expect((await call('POST', '/undo', { groupId: first.groupId })).status).toBe(200);
    expect(advance()).toHaveLength(0);
  });
});
