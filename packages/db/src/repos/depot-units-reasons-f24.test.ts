import { count } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type OpenedDatabase } from '../client';
import { auditLog, trade as tradeTable } from '../schema';
import {
  accounts,
  accountUnitsAsOf,
  bookedBalance,
  costsTaxesReport,
  createSecurity,
  createTrade,
  listReconciliations,
  listTrades,
  portfolioFlows,
  portfolioPositions,
  portfolioSummary,
  reconcileUnits,
  setInvestmentCostMethod,
  undo,
  type UnitsCheckLine,
} from './index';
import { seedBasics, testCtx } from './test-helpers';

// Synthetic data only: ten units each, bought for 100,00 per unit; the price never moves.
const DAY = '2026-09-20';
const UNIT = 100_000_000;
let opened: OpenedDatabase;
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
  for (const [id, name] of [
    ['fund', 'Fonds Muster'],
    ['share', 'Aktie Muster'],
    ['free', 'Nie gehalten'],
  ] as const)
    createSecurity(opened.db, { id, name, kind: 'etf' }, testCtx);
  opened.sqlite.exec(`
    INSERT INTO price (security_id,date,price_micro,currency,source) VALUES
      ('fund','2026-09-09',100000000,'EUR','manual'),('share','2026-09-09',100000000,'EUR','manual'),
      ('fund','2026-09-20',100000000,'EUR','manual'),('share','2026-09-20',100000000,'EUR','manual')`);
});
afterEach(() => opened.close());

const buy = (securityId: string, units = 10, amountCents = 100_000, date = '2026-09-10') =>
  createTrade(
    opened.db,
    { securityId, accountId: 'depot', date, kind: 'buy', unitsE8: units * UNIT, amountCents },
    testCtx,
  );
const check = (units: UnitsCheckLine[]) =>
  reconcileUnits(opened.db, { accountId: 'depot', date: DAY, today: DAY, units }, testCtx);
const written = () => opened.db.select({ n: count() }).from(auditLog).get()!.n;
const deliveries = () =>
  listTrades(opened.db, { accountId: 'depot' }).filter((t) => t.kind.startsWith('delivery'));
const position = (id: string) =>
  portfolioPositions(opened.db, DAY).positions.find((p) => p.securityId === id)!;
const line = (
  securityId: string,
  units: number,
  reason: 'fee' | 'reward' | 'other',
  app = 10,
): UnitsCheckLine => ({
  securityId,
  unitsE8: units * UNIT,
  adjust: { reason, appUnitsE8: app * UNIT },
});

