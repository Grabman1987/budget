import { overviewMonthlyFigures } from '@budget/domain';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestDatabase } from '../client';
import { account, booking, bookingSplit, fxRate, INCOME_TYPES, transfer } from '../schema';
import { assetsDebtsBridge } from './assets-debts-history';
import { overviewData } from './report-ledger';
import { runWithRequestMemo } from './request-memo';
import { seedBasics } from './test-helpers';

let opened: ReturnType<typeof createTestDatabase>;
beforeEach(() => {
  opened = createTestDatabase();
});
afterEach(() => opened.close());

it('uses shared income less consumption excluding only the principal split', () => {
  const { db } = opened;
  seedBasics(db);
  const date = '2026-01-15';
  db.insert(account)
    .values({
      id: 'loan',
      name: 'Kredit A',
      type: 'loan',
      role: 'debt',
      onBudget: false,
      openingDate: '2025-01-01',
      openingBalanceCents: -10000,
    })
    .run();
  db.insert(transfer).values({ id: 'repayment' }).run();
  db.insert(booking)
    .values([
      { id: 'pay', accountId: 'giro', date, amountCents: 5000 },
      { id: 'payment', accountId: 'giro', date, amountCents: -1100 },
      { id: 'principal', accountId: 'loan', date, amountCents: 1000, transferId: 'repayment' },
    ])
    .run();
  db.insert(bookingSplit)
    .values([
      { id: 'a', bookingId: 'pay', incomeTypeId: INCOME_TYPES.salary.id, amountCents: 5000 },
      { id: 'b', bookingId: 'payment', categoryId: 'essen', amountCents: -100 },
      {
        id: 'c',
        bookingId: 'payment',
        categoryId: 'miete',
        transferId: 'repayment',
        amountCents: -1000,
      },
      { id: 'd', bookingId: 'principal', amountCents: 1000 },
    ])
    .run();
  runWithRequestMemo(() => {
    const figures = overviewMonthlyFigures(overviewData(db)).get('2026-01')!;
    expect(figures.consumptionCents).toBe(1100);
    const bridge = assetsDebtsBridge(db, '2026-01-31', '2026-01..2026-01')!;
    expect(bridge.rows.saved.cents).toBe(4900);
    expect(bridge.rows.saved.cents).toBe(figures.incomeCents - (figures.consumptionCents - 1000));
  });
});

it.each([false, true])('returns a gap for missing USD FX even with a later rate (%s)', (later) => {
  const { db } = opened;
  db.insert(account)
    .values([
      {
        id: 'cash',
        name: 'Giro A',
        type: 'checking',
        role: 'budget',
        onBudget: true,
        openingDate: '2025-12-01',
      },
      {
        id: 'foreign',
        name: 'Konto B',
        type: 'checking',
        role: 'reserve',
        onBudget: false,
        currency: 'USD',
        openingDate: '2026-01-10',
        openingBalanceCents: 1000,
      },
    ])
    .run();
  if (later)
    db.insert(fxRate)
      .values({ currency: 'USD', date: '2026-01-20', rateMicro: 900000, source: 'ecb' })
      .run();
  expect(assetsDebtsBridge(db, '2026-01-31', 'Alles')).toBeNull();
});
