import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type OpenedDatabase } from '../client';
import { depotComparison } from './portfolio-depots';
import { portfolioSummary } from './portfolio-summary';
import { REPORT_TODAY, reportPortfolioFixture } from './portfolio-report-fixture';
import { seedBasics } from './test-helpers';
import { createTrade, tradeCashTransferInput } from './trades';
import { createTransfer } from './bookings';

let opened: OpenedDatabase;

beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
  reportPortfolioFixture(opened);
});
afterEach(() => opened.close());

describe('depotComparison (report 4.1)', () => {
  it.each(['brokerage', 'crypto'])(
    'keeps a transfer-leg settlement internal to Alle Depots (%s)',
    (type) => {
      const fixture = createTestDatabase();
      try {
        // Read-side regression: current write invariants reject a transfer leg as settlement.
        fixture.sqlite.exec(`
          INSERT INTO account (id,name,type,role,on_budget,opening_date,opening_balance_cents,reference_account_id) VALUES
            ('cash','Cash Test','checking','investment',0,'2025-12-31',50000,NULL),
            ('depot','Depot Test','${type}','investment',0,'2025-12-31',0,'cash');
          INSERT INTO security (id,name,kind) VALUES ('fund','Fund Test','etf');
          INSERT INTO holding (id,security_id,account_id,as_of,units_e8,cost_basis_cents) VALUES
            ('opening','fund','depot','2025-12-31',100000000,50000);
          INSERT INTO price (security_id,date,price_micro,currency,source) VALUES
            ('fund','2025-12-31',500000000,'EUR','manual');
          INSERT INTO transfer (id) VALUES ('transfer');
          INSERT INTO booking (id,account_id,date,amount_cents,currency,status,transfer_id) VALUES
            ('cash-leg','cash','2026-01-15',-50000,'EUR','confirmed','transfer'),
            ('depot-leg','depot','2026-01-15',50000,'EUR','confirmed','transfer');
          INSERT INTO booking_split (id,booking_id,amount_cents) VALUES
            ('cash-split','cash-leg',-50000),('depot-split','depot-leg',50000);
          INSERT INTO trade (id,security_id,account_id,date,kind,units_e8,amount_cents,booking_id) VALUES
            ('purchase','fund','depot','2026-01-15','buy',100000000,50000,'cash-leg');
        `);
        const result = depotComparison(fixture.db, { today: '2026-01-31', period: 'YTD' });
        expect(result.total?.performance).toMatchObject({
          startValueCents: 100_000,
          endValueCents: 100_000,
          contributionsCents: 0,
          gainCents: 0,
          ttwror: 0,
        });
      } finally {
        fixture.close();
      }
    },
  );

  it('preserves the regular separate settlement and cash transfer used by imports', () => {
    const fixture = createTestDatabase();
    try {
      fixture.sqlite.exec(`
        INSERT INTO account (id,name,type,role,on_budget,opening_date,opening_balance_cents,reference_account_id) VALUES
          ('cash','Cash Test','checking','investment',0,'2025-12-31',50000,NULL),
          ('depot','Depot Test','brokerage','investment',0,'2025-12-31',0,'cash');
        INSERT INTO security (id,name,kind) VALUES ('fund','Fund Test','etf');
        INSERT INTO holding (id,security_id,account_id,as_of,units_e8,cost_basis_cents) VALUES
          ('opening','fund','depot','2025-12-31',100000000,50000);
        INSERT INTO price (security_id,date,price_micro,currency,source) VALUES
          ('fund','2025-12-31',500000000,'EUR','manual');
      `);
      const input = {
        accountId: 'depot',
        securityId: 'fund',
        date: '2026-01-15',
        kind: 'buy' as const,
        unitsE8: 100000000,
        amountCents: 50000,
        importKey: 'purchase',
      };
      const ctx = { actor: 'test' };
      createTrade(fixture.db, input, ctx);
      createTransfer(fixture.db, tradeCashTransferInput(input, 'cash')!, ctx);
      expect(
        depotComparison(fixture.db, { today: '2026-01-31', period: 'YTD' }).total?.performance,
      ).toMatchObject({ contributionsCents: 0, gainCents: 0, ttwror: 0 });
    } finally {
      fixture.close();
    }
  });

  it('keeps a purchase funded by included settlement cash internal to Alle Depots', () => {
    const fixture = createTestDatabase();
    try {
      fixture.sqlite.exec(`
        INSERT INTO account (id,name,type,role,on_budget,opening_date,opening_balance_cents,reference_account_id) VALUES
          ('cash','Cash Test','checking','investment',0,'2025-12-31',50000,NULL),
          ('depot','Depot Test','brokerage','investment',0,'2025-12-31',0,'cash');
        INSERT INTO security (id,name,kind) VALUES ('fund','Fund Test','etf');
        INSERT INTO holding (id,security_id,account_id,as_of,units_e8,cost_basis_cents) VALUES
          ('opening','fund','depot','2025-12-31',100000000,50000);
        INSERT INTO price (security_id,date,price_micro,currency,source) VALUES
          ('fund','2025-12-31',500000000,'EUR','manual');
        INSERT INTO booking (id,account_id,date,amount_cents,currency,status) VALUES
          ('settlement','cash','2026-01-15',-50000,'EUR','confirmed');
        INSERT INTO booking_split (id,booking_id,amount_cents) VALUES ('settlement-split','settlement',-50000);
        INSERT INTO trade (id,security_id,account_id,date,kind,units_e8,amount_cents,booking_id) VALUES
          ('purchase','fund','depot','2026-01-15','buy',100000000,50000,'settlement');
      `);
      const result = depotComparison(fixture.db, { today: '2026-01-31', period: 'YTD' });
      expect(result.total?.performance).toMatchObject({
        startValueCents: 100_000,
        endValueCents: 100_000,
        contributionsCents: 0,
        gainCents: 0,
        ttwror: 0,
      });
      expect(result.depots.find((depot) => depot.accountId === 'depot')?.performance).toMatchObject(
        {
          contributionsCents: 50_000,
          gainCents: 0,
          ttwror: 0,
        },
      );
    } finally {
      fixture.close();
    }
  });
  it('has one column per depot with a position, ordered by value, and a total', () => {
    const result = depotComparison(opened.db, { today: REPORT_TODAY, period: 'Alles' });
    expect(result.depots.map((d) => d.accountId).sort()).toEqual(['depot-a', 'depot-b']);
    expect(result.depots[0]?.valueCents ?? 0).toBeGreaterThanOrEqual(
      result.depots[1]?.valueCents ?? 0,
    );
    expect(result.total?.name).toBe('Alle Depots');
    const a = result.depots.find((d) => d.accountId === 'depot-a');
    expect(a).toMatchObject({ name: 'Depot A', platforms: ['Broker A'] });
    expect(a?.products.map((p) => p.securityId).sort()).toEqual(['div', 'etf']);
  });

  it('returns the daily value and return of the requested depot only', () => {
    const result = depotComparison(opened.db, {
      today: REPORT_TODAY,
      period: 'Alles',
      historyFor: 'depot-a',
    });
    const depot = result.depots.find((d) => d.accountId === 'depot-a')!;
    expect(result.history!.length).toBeGreaterThan(1);
    expect(result.history!.at(-1)?.valueCents).toBe(depot.valueCents);
    expect(result.history![0]?.date).toBe(result.window!.from);
    // The paid-in line starts at the start value and ends at start value plus net contributions,
    // so its distance to the value line is the gain of the depot comparison.
    const performance = depot.performance!;
    expect(performance.contributionsCents).not.toBe(0);
    expect(result.history![0]?.investedCents).toBe(performance.startValueCents);
    expect(result.history!.at(-1)?.investedCents).toBe(
      performance.startValueCents + performance.contributionsCents,
    );
    expect(result.history!.at(-1)!.valueCents - result.history!.at(-1)!.investedCents).toBe(
      performance.gainCents,
    );
    expect(depotComparison(opened.db, { today: REPORT_TODAY, period: 'Alles' }).history).toBe(
      undefined,
    );
    expect(
      depotComparison(opened.db, { today: REPORT_TODAY, period: 'Alles', historyFor: 'nope' })
        .history,
    ).toEqual([]);
  });

  it('adds up: depot values, shares and products equal the total', () => {
    const result = depotComparison(opened.db, { today: REPORT_TODAY, period: 'Alles' });
    const total = result.total!;
    expect(result.depots.reduce((s, d) => s + d.valueCents, 0)).toBe(total.valueCents);
    expect(result.depots.reduce((s, d) => s + d.shareBp, 0)).toBe(10_000);
    expect(total.products.reduce((s, p) => s + p.valueCents, 0)).toBe(total.valueCents);
    for (const depot of result.depots)
      expect(depot.products.reduce((s, p) => s + p.valueCents, 0)).toBe(depot.valueCents);
    const perf = result.depots.map((d) => d.performance!);
    expect(perf.reduce((s, p) => s + p.startValueCents, 0)).toBe(
      total.performance!.startValueCents,
    );
    expect(perf.reduce((s, p) => s + p.contributionsCents, 0)).toBe(
      total.performance!.contributionsCents,
    );
    expect(perf.reduce((s, p) => s + p.gainCents, 0)).toBe(total.performance!.gainCents);
  });

  it('the total is the portfolio summary of the same period, figure by figure', () => {
    for (const period of ['1M', '3M', 'YTD', '1J', 'Alles'] as const) {
      const result = depotComparison(opened.db, { today: REPORT_TODAY, period });
      const summary = portfolioSummary(opened.db, { today: REPORT_TODAY, period });
      expect(result.total?.performance).toEqual(summary.performance);
      expect(result.benchmark).toEqual(summary.benchmark);
      expect(result.total?.valueCents).toBe(summary.valueCents);
    }
  });

  it('the index lines start at 100 and end at the time-weighted return of the window', () => {
    const result = depotComparison(opened.db, { today: REPORT_TODAY, period: 'Alles' });
    for (const depot of [...result.depots, result.total!]) {
      expect(depot.index[0]?.level).toBe(100);
      expect(depot.index.at(-1)?.date).toBe(result.window?.to);
      expect(depot.index.at(-1)?.level).toBeCloseTo(100 * (1 + depot.performance!.ttwror!), 9);
    }
    expect(result.benchmarkIndex?.map((p) => p.date)).toEqual(
      result.total?.index.map((p) => p.date),
    );
    expect(result.benchmarkIndex?.[0]?.level).toBe(100);
  });

  it('keeps depots comparable inside one window and respects the period', () => {
    const month = depotComparison(opened.db, { today: REPORT_TODAY, period: '1M' });
    expect(month.window).toEqual({ from: '2026-08-17', to: REPORT_TODAY });
    for (const depot of month.depots) expect(depot.performance?.from).toBe('2026-08-17');
  });

  it('is empty without securities history', () => {
    const empty = createTestDatabase();
    try {
      const result = depotComparison(empty.db, { today: REPORT_TODAY, period: '1J' });
      expect(result).toMatchObject({ window: null, depots: [], total: null, benchmark: null });
    } finally {
      empty.close();
    }
  });
});