describe('depot check that books its differences (F24)', () => {
  it('books each difference without money and checks, in one undo', () => {
    buy('fund');
    buy('share');
    const cash = [bookedBalance(opened.db, 'depot', DAY), bookedBalance(opened.db, 'giro', DAY)];
    const { groupId } = check([line('fund', 9.5, 'fee'), line('share', 11, 'reward')]);
    expect(deliveries()).toHaveLength(2);
    expect(deliveries()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          securityId: 'fund',
          kind: 'delivery_out',
          unitsE8: -0.5 * UNIT,
          note: 'Gebühr in Stück',
        }),
        expect.objectContaining({
          securityId: 'share',
          kind: 'delivery_in',
          unitsE8: UNIT,
          note: 'Staking oder Bonus',
        }),
      ]),
    );
    for (const t of deliveries())
      expect(t).toMatchObject({ date: DAY, amountCents: 0, feeCents: 0, bookingId: null });
    expect([bookedBalance(opened.db, 'depot', DAY), bookedBalance(opened.db, 'giro', DAY)]).toEqual(
      cash,
    );
    expect(listReconciliations(opened.db, 'depot')).toMatchObject([{ kind: 'units', date: DAY }]);

    const undone = undo(opened.db, { groupId }, testCtx);
    expect(deliveries()).toEqual([]);
    expect(listReconciliations(opened.db, 'depot')).toEqual([]);
    expect(accountUnitsAsOf(opened.db, 'depot', DAY)).toEqual(
      new Map([
        ['fund', 10 * UNIT],
        ['share', 10 * UNIT],
      ]),
    );
    undo(opened.db, { groupId: undone.groupId }, testCtx);
    expect(deliveries()).toHaveLength(2);
    expect(listReconciliations(opened.db, 'depot')).toHaveLength(1);
  });

  it('writes nothing when the app changed, a reason does not fit or one line has none', () => {
    buy('fund');
    buy('share');
    const refuses = (units: UnitsCheckLine[], message: RegExp) => {
      const before = written();
      expect(() => check(units)).toThrow(message);
      expect(written()).toBe(before);
      expect(deliveries()).toEqual([]);
    };
    const equal = { securityId: 'share', unitsE8: 10 * UNIT };
    refuses([line('fund', 9, 'fee', 11), equal], /inzwischen geändert/);
    refuses([line('fund', 10, 'other'), equal], /inzwischen geändert/);
    refuses([line('fund', 9, 'reward'), equal], /Grund passt nicht/);
    refuses([line('fund', 11, 'fee'), equal], /Grund passt nicht/);
    refuses([line('fund', -1, 'other'), equal], /Grund passt nicht/);
    // The booked first line is rolled back with the refusal of the second.
    refuses([line('fund', 9, 'fee'), { ...equal, unitsE8: 9 * UNIT }], /stimmen nicht überein/);
    refuses([line('fund', 9, 'fee'), equal, line('free', 1, 'other', 0)], /inzwischen geändert/);
    expect(opened.db.select().from(tradeTable).all()).toHaveLength(2);
  });

  it('takes the whole quantity out when the provider holds nothing any more', () => {
    buy('fund');
    check([line('fund', 0, 'other')]);
    expect(accountUnitsAsOf(opened.db, 'depot', DAY)).toEqual(new Map());
  });
});

describe('figures after a difference without money (F24)', () => {
  const performance = (view: 'securities' | 'depot') =>
    portfolioSummary(opened.db, {
      today: DAY,
      period: 'Alles',
      view,
      ...(view === 'depot' ? { referenceAccounts: ['depot'] } : {}),
    }).performance!;
  const flows = (view: 'securities' | 'depot') =>
    portfolioFlows(opened.db, {
      view,
      accounts: ['depot'],
      referenceAccounts: ['depot'],
      from: '2026-09-19',
      to: DAY,
    });

  it.each([
    ['fee', 9, -0.1],
    ['reward', 11, 0.1],
  ] as const)('%s moves the return and is no external flow', (reason, units, rate) => {
    buy('fund');
    expect(performance('securities').ttwror).toBeCloseTo(0, 10);
    check([line('fund', units, reason)]);
    expect(performance('securities').ttwror).toBeCloseTo(rate, 10);
    for (const view of ['securities', 'depot'] as const) expect(flows(view)).toEqual([]);
  });

  it('removes the cost of a fee in proportion and gives a reward cost 0', () => {
    buy('fund', 5, 40_000);
    buy('fund', 5, 60_000, '2026-09-11');
    buy('share');
    check([line('fund', 9, 'fee'), line('share', 11, 'reward')]);
    expect(position('fund')).toMatchObject({
      costCents: 90_000,
      accounts: [{ basisStatus: 'known' }],
    });
    expect(position('share')).toMatchObject({ costCents: 100_000, gainCents: 10_000 });
    setInvestmentCostMethod(opened.db, 'fifo', testCtx);
    // First in, first out: one of the five units bought for 80,00 leaves.
    expect(position('fund')).toMatchObject({
      costCents: 92_000,
      accounts: [{ basisStatus: 'known' }],
    });
    const summary = portfolioSummary(opened.db, { today: DAY, period: 'Alles' });
    expect(summary).toMatchObject({ realizedGainCents: 0, realizedGainComplete: true });
    expect(summary.quality.valuationQuality).toBe('exact');
    // No cost, tax or income line: the report shows money that moved, and none did.
    expect(summary.costs.feesCents).toBe(0);
    expect(costsTaxesReport(opened.db, { today: DAY }).costs.fees.totalCents).toBe(0);
  });
});
