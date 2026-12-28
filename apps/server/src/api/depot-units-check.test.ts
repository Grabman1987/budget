import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  accounts,
  createSecurity,
  createTestDatabase,
  createTrade,
  type OpenedDatabase,
} from '@budget/db';
import { seedBasics, testCtx } from '../../../../packages/db/src/repos/test-helpers';
import { createLedgerApi } from './index';

// Synthetic data only.
const TODAY = '2026-10-01';
let opened: OpenedDatabase;
let app: ReturnType<typeof createLedgerApi>;
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
  accounts.create(
    opened.db,
    {
      id: 'depot',
      name: 'Depot Muster',
      type: 'brokerage',
      role: 'investment',
      onBudget: false,
      openingDate: '2026-09-01',
      referenceAccountId: 'giro',
    },
    testCtx,
  );
  createSecurity(opened.db, { id: 'fund', name: 'Fonds Muster', kind: 'etf' }, testCtx);
  buy('2026-09-10', 150_000_000);
  app = createLedgerApi({
    db: opened.db,
    today: () => TODAY,
    stepUp: async (_c, next) => next(),
  });
});
afterEach(() => opened.close());

const buy = (date: string, unitsE8: number) =>
  createTrade(
    opened.db,
    { securityId: 'fund', accountId: 'depot', date, kind: 'buy', unitsE8, amountCents: 1000 },
    testCtx,
  );
async function request<T>(path: string, body?: unknown, status = 200): Promise<T> {
  const response = await app.request(path, {
    method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  expect(response.status, await response.clone().text()).toBe(status);
  return response.json() as Promise<T>;
}
const check = (unitsE8: number, status: number, date = TODAY) =>
  request<{ message?: string; result?: { groupId: string } }>(
    '/accounts/depot/reconciliation/units',
    { date, units: [{ securityId: 'fund', unitsE8 }] },
    status,
  );
const warnings = async () =>
  (
    await request<{ entries: { refType?: string; detail: string; unitsCheck?: true }[] }>(
      '/inbox?segment=aufgaben&taskSource=other',
    )
  ).entries.filter((e) => e.refType === 'account-reconciliation');
const monthClose = () =>
  request<{ accounts: { id: string; done: boolean }[] }>('/month-close/2026-09').then((view) =>
    view.accounts.find((a) => a.id === 'depot'),
  );

it('checks a depot by quantity, closes its month and warns after a backdated trade', async () => {
  const refused = await check(150_000_001, 409);
  expect(refused.message).toContain('Fonds Muster (App 1,5, Anbieter 1,50000001)');
  await check(150_000_000, 409, '2026-09-30');
  await request(
    '/accounts/depot/reconciliation/units',
    { date: TODAY, units: [{ securityId: 'fund', unitsE8: 1.5 }] },
    400,
  );
  await request(
    '/accounts/depot/reconciliation',
    { date: TODAY, statementBalanceCents: -1000 },
    409,
  );
  expect(await monthClose()).toMatchObject({ done: false });

  const { result } = await check(150_000_000, 201);
  expect(await monthClose()).toMatchObject({ done: true });
  expect(await warnings()).toEqual([]);

  buy('2026-09-11', 50_000_000);
  expect(await warnings()).toMatchObject([
    {
      unitsCheck: true,
      detail: expect.stringContaining('Fonds Muster geprüft 1,5 Stück, jetzt 2.'),
    },
  ]);
  await request('/undo', { groupId: result!.groupId });
  expect(await warnings()).toEqual([]);
  expect(await monthClose()).toMatchObject({ done: false });
});

it('books a difference with its reason and checks in one undo (F24)', async () => {
  const send = (adjust: unknown, status: number) =>
    request<{ message?: string; result?: { groupId: string } }>(
      '/accounts/depot/reconciliation/units',
      { date: TODAY, units: [{ securityId: 'fund', unitsE8: 140_000_000, adjust }] },
      status,
    );
  const trades = async () =>
    (await request<{ trades: { kind: string; note: string | null }[] }>('/trades?security=fund'))
      .trades;
  await send({ reason: 'gift', appUnitsE8: 150_000_000 }, 400);
  await send({ reason: 'reward', appUnitsE8: 150_000_000 }, 422);
  const stale = await send({ reason: 'fee', appUnitsE8: 160_000_000 }, 409);
  expect(stale.message).toContain('Es wurde nichts gespeichert');
  expect(await trades()).toHaveLength(1);

  const { result } = await send({ reason: 'fee', appUnitsE8: 150_000_000 }, 201);
  expect(await trades()).toMatchObject([
    { kind: 'buy' },
    {
      kind: 'delivery_out',
      date: TODAY,
      unitsE8: -10_000_000,
      amountCents: 0,
      bookingId: null,
      note: 'Gebühr in Stück',
    },
  ]);
  await request('/undo', { groupId: result!.groupId });
  expect(await trades()).toHaveLength(1);
});
