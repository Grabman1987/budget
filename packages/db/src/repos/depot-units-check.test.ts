import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { count, eq } from 'drizzle-orm';
import { createTestDatabase, type OpenedDatabase } from '../client';
import {
  accountReconciliation,
  accountReconciliationUnit,
  auditLog,
  booking,
  holding,
} from '../schema';
import {
  accounts,
  accountUnitsAsOf,
  bookedBalance,
  createTrade,
  createTransfer,
  createSecurity,
  deleteTrade,
  listReconciliations,
  portfolioPositions,
  previewMonthCloseReconciliation,
  readInbox,
  readInboxCount,
  reconcileAccount,
  reconcileUnits,
  reconciliationChangesSince,
  rewardTradeInputs,
  undo,
  type TradeInput,
} from './index';
import { seedBasics, testCtx } from './test-helpers';

// Synthetic data only.
const DAY = '2026-09-20';
let opened: OpenedDatabase;
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db); // 'giro' (EUR)
  const depot = {
    type: 'brokerage' as const,
    role: 'investment' as const,
    onBudget: false,
    openingDate: '2026-09-01',
  };
  accounts.create(
    opened.db,
    { id: 'depot', name: 'Depot Muster', referenceAccountId: 'giro', ...depot },
    testCtx,
  );
  accounts.create(opened.db, { id: 'plain', name: 'Depot ohne Verrechnung', ...depot }, testCtx);
  for (const [id, name] of [
    ['fund', 'Fonds Muster'],
    ['share', 'Aktie Muster'],
  ] as const)
    createSecurity(opened.db, { id, name, kind: 'etf' }, testCtx);
});
afterEach(() => opened.close());

const trade = (over: Partial<TradeInput>) =>
  createTrade(
    opened.db,
    {
      securityId: 'fund',
      accountId: 'depot',
      date: '2026-09-10',
      kind: 'buy',
      unitsE8: 100_000_000,
      amountCents: 10_000,
      ...over,
    },
    testCtx,
  );
const check = (units: Record<string, number>, over: { accountId?: string; date?: string } = {}) =>
  reconcileUnits(
    opened.db,
    {
      accountId: 'depot',
      date: DAY,
      today: DAY,
      units: Object.entries(units).map(([securityId, unitsE8]) => ({ securityId, unitsE8 })),
      ...over,
    },
    testCtx,
  );
const written = () => opened.db.select({ n: count() }).from(auditLog).get()!.n;
const refuses = (run: () => unknown, message: RegExp) => {
  const before = written();
  expect(run).toThrow(message);
  expect(written()).toBe(before);
  expect(listReconciliations(opened.db, 'depot')).toEqual([]);
};
const mismatch = (today = DAY) =>
  readInbox(opened.db, today).entries.filter((e) => e.id.startsWith('reconciliation-mismatch:'));
const statusOf = (id: string) =>
  opened.db.select().from(booking).where(eq(booking.id, id)).get()?.status;

