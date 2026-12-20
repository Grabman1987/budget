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

it('explains all five classes, including a transfer across the closing date (#1489)', () => {
  const { db, sqlite } = opened;
  seedBasics(db);
  sqlite.exec(`
    INSERT INTO account (id,name,type,role,on_budget,opening_date,opening_balance_cents) VALUES
      ('old','Kredit A','loan','debt',0,'2025-01-01',-8000),
      ('new','Kredit B','loan','debt',0,'2026-01-10',0),
      ('reserve','Reserve A','checking','reserve',0,'2025-01-01',1000);
    INSERT INTO transfer (id) VALUES ('crossing');
    INSERT INTO booking (id,account_id,date,amount_cents,payee_id,transfer_id) VALUES
      ('close','old','2026-01-10',8000,'payee-reconciliation',NULL),
      ('draw','new','2026-01-10',-8000,NULL,NULL),
      ('mixed','giro','2026-01-11',-450,NULL,NULL),
      ('returned','giro','2026-01-12',100,NULL,NULL),
      ('refund','giro','2026-01-13',50,NULL,NULL),
      ('fee','reserve','2026-01-14',-75,NULL,NULL),
      ('out','giro','2026-01-31',-200,NULL,'crossing'),
      ('in','reserve','2026-02-01',200,NULL,'crossing');
    INSERT INTO booking_split (id,booking_id,amount_cents,category_id,contact_id,income_type_id) VALUES
      ('close','close',8000,NULL,NULL,NULL),('draw','draw',-8000,NULL,NULL,NULL),
      ('own','mixed',-150,'essen',NULL,NULL),('share','mixed',-300,'auslagen','k1',NULL),
      ('returned','returned',100,'auslagen','k1',NULL),
      ('refund','refund',50,NULL,NULL,'income-refund'),('fee','fee',-75,'essen',NULL,NULL),
      ('out','out',-200,NULL,NULL,NULL),('in','in',200,NULL,NULL,NULL);
  `);
  const { rows } = assetsDebtsBridge(db, '2026-02-28', '2026-01..2026-01')!;
  expect(rows.refinancing).toEqual({ cents: 0, count: 2 });
  expect(rows.corrections.count).toBe(0);
  expect(rows.contacts).toEqual({ cents: -200, count: 2 });
  expect(rows.saved.cents).toBe(-150);
  expect(rows.otherIncome.cents).toBe(50);
  expect(rows.consumption.cents).toBe(-75);
  expect(rows.transfers.count).toBe(0);
  expect(rows.difference).toEqual({ cents: 0, count: 0 });
  expect(rows.delta.cents).toBe(-375);
  const receipt = assetsDebtsBridge(db, '2026-02-28', '2026-02..2026-02')!.rows;
  expect([receipt.delta.cents, receipt.transfers.count, receipt.difference.count]).toEqual([
    0, 0, 0,
  ]);
  expect(rows.loans.cents + rows.short.cents + rows.assets.cents).toBe(
    rows.end.cents - rows.start.cents,
  );
  expect(assetsDebtsBridge(db, '2026-02-28', '2026-01..2026-02')!.rows.transfers.count).toBe(0);
});
