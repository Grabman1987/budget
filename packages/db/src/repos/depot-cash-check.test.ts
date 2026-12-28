import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestDatabase, type OpenedDatabase } from '../client';
import { accounts, createSecurity } from './index';
import { createTransfer } from './bookings';
import { previewReconciliation } from './reconciliation';
import { seedBasics, testCtx } from './test-helpers';
import { createTrade } from './trades';

// Synthetic data only. The capture form sends new transfers as `pending`; the settlement booking of
// a trade is `confirmed` at once. No bank feed ever confirms a transfer inside one platform.
let opened: OpenedDatabase;
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db); // 'giro' (EUR)
  accounts.create(
    opened.db,
    {
      id: 'depot',
      name: 'Synthetic depot',
      type: 'brokerage',
      role: 'investment',
      onBudget: false,
      openingDate: '2026-09-01',
      referenceAccountId: 'giro',
    },
    testCtx,
  );
  createSecurity(opened.db, { id: 'fund', name: 'Synthetic Fund', kind: 'etf' }, testCtx);
});
afterEach(() => opened.close());

const trade = (kind: 'buy' | 'sell', amountCents: number, feeCents: number) =>
  createTrade(
    opened.db,
    {
      securityId: 'fund',
      accountId: 'depot',
      date: '2026-09-10',
      kind,
      unitsE8: kind === 'buy' ? 100_000_000 : -100_000_000,
      amountCents,
      feeCents,
    },
    testCtx,
  );
const transfer = (fromAccountId: string, toAccountId: string, amountCents: number) =>
  createTransfer(
    opened.db,
    { fromAccountId, toAccountId, date: '2026-09-10', amountCents, status: 'pending' },
    testCtx,
    { manualCashBank: {} },
  );
const check = () =>
  previewReconciliation(opened.db, {
    accountId: 'depot',
    date: '2026-09-10',
    statementBalanceCents: 0,
    today: '2026-09-10',
  });

it('shows no depot cash after a buy with fee paid from the settlement account', () => {
  transfer('giro', 'depot', 10_100);
  trade('buy', 10_000, 100);
  expect(check()).toMatchObject({ bookedBalanceCents: 0, pendingCents: 0 });
});

it('shows no depot cash after a sale with fee moved to the settlement account', () => {
  transfer('giro', 'depot', 10_000);
  trade('buy', 10_000, 0);
  trade('sell', 12_000, 100);
  transfer('depot', 'giro', 11_900);
  expect(check()).toMatchObject({ bookedBalanceCents: 0, pendingCents: 0 });
});
