import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type OpenedDatabase } from '../client';
import { auditLog, INCOME_TYPES } from '../schema';
import {
  accounts,
  createBooking,
  createSecurity,
  createTrade,
  distributionProposals,
  queryBookings,
  readInbox,
  readInboxCount,
  readInboxWarnFacts,
  type TradeInput,
} from './index';
import { prepareMonthCloseSource } from './month-close-read';
import { seedBasics, testCtx } from './test-helpers';

// Synthetic data only.
const DAY = '2026-10-25';
const UNIT = 100_000_000;
let opened: OpenedDatabase;
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
  for (const id of ['depot', 'other'])
    accounts.create(
      opened.db,
      {
        id,
        name: `Depot ${id}`,
        type: 'brokerage',
        role: 'investment',
        onBudget: false,
        openingDate: '2026-01-01',
        ...(id === 'depot' ? { referenceAccountId: 'giro' } : {}),
      },
      testCtx,
    );
  for (const id of ['fund', 'share'])
    createSecurity(opened.db, { id, name: `Muster ${id}`, kind: 'etf' }, testCtx);
  createSecurity(opened.db, { id: 'coin', name: 'Muster coin', kind: 'crypto' }, testCtx);
});
afterEach(() => opened.close());

const trade = (input: Partial<TradeInput>) =>
  createTrade(
    opened.db,
    {
      securityId: 'fund',
      accountId: 'depot',
      date: '2026-01-05',
      kind: 'buy',
      unitsE8: UNIT,
      amountCents: 10_000,
      ...input,
    },
    testCtx,
  );
const pays = (securityId = 'fund', days = ['2026-01-15', '2026-04-14', '2026-07-16']) => {
  trade({ securityId });
  for (const date of days)
    trade({ securityId, date, kind: 'dividend', unitsE8: 0, amountCents: 300 });
};
const income = (accountId: string, date: string, incomeTypeId: string = INCOME_TYPES.capital.id) =>
  createBooking(
    opened.db,
    { accountId, date, amountCents: 300, splits: [{ amountCents: 300, incomeTypeId }] },
    testCtx,
  );
const due = (today = DAY) => distributionProposals(opened.db, today).map((p) => p.securityId);

describe('expected distributions (F26)', () => {
  it('suggests one in Prüfen, counts it and writes nothing', () => {
    pays();
    const before = opened.db.select().from(auditLog).all().length;
    expect(distributionProposals(opened.db, DAY)).toEqual([
      {
        type: 'distribution',
        id: 'distribution:depot:fund:2026-10-16',
        kind: 'revision',
        urgent: false,
        securityId: 'fund',
        securityName: 'Muster fund',
        accountId: 'depot',
        accountName: 'Depot depot',
        date: '2026-10-16',
        lastDate: '2026-07-16',
        months: 3,
      },
    ]);
    const inbox = readInbox(opened.db, DAY);
    expect(inbox.entries.filter((entry) => entry.type === 'distribution')).toHaveLength(1);
    expect(readInboxCount(opened.db, DAY).count).toBe(inbox.count);
    // A guess never holds a month open.
    expect(prepareMonthCloseSource(opened.db, '2026-10', DAY).inbox).toEqual([]);
    expect(opened.db.select().from(auditLog).all()).toHaveLength(before);
    expect(due('2026-10-20')).toEqual([]);
    expect(due('2026-12-01')).toEqual([]);
  });

  it('stays silent for crypto, a sold position and a closed depot', () => {
    pays('coin');
    pays('share');
    trade({ securityId: 'share', date: '2026-08-01', kind: 'sell', unitsE8: -UNIT });
    expect(due()).toEqual([]);
    pays('fund');
    expect(due()).toEqual(['fund']);
    accounts.update(opened.db, 'depot', { closedAt: '2026-10-20' }, testCtx);
    expect(due()).toEqual([]);
  });

  it('disappears once the distribution is recorded, in this or another depot', () => {
    pays();
    trade({ accountId: 'other', date: '2026-10-18', kind: 'dividend', unitsE8: 0, amountCents: 1 });
    expect(due()).toEqual([]);
  });

  it.each(['depot', 'giro'])('disappears with capital income on %s near the day', (accountId) => {
    pays();
    income(accountId, '2026-10-18', INCOME_TYPES.other.id);
    income(accountId, '2026-09-20');
    expect(due()).toEqual(['fund']);
    income(accountId, '2026-10-18');
    expect(due()).toEqual([]);
  });

  it('is not settled by the recorded distribution of another security', () => {
    pays();
    pays('share');
    trade({
      securityId: 'share',
      date: '2026-10-16',
      kind: 'dividend',
      unitsE8: 0,
      amountCents: 300,
    });
    expect(due()).toEqual(['fund']);
  });
});

it('counts no missing category outside the budget: Prüfen, warning and filter (F26)', () => {
  const book = (accountId: string) =>
    createBooking(
      opened.db,
      { accountId, date: '2026-10-20', amountCents: -500, splits: [{ amountCents: -500 }] },
      testCtx,
    );
  book('depot');
  book('usd');
  const missing = () => ({
    tasks: readInbox(opened.db, DAY).entries.filter((entry) => entry.type === 'booking').length,
    cents: readInboxWarnFacts(opened.db, DAY).openUncategorizedCents,
    filter: queryBookings(opened.db, { categoryId: 'none' }).total,
  });
  expect(missing()).toEqual({ tasks: 0, cents: 0, filter: 0 });
  book('giro');
  expect(missing()).toEqual({ tasks: 1, cents: -500, filter: 1 });
});