it('includes manual P2P and other investment accounts; hides closed empty depots only in inactive periods', () => {
  opened.sqlite.exec(`
    INSERT INTO account (id,name,type,role,on_budget,opening_date,opening_balance_cents,closed_at) VALUES
      ('p2p','Anlage A','p2p','investment',0,'2025-12-31',10000,NULL),
      ('other','Anlage B','other_asset','investment',0,'2025-12-31',20000,NULL),
      ('closed','Geschlossen','brokerage','investment',0,'2025-12-31',0,'2026-02-01');
    INSERT INTO valuation (id,account_id,date,value_cents) VALUES ('v0','p2p','2025-12-31',10000),('v1','p2p','2026-09-01',12500);
    INSERT INTO booking (id,account_id,date,amount_cents,currency,status) VALUES ('pflow','p2p','2026-09-05',1000,'EUR','confirmed');
    INSERT INTO booking_split (id,booking_id,amount_cents) VALUES ('pflow-split','pflow',1000);
    INSERT INTO trade (id,security_id,account_id,date,kind,units_e8,amount_cents) VALUES ('closed-buy','etf','closed','2026-01-01','buy',100000000,10000),('closed-sell','etf','closed','2026-01-02','sell',-100000000,10000);
  `);
  const report = depotComparison(opened.db, { today: REPORT_TODAY, period: '1M' });
  expect(report.depots.find((d) => d.accountId === 'closed')).toBeUndefined();
  expect(report.depots.find((d) => d.accountId === 'p2p')).toMatchObject({
    valueCents: 12500,
    performance: { startValueCents: 10000, contributionsCents: 1000, gainCents: 1500 },
  });
  expect(report.depots.find((d) => d.accountId === 'other')?.valueCents).toBe(20000);
  expect(report.depots.reduce((sum, d) => sum + d.valueCents, 0)).toBe(report.total!.valueCents);
  expect(
    depotComparison(opened.db, { today: REPORT_TODAY, period: 'Alles' }).depots.some(
      (d) => d.accountId === 'closed',
    ),
  ).toBe(true);
});
