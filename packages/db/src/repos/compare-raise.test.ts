import { expect, it } from 'vitest';
import { createTestDatabase } from '../client';
import { categoryGroup, INCOME_TYPES, price, security, trade } from '../schema';
import { accounts, categories, createEntity } from './entities';
import { createBooking, createTransfer } from './bookings';
import { compareRaise } from './compare-raise';
import { seedBasics, testCtx as ctx } from './test-helpers';

it('separates booked loan interest, capital and contact contributions from a split salary', () => {
  const opened = createTestDatabase();
  try {
    const { db } = opened;
    seedBasics(db);
    const date = '2026-08-05';
    createEntity(db, categoryGroup, { id: 'bank', name: 'Bank und Gebühren' }, ctx);
    categories.create(
      db,
      { id: 'interest', groupId: 'bank', name: 'Zinsen', class: 'need', kind: 'fixed' },
      ctx,
    );
    accounts.create(
      db,
      {
        id: 'loan',
        name: 'Testkredit',
        role: 'debt',
        type: 'loan',
        onBudget: false,
        openingDate: '2024-01-01',
        openingBalanceCents: -100000,
      },
      ctx,
    );
    createBooking(
      db,
      {
        accountId: 'giro',
        date: '2025-08-05',
        amountCents: 10000,
        splits: [{ amountCents: 10000, incomeTypeId: INCOME_TYPES.salary.id }],
      },
      ctx,
    );
    createBooking(
      db,
      {
        accountId: 'giro',
        date,
        amountCents: 15600,
        splits: [
          { amountCents: 15000, incomeTypeId: INCOME_TYPES.salary.id },
          { amountCents: 500, incomeTypeId: INCOME_TYPES.capital.id },
          { amountCents: 100, incomeTypeId: INCOME_TYPES.contribution.id },
        ],
      },
      ctx,
    );
    createTransfer(
      db,
      { fromAccountId: 'giro', toAccountId: 'loan', date, amountCents: 2000, categoryId: 'miete' },
      ctx,
    );
    createBooking(
      db,
      {
        accountId: 'loan',
        date,
        amountCents: -350,
        splits: [{ amountCents: -350, categoryId: 'interest' }],
      },
      ctx,
    );
    accounts.create(
      db,
      {
        id: 'depot',
        name: 'Testdepot',
        role: 'investment',
        type: 'brokerage',
        onBudget: false,
        openingDate: '2024-01-01',
        referenceAccountId: 'giro',
      },
      ctx,
    );
    createTransfer(
      db,
      { fromAccountId: 'giro', toAccountId: 'depot', date, amountCents: 1000, categoryId: 'reise' },
      ctx,
    );
    createEntity(db, security, { id: 'fund', name: 'Testfonds', kind: 'etf' }, ctx);
    createEntity(
      db,
      trade,
      {
        id: 'buy',
        securityId: 'fund',
        accountId: 'depot',
        date,
        kind: 'buy',
        unitsE8: 100_000_000,
        amountCents: 1000,
      },
      ctx,
    );
    const result = compareRaise(db, '2026-09-10');
    expect(result.income.deltaCents).toBe(5000);
    expect(result.parts.map((p) => p.deltaCents)).toEqual([350, 1650, 1000, 2600, -600]);
    expect(result.parts[1]?.sources.map((s) => s.amountCents)).toEqual([2000, -350]);
    db.insert(price)
      .values({ securityId: 'fund', date: '2026-08-25', priceMicro: 20_000_000, source: 'manual' })
      .run();
    expect(compareRaise(db, '2026-09-10')).toEqual(result);
  } finally {
    opened.close();
  }
});