describe('depot check by quantity', () => {
  it('stores equal quantities, stamps the confirmed bookings and undoes as one action', () => {
    const buy = trade({ feeCents: 100 });
    trade({ securityId: 'share', unitsE8: 12_345_678 });
    const cash = bookedBalance(opened.db, 'depot', DAY);
    const result = check({ fund: 100_000_000, share: 12_345_678 });
    expect(result).toMatchObject({ reconciledCount: 2, adjustmentBookingId: null });
    expect(statusOf(buy.bookingId!)).toBe('reconciled');
    expect(listReconciliations(opened.db, 'depot')).toMatchObject([
      { kind: 'units', date: DAY, statementBalanceCents: cash, clearedBalanceCents: cash },
    ]);
    const lines = () => opened.db.select().from(accountReconciliationUnit).all();
    expect(lines()).toHaveLength(2);
    expect(lines()).toContainEqual({
      reconciliationId: result.reconciliationId,
      securityId: 'share',
      unitsE8: 12_345_678,
      appUnitsE8: 12_345_678,
    });
    expect(bookedBalance(opened.db, 'depot', DAY)).toBe(cash);
    expect(reconciliationChangesSince(opened.db, result.reconciliationId)).toBeNull();
    const line = opened.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityType, 'account_reconciliation_unit'))
      .get()!;
    expect(() => undo(opened.db, { auditId: line.id }, testCtx)).toThrow(/gesamte Aktion/);

    const undone = undo(opened.db, { groupId: result.groupId }, testCtx);
    expect(statusOf(buy.bookingId!)).toBe('confirmed');
    expect(listReconciliations(opened.db, 'depot')).toEqual([]);
    expect(lines()).toEqual([]);
    undo(opened.db, { groupId: undone.groupId }, testCtx);
    expect(listReconciliations(opened.db, 'depot')).toHaveLength(1);
    expect(lines()).toHaveLength(2);
    expect(mismatch()).toEqual([]);
  });

  it('refuses a difference, a missing asset on either side and a doubled line', () => {
    trade({});
    refuses(() => check({ fund: 100_000_001 }), /Fonds Muster \(App 1, Anbieter 1,00000001\)/);
    refuses(
      () => check({ fund: 100_000_000, share: 5 }),
      /Aktie Muster \(App 0, Anbieter 0,00000005\)/,
    );
    refuses(() => check({ fund: 100_000_000, gone: 5 }), /Unbekannter Wert/);
    refuses(() => check({}), /Fonds Muster \(App 1, Anbieter 0\)/);
    const units = [1, 2].map(() => ({ securityId: 'fund', unitsE8: 100_000_000 }));
    refuses(
      () =>
        reconcileUnits(opened.db, { accountId: 'depot', date: DAY, today: DAY, units }, testCtx),
      /doppelt/,
    );
    refuses(() => check({ fund: 100_000_000 }, { date: '2026-09-19' }), /Tag hat gewechselt/);
  });

  it('leaves a sold position out', () => {
    trade({});
    trade({
      kind: 'sell',
      unitsE8: -100_000_000,
      amountCents: 12_000,
      feeCents: 100,
      taxCents: 55,
    });
    refuses(() => check({ fund: 0 }), /Fonds Muster/);
    expect(check({}).reconciledCount).toBe(2);
  });

  it('counts deliveries, dividends and fees like the holdings table', () => {
    const agree = () => {
      const shown = portfolioPositions(opened.db, DAY).positions.flatMap((p) =>
        p.accounts
          .filter((a) => a.accountId === 'depot')
          .map((a) => [p.securityId, a.unitsE8] as const),
      );
      const own = accountUnitsAsOf(opened.db, 'depot', DAY);
      expect(own).toEqual(new Map(shown));
      return own.get('fund');
    };
    opened.db
      .insert(holding)
      .values({
        id: 'h',
        securityId: 'fund',
        accountId: 'depot',
        asOf: '2026-09-05',
        unitsE8: 50,
      })
      .run();
    trade({ date: '2026-09-04' }); // covered by the snapshot
    trade({ feeCents: 100 });
    expect(agree()).toBe(100_000_050);
    trade({ kind: 'delivery_in', unitsE8: 7, amountCents: 0 });
    trade({ kind: 'delivery_out', unitsE8: -3, amountCents: 0 });
    trade({ kind: 'dividend', unitsE8: 0, amountCents: 500, taxCents: 100 });
    expect(agree()).toBe(100_000_054);
    for (const input of rewardTradeInputs({
      securityId: 'fund',
      accountId: 'depot',
      date: '2026-09-12',
      kind: 'buy',
      unitsE8: 11,
      amountCents: 20,
      importKey: 'reward',
    }))
      trade(input);
    trade({ kind: 'sell', unitsE8: -100_000_000, feeCents: 100, taxCents: 55 });
    trade({ securityId: 'share', date: '2026-09-21' }); // later than the day
    expect(agree()).toBe(65);
    check({ fund: 65 });
    expect(mismatch()).toEqual([]);
  });

  it('warns once per depot after a backdated trade and clears again', () => {
    const { reconciliationId } = (trade({}), check({ fund: 100_000_000 }));
    // Later trades and cash moves are no contradiction.
    trade({ date: '2026-09-21' });
    createTransfer(
      opened.db,
      { fromAccountId: 'giro', toAccountId: 'depot', date: '2026-09-10', amountCents: 500 },
      testCtx,
    );
    expect(mismatch('2026-09-22')).toEqual([]);
    const quiet = readInboxCount(opened.db, DAY).count;
    const late = trade({ unitsE8: 50_000_000 });
    trade({ securityId: 'share', unitsE8: 200_000_000 });
    expect(mismatch()).toMatchObject([
      {
        id: `reconciliation-mismatch:${reconciliationId}`,
        title: 'Kontoprüfung stimmt nicht mehr · Depot Muster',
        refId: 'depot',
        urgent: true,
        unitsCheck: true,
        detail: expect.stringMatching(
          /Bestand vom 20\.09\.2026: Aktie Muster geprüft 0 Stück, jetzt 2; Fonds Muster geprüft 1 Stück, jetzt 1,5\./,
        ),
      },
    ]);
    expect(readInboxCount(opened.db, DAY).count).toBe(quiet + 1);
    deleteTrade(opened.db, late.trade.id, testCtx);
    check({ fund: 100_000_000, share: 200_000_000 });
    expect(mismatch()).toEqual([]);
  });

  it('takes no cash check for such a depot and no quantity check for any other account', () => {
    trade({});
    const cash = (accountId: string) =>
      reconcileAccount(
        opened.db,
        {
          accountId,
          date: DAY,
          today: DAY,
          statementBalanceCents: bookedBalance(opened.db, accountId, DAY),
        },
        testCtx,
      );
    refuses(() => cash('depot'), /nach Stückzahlen geprüft/);
    for (const accountId of ['giro', 'plain'])
      refuses(() => check({}, { accountId }), /Depot mit Verrechnungskonto/);
    trade({ accountId: 'plain' });
    cash('plain');
    cash('giro');
    expect(
      opened.db.select({ kind: accountReconciliation.kind }).from(accountReconciliation).all(),
    ).toEqual([{ kind: 'cash' }, { kind: 'cash' }]);
  });

  it('keeps such a depot an individually checked account of the month close', () => {
    const scope = [{ id: 'depot', manual: false, done: false, hasHoldings: false }];
    expect(previewMonthCloseReconciliation(opened.db, '2026-08', DAY, scope).excluded).toEqual([
      { id: 'depot', reason: 'individual_mode' },
    ]);
  });
});

describe('transfer with the own settlement account', () => {
  const statuses = (
    fromAccountId: string,
    toAccountId: string,
    status?: 'pending' | 'reconciled',
  ) => {
    const t = createTransfer(
      opened.db,
      {
        fromAccountId,
        toAccountId,
        date: '2026-09-10',
        amountCents: 100,
        ...(status ? { status } : {}),
      },
      testCtx,
      { manualCashBank: {} },
    );
    return [statusOf(t.fromBookingId), statusOf(t.toBookingId)];
  };
  it('confirms only the depot side at once', () => {
    expect(statuses('giro', 'depot', 'pending')).toEqual(['pending', 'confirmed']);
    expect(statuses('depot', 'giro', 'pending')).toEqual(['confirmed', 'pending']);
    expect(statuses('giro', 'depot', 'reconciled')).toEqual(['reconciled', 'reconciled']);
    expect(statuses('giro', 'plain', 'pending')).toEqual(['pending', 'pending']);
    expect(statuses('depot', 'plain', 'pending')).toEqual(['pending', 'pending']);
  });
});
