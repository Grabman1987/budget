/* eslint-disable @typescript-eslint/no-explicit-any -- JSON answers are inspected, not typed */
import { createTestDatabase, schema, undo, type Db } from '@budget/db';
import { seedDatabase } from '@budget/fixtures/seed';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type AuthGate } from '../app';

const TODAY = '2026-09-17';
const webDir = mkdtempSync(join(tmpdir(), 'budget-invest-api-'));
writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>Budget</title>');

const signedIn: AuthGate = {
  originGuard: async (_c, next) => next(),
  requireSession: async (_c, next) => next(),
  requireStepUp: async (_c, next) => next(),
  routes: new Hono(),
};

const appFor = (db: Db) =>
  createApp({ webDir, auth: signedIn, ledger: { db, today: () => TODAY } });

it('closes only fetch warnings with the price setting and undoes both (#1259)', async () => {
  const opened = createTestDatabase();
  const db = opened.db;
  try {
    seedDatabase(db);
    const financialRows = () =>
      JSON.stringify([
        db.select().from(schema.account).all(),
        db.select().from(schema.booking).all(),
        db.select().from(schema.bookingSplit).all(),
        db.select().from(schema.trade).all(),
        db.select().from(schema.holding).all(),
      ]);
    const financialBefore = financialRows();
    const call = caller(appFor(db));
    const created = await call('POST', '/securities', { name: 'Synthetic ETF', kind: 'etf' });
    const id = created.body['security'].id;
    for (const [warningId, refId, detail] of [
      ['fetch', id, 'Fehlerklasse: network'],
      ['difference', id, 'Bestand weicht ab'],
      ['other', 'other-security', 'Fehlerklasse: http'],
    ])
      db.insert(schema.inboxItem)
        .values({
          id: warningId,
          kind: 'stale_value',
          title: 'Synthetic warning',
          refType: 'security',
          refId,
          detail,
        })
        .run();
    const before = db.select().from(schema.inboxItem).all();
    const auditsBefore = db.select().from(schema.auditLog).all();
    opened.sqlite.exec(`CREATE TRIGGER reject_warning_close BEFORE UPDATE ON inbox_item
      BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END;`);
    expect((await call('PATCH', `/securities/${id}`, { pricesEnabled: false })).status).toBe(422);
    expect(
      db
        .select()
        .from(schema.security)
        .all()
        .find((s) => s.id === id)!.pricesEnabled,
    ).toBe(true);
    expect(db.select().from(schema.inboxItem).all()).toEqual(before);
    expect(db.select().from(schema.auditLog).all()).toEqual(auditsBefore);
    opened.sqlite.exec('DROP TRIGGER reject_warning_close');
    const response = await call('PATCH', `/securities/${id}`, { pricesEnabled: false });
    expect(response.status).toBe(200);
    const warnings = db.select().from(schema.inboxItem).all();
    expect(warnings.find((w) => w.id === 'fetch')).toMatchObject({
      resolution: 'Kursabruf abgeschaltet',
      resolvedAt: expect.any(String),
    });
    expect(warnings.filter((w) => w.id !== 'fetch')).toEqual(
      before.filter((w) => w.id !== 'fetch'),
    );
    const audits = db.select().from(schema.auditLog).all();
    const settingAudit = audits
      .filter((a) => a.entityType === 'security' && a.action === 'update')
      .at(-1)!;
    expect(
      audits.find((a) => a.entityType === 'inbox_item' && a.entityId === 'fetch')?.groupId,
    ).toBe(settingAudit.groupId);
    const undone = undo(db, { groupId: settingAudit.groupId! }, { actor: 'test' });
    expect(
      db
        .select()
        .from(schema.security)
        .all()
        .find((s) => s.id === id)!.pricesEnabled,
    ).toBe(true);
    expect(db.select().from(schema.inboxItem).all()).toEqual(before);
    undo(db, { groupId: undone.groupId }, { actor: 'test' });
    expect(
      db
        .select()
        .from(schema.security)
        .all()
        .find((s) => s.id === id)!.pricesEnabled,
    ).toBe(false);
    expect(db.select().from(schema.inboxItem).all()).toEqual(warnings);
    expect(financialRows()).toBe(financialBefore);
  } finally {
    opened.close();
  }
});

it('saves validated region weights and rejects invalid weights without overwriting the security', async () => {
  const opened = createTestDatabase();
  try {
    const call = caller(appFor(opened.db));
    const created = await call('POST', '/securities', { name: 'Produkt A', kind: 'etf' });
    const id = created.body['security'].id;
    expect(
      (await call('PATCH', `/securities/${id}`, { regionsJson: '{"Region A":0.5}' })).body[
        'security'
      ].regionsJson,
    ).toBe('{"Region A":0.5}');
    expect(
      (await call('PATCH', `/securities/${id}`, { regionsJson: '{"Region A":1.1}' })).status,
    ).toBe(400);
    expect((await call('GET', `/securities/${id}`)).body['security'].regionsJson).toBe(
      '{"Region A":0.5}',
    );
  } finally {
    opened.close();
  }
});

function caller(app: ReturnType<typeof appFor>) {
  return async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
}

it('includes cash and FX performance before any security purchase in the all-time depot scope', async () => {
  const opened = createTestDatabase();
  try {
    opened.sqlite.exec(`
      INSERT INTO account (id, name, type, role, on_budget, currency, opening_date, opening_balance_cents, sort_order)
        VALUES ('d', 'Depot A', 'brokerage', 'investment', 0, 'USD', '2025-06-01', 10000, 1);
      INSERT INTO fx_rate (currency, date, rate_micro) VALUES
        ('USD', '2025-06-01', 900000), ('USD', '2026-09-17', 1000000);
    `);
    const res = await caller(appFor(opened.db))('GET', '/portfolio?period=Alles&view=depot');
    expect(res.status).toBe(200);
    const performance = res.body['portfolio'].performance;
    expect(performance).toMatchObject({
      from: '2025-06-01',
      startValueCents: 9_000,
      endValueCents: 10_000,
      contributionsCents: 0,
      gainCents: 1_000,
    });
    expect(performance.ttwror).toBeCloseTo(0.111111111111111, 12);
    opened.sqlite.exec("UPDATE account SET opening_balance_cents = 0 WHERE id = 'd'");
    const empty = await caller(appFor(opened.db))('GET', '/portfolio?period=Alles&view=depot');
    expect(empty.body['portfolio'].performance).toBeNull();
  } finally {
    opened.close();
  }
});

it('uses PP security TTWROR/XIRR including the first buy fee, with after-tax cash facts', async () => {
  const opened = createTestDatabase();
  try {
    opened.sqlite.exec(`
      INSERT INTO account (id, name, type, role, on_budget, opening_date, sort_order)
        VALUES ('d', 'Depot A', 'brokerage', 'investment', 0, '2025-09-16', 1);
      INSERT INTO security (id, name, kind, currency) VALUES ('s', 'Produkt A', 'etf', 'EUR');
      INSERT INTO price (security_id, date, price_micro, currency, source)
        VALUES ('s', '2025-09-17', 100000000, 'EUR', 'manual');
      INSERT INTO trade (id, security_id, account_id, date, kind, units_e8, amount_cents, fee_cents, tax_cents, import_key) VALUES
        ('b', 's', 'd', '2025-09-17', 'buy', 100000000, 10000, 100, 0, 'b'),
        ('v', 's', 'd', '2026-09-17', 'dividend', 0, 1000, 0, 250, 'v'),
        ('f', 's', 'd', '2025-08-01', 'fee', 0, 300, 0, 0, 'f');
    `);
    const res = await caller(appFor(opened.db))(
      'GET',
      '/portfolio?period=Alles&history=performance',
    );
    expect(res.status).toBe(200);
    const p = res.body['portfolio'];
    expect(p.performance.from).toBe('2025-09-16');
    // Pre-tax PP return: 110 EUR proceeds and holding against 101 EUR including buy fee.
    expect(p.performance.ttwror).toBeCloseTo(0.089108910891089, 12);
    expect(p.performance.xirr).toBeCloseTo(0.089108910891089, 9);
    expect(p.performance.contributionsCents).toBe(9_350);
    expect(p.performance.gainCents).toBe(650);
    expect(p.performanceHistory.dailyIndex.at(-1).portfolio).toBeCloseTo(108.9108910891089, 9);
    const unclassified = p.performanceHistory.classes.find((c: any) => c.assetClassId === null);
    expect(unclassified.performance.gainCents).toBe(650);
    expect(unclassified.performance.contributionsCents).toBe(9_350);
    expect(unclassified.performance.moneyWeighted).toBeCloseTo(p.performance.moneyWeighted, 12);
  } finally {
    opened.close();
  }
});

describe('GET /api/portfolio on the seeded sample ledger (17.09.2026)', () => {
  let call: ReturnType<typeof caller>;
  beforeAll(() => {
    const db = createTestDatabase().db;
    seedDatabase(db);
    call = caller(appFor(db));
  });

  it('pages the trade list with limit/offset and keeps the unpaged answer as before', async () => {
    const all = (await call('GET', '/trades')).body;
    expect(Object.keys(all)).toEqual(['trades']);
    const total = all['trades'].length as number;
    expect(total).toBeGreaterThan(20);
    const first = (await call('GET', '/trades?limit=20')).body;
    expect(first).toMatchObject({ total, limit: 20, offset: 0, next: 20 });
    const ids: string[] = [...first['trades'].map((t: any) => t.id)];
    let next: number | null = first['next'];
    while (next !== null) {
      const page = (await call('GET', `/trades?limit=20&offset=${next}`)).body;
      ids.push(...page['trades'].map((t: any) => t.id));
      next = page['next'];
    }
    // The pages together are the unpaged list, in the same order.
    expect(ids).toEqual(all['trades'].map((t: any) => t.id));
    expect((await call('GET', '/trades?limit=0')).status).toBe(400);
    expect((await call('GET', '/trades?limit=5&offset=-1')).status).toBe(400);
    const filtered = (await call('GET', '/trades?security=sec-etfw&limit=3')).body;
    expect(filtered['total']).toBe(
      all['trades'].filter((t: any) => t.securityId === 'sec-etfw').length,
    );
  });

  it('answers with the prototype figures: 68.500 / 7.000 / 3.950 / 3.400 / 935 / 4.215 EUR', async () => {
    const res = await call('GET', '/portfolio?period=3J');
    expect(res.status).toBe(200);
    const p = res.body['portfolio'];
    const values = Object.fromEntries(p.positions.map((l: any) => [l.securityId, l.valueCents]));
    expect(values).toEqual({
      'sec-etfw': 6_850_000,
      'sec-etfem': 700_000,
      'sec-akta': 395_000,
      'sec-btc': 340_000,
      'sec-eth': 93_500,
      'sec-p2p': 421_500,
    });
    expect(p.valueCents).toBe(8_800_000);
    expect(p.speculative).toMatchObject({ shareBp: 1420, breach: true });
    const em = p.allocation.rows.find((r: any) => r.assetClass === 'ac-em');
    expect(em).toMatchObject({ breach: true, side: 'under', targetBp: 1200 });
    expect(p.proposals.map((r: any) => r.code)).toEqual(['r13_under', 'r15_speculative']);
    // Synthetic regression pin after adopting PP opening inflows; literal PP cases above
    // establish the method independently of this prototype-calibrated dataset.
    expect(p.performance.ttwror).toBeCloseTo(0.3806630473072903, 9);
    expect(p.classes.map((c: any) => c.name)).toEqual([
      'Aktien Welt',
      'Schwellenländer',
      'Spekulativ',
    ]);
    expect(p.platforms.reduce((a: number, x: any) => a + x.shareBp, 0)).toBe(10_000);
    expect(p.names.securities['sec-etfw']).toBe('ETF Welt');
  });

  it('returns the contribution report from the same 3-year securities valuation and flows', async () => {
    const res = await call('GET', '/portfolio?period=3J&view=securities&history=contributions');
    expect(res.status).toBe(200);
    const p = res.body['portfolio'];
    const h = p.contributionHistory;
    expect(h).toMatchObject({
      from: '2023-09-30',
      to: '2026-09-17',
      startValueCents: 4_083_125,
      endValueCents: 8_800_000,
      contributionsCents: 2_677_482,
      gainCents: 2_039_393,
    });
    expect(h.daily[0]).toEqual({
      date: '2023-09-30',
      valueCents: 4_083_125,
      investedCents: 4_083_125,
    });
    expect(h.daily.at(-1)).toEqual({
      date: '2026-09-17',
      valueCents: 8_800_000,
      investedCents: 6_760_607,
    });
    expect(h.daily.some((row: any) => row.date === '2023-10-15')).toBe(true);
    expect(h.daily.length).toBeGreaterThan(1000);
    expect(h.months).toHaveLength(36);
    expect(h.months[0]).toMatchObject({
      from: '2023-09-30',
      to: '2023-10-31',
      valueCents: 4_069_262,
      investedCents: 4_113_125,
      contributionsCents: 30_000,
      gainCents: -43_863,
    });
    expect(h.months.reduce((sum: number, month: any) => sum + month.contributionsCents, 0)).toBe(
      h.contributionsCents,
    );
    expect(h.months.reduce((sum: number, month: any) => sum + month.gainCents, 0)).toBe(
      h.gainCents,
    );
    let previousMonthEnd = h.startValueCents;
    let cumulativeFlow = 0;
    for (const month of h.months) {
      cumulativeFlow += month.contributionsCents;
      expect(previousMonthEnd + month.contributionsCents + month.gainCents).toBe(month.valueCents);
      expect(month.investedCents).toBe(h.startValueCents + cumulativeFlow);
      previousMonthEnd = month.valueCents;
    }
    expect(h.years.map((row: any) => row.year)).toEqual([2023, 2024, 2025, 2026]);
    expect(h.years.map((row: any) => row.months)).toEqual([3, 12, 12, 9]);
    expect(h.years[0].performance).toMatchObject({
      startValueCents: 4_083_125,
      contributionsCents: 293_808,
      gainCents: -23_522,
      endValueCents: 4_353_411,
    });
    expect(h.years[1].performance).toMatchObject({
      from: '2023-12-31',
      to: '2024-12-31',
      startValueCents: 4_353_411,
      contributionsCents: 899_968,
      gainCents: 805_410,
      endValueCents: 6_058_789,
    });
    expect(
      h.years.reduce((sum: number, row: any) => sum + row.performance.contributionsCents, 0),
    ).toBe(h.contributionsCents);
    expect(h.years.reduce((sum: number, row: any) => sum + row.performance.gainCents, 0)).toBe(
      h.gainCents,
    );
    let previousYearEnd = h.startValueCents;
    for (const row of h.years) {
      expect(row.performance.startValueCents).toBe(previousYearEnd);
      expect(
        row.performance.startValueCents +
          row.performance.contributionsCents +
          row.performance.gainCents,
      ).toBe(row.performance.endValueCents);
      previousYearEnd = row.performance.endValueCents;
    }
    expect(p.performance).toMatchObject({
      startValueCents: h.startValueCents,
      endValueCents: h.endValueCents,
      contributionsCents: h.contributionsCents,
      gainCents: h.gainCents,
    });
  });

  it('only includes the contribution series when requested and validates the selector', async () => {
    const standard = await call('GET', '/portfolio?period=1J');
    expect(standard.status).toBe(200);
    expect(standard.body['portfolio']).not.toHaveProperty('contributionHistory');
    expect((await call('GET', '/portfolio?history=other')).status).toBe(400);
    const depot = await call('GET', '/portfolio?view=depot&history=contributions');
    expect(depot.status).toBe(200);
    expect(depot.body['portfolio']).not.toHaveProperty('contributionHistory');
    const ytd = await call('GET', '/portfolio?period=YTD&history=contributions');
    expect(ytd.status).toBe(200);
    expect(ytd.body['portfolio'].contributionHistory).toMatchObject({
      from: '2025-12-31',
      to: '2026-09-17',
      startValueCents: 7_742_730,
      contributionsCents: 578_090,
      gainCents: 479_180,
      endValueCents: 8_800_000,
    });
    expect(ytd.body['portfolio'].contributionHistory.years).toHaveLength(1);
    expect(ytd.body['portfolio'].contributionHistory.years[0]).toMatchObject({
      year: 2026,
      months: 9,
    });
  });

  it('supports the depot view and validates its query', async () => {
    const depot = await call('GET', '/portfolio?view=depot&period=1J');
    expect(depot.status).toBe(200);
    expect(depot.body['portfolio'].view).toBe('depot');
    expect(depot.body['portfolio'].performance.endValueCents).toBeGreaterThan(8_800_000 - 1);
    expect((await call('GET', '/portfolio?period=5J')).status).toBe(400);
    expect((await call('GET', '/portfolio?view=other')).status).toBe(400);
  });

  it('lists the sample savings plans, their executions and the proposal', async () => {
    const plans = await call('GET', '/savings-plans');
    expect(plans.body['plans']).toHaveLength(5);
    const exec = await call('GET', '/savings-plans/executions?month=2026-08');
    expect(exec.body['executions'].map((e: any) => e.status)).toEqual(Array(5).fill('executed'));
    const proposal = await call('GET', '/savings-plans/proposal');
    const next = Object.fromEntries(
      proposal.body['proposal'].plans.map((p: any) => [p.name, p.proposedCents]),
    );
    expect(next).toEqual({
      'ETF Welt': 30_000,
      'ETF Schwellenländer': 10_000,
      'Einzelaktie A': 0,
      Bitcoin: 0,
      Ethereum: 0,
    });
    expect((await call('GET', '/savings-plans/proposal?step=0')).status).toBe(400);
  });
});

describe('invest CRUD', () => {
  let db: Db;
  let call: ReturnType<typeof caller>;
  beforeEach(() => {
    db = createTestDatabase().db;
    db.insert(schema.account)
      .values([
        {
          id: 'giro',
          name: 'Giro',
          type: 'checking',
          role: 'budget',
          onBudget: true,
          openingDate: '2026-01-01',
        },
        {
          id: 'depot',
          name: 'Depot',
          type: 'brokerage',
          role: 'investment',
          onBudget: false,
          openingDate: '2026-01-01',
        },
      ])
      .run();
    call = caller(appFor(db));
  });

  it('securities: create, validate, patch, refuse a duplicate ISIN, delete and restore', async () => {
    const created = await call('POST', '/securities', {
      name: 'Welt-ETF',
      kind: 'etf',
      isin: 'IE00B4L5Y983',
      terBp: 20,
    });
    expect(created.status).toBe(201);
    const id = created.body['security'].id;
    expect(created.body['security']).toMatchObject({
      currency: 'EUR',
      terBp: 20,
      pricesEnabled: true,
    });
    expect(
      (await call('POST', '/securities', { name: 'X', kind: 'etf', isin: 'bad' })).status,
    ).toBe(400);
    expect((await call('POST', '/securities', { name: 'X', kind: 'nope' })).status).toBe(400);
    expect(
      (await call('POST', '/securities', { name: 'Zwilling', kind: 'etf', isin: 'IE00B4L5Y983' }))
        .status,
    ).toBe(409);
    const patched = await call('PATCH', `/securities/${id}`, { name: 'Welt-ETF 2', terBp: 12 });
    expect(patched.body['security']).toMatchObject({ name: 'Welt-ETF 2', terBp: 12 });
    expect((await call('PATCH', `/securities/${id}`, {})).status).toBe(400);
    expect((await call('PATCH', '/securities/nope', { name: 'A' })).status).toBe(404);
    expect((await call('DELETE', `/securities/${id}`)).status).toBe(200);
    expect((await call('GET', `/securities/${id}`)).status).toBe(404);
    expect((await call('GET', '/securities?deleted=1')).body['securities']).toHaveLength(1);
    expect((await call('POST', `/securities/${id}/restore`)).status).toBe(200);
  });

  it('stores the quote page and CoinGecko id; only https urls and plain coin ids', async () => {
    const url = 'https://www.ariva.de/etf/synthetic/kurse/historische-kurse?boerse_id=45';
    const created = await call('POST', '/securities', {
      name: 'Musterfonds',
      kind: 'etf',
      quoteUrl: url,
      coingeckoId: 'syn-coin',
    });
    expect(created.status).toBe(201);
    expect(created.body['security']).toMatchObject({ quoteUrl: url, coingeckoId: 'syn-coin' });
    const id = created.body['security'].id;
    for (const bad of [
      { quoteUrl: 'http://www.ariva.de/x' },
      { quoteUrl: 'javascript:alert(1)' },
      { coingeckoId: 'Bit Coin/../x' },
    ])
      expect((await call('PATCH', `/securities/${id}`, bad)).status).toBe(400);
    const cleared = await call('PATCH', `/securities/${id}`, { quoteUrl: null });
    expect(cleared.body['security']).toMatchObject({ quoteUrl: null, coingeckoId: 'syn-coin' });
  });

  it('validates leverage in tenths and audits TER/leverage edits with undo', async () => {
    const created = await call('POST', '/securities', {
      name: 'Synthetischer Prüffonds',
      kind: 'etf',
      isin: 'XX0000000027',
    });
    const id = created.body['security'].id;
    expect(created.body['security'].leverageFactor).toBe(10);
    for (const leverageFactor of [9, 1001, 10.5])
      expect((await call('PATCH', `/securities/${id}`, { leverageFactor })).status).toBe(400);
    const edited = await call('PATCH', `/securities/${id}`, { terBp: 35, leverageFactor: 20 });
    expect(edited.body['security']).toMatchObject({ terBp: 35, leverageFactor: 20 });
    expect((await call('POST', '/undo', { groupId: edited.body['groupId'] })).status).toBe(200);
    expect((await call('GET', `/securities/${id}`)).body['security']).toMatchObject({
      terBp: 0,
      leverageFactor: 10,
    });
  });

  it('basic instrument metadata is audited, undoable and leaves source/cost settings intact', async () => {
    const cls = (await call('POST', '/asset-classes', { name: 'Musterklasse' })).body['assetClass'];
    const created = await call('POST', '/securities', {
      name: 'Musterinstrument',
      kind: 'etf',
      isin: 'XX0000000001',
      currency: 'EUR',
      symbol: 'SYN-ONE',
      terBp: 17,
      fallbackQuoteId: 'SYN-FALLBACK',
      quoteExchange: 'SYN',
      quoteAdjusted: true,
      pricesEnabled: false,
      benchmark: 'SYN-BENCHMARK',
    });
    const id = created.body['security'].id;
    const edited = await call('PATCH', `/securities/${id}`, {
      name: 'Musterinstrument neu',
      kind: 'fund',
      currency: 'CHF',
      isin: null,
      symbol: null,
      assetClassId: cls.id,
    });
    expect(edited.status).toBe(200);
    expect(edited.body['security']).toMatchObject({
      name: 'Musterinstrument neu',
      kind: 'fund',
      currency: 'CHF',
      isin: null,
      symbol: null,
      assetClassId: cls.id,
      terBp: 17,
      fallbackQuoteId: 'SYN-FALLBACK',
      quoteExchange: 'SYN',
      quoteAdjusted: true,
      pricesEnabled: false,
      benchmark: 'SYN-BENCHMARK',
    });
    const undone = await call('POST', '/undo', { groupId: edited.body['groupId'] });
    expect(undone.status).toBe(200);
    expect((await call('GET', `/securities/${id}`)).body['security']).toMatchObject({
      name: 'Musterinstrument',
      kind: 'etf',
      currency: 'EUR',
      isin: 'XX0000000001',
      symbol: 'SYN-ONE',
      assetClassId: null,
      terBp: 17,
      pricesEnabled: false,
    });
    expect((await call('POST', '/undo', { groupId: undone.body['groupId'] })).status).toBe(200);
    expect((await call('GET', `/securities/${id}`)).body['security'].name).toBe(
      'Musterinstrument neu',
    );
    const another = await call('POST', '/securities', { name: 'Leer', kind: 'other' });
    const creationUndo = await call('POST', '/undo', { groupId: another.body['groupId'] });
    expect((await call('GET', `/securities/${another.body['security'].id}`)).status).toBe(404);
    expect((await call('POST', '/undo', { groupId: creationUndo.body['groupId'] })).status).toBe(
      200,
    );
    expect(
      (await call('GET', `/securities/${another.body['security'].id}`)).body['security'].name,
    ).toBe('Leer');
  });

  it('instrument metadata list, creation and editing require a session', async () => {
    const locked = caller(
      createApp({
        webDir,
        ledger: { db, today: () => TODAY },
        auth: { ...signedIn, requireSession: async (c) => c.json({ error: 'unauthorized' }, 401) },
      }),
    );
    expect((await locked('GET', '/securities')).status).toBe(401);
    expect((await locked('POST', '/securities', { name: 'Leer', kind: 'other' })).status).toBe(401);
    expect((await locked('PATCH', '/securities/example', { name: 'Leer' })).status).toBe(401);
  });

  it('asset classes and targets: Σ = 10 000 bp, versioned, class in use cannot be deleted', async () => {
    const welt = (await call('POST', '/asset-classes', { name: 'Aktien Welt', sortOrder: 1 })).body[
      'assetClass'
    ];
    const em = (await call('POST', '/asset-classes', { name: 'Schwellenländer', sortOrder: 2 }))
      .body['assetClass'];
    const bad = await call('PUT', '/asset-classes/targets', {
      validFrom: '2026-01-01',
      targets: [{ assetClassId: welt.id, targetShareBp: 9_000 }],
    });
    expect(bad.status).toBe(400);
    expect(bad.body['message']).toContain('Erforderlich sind genau 100,00 %');
    const ok = await call('PUT', '/asset-classes/targets', {
      validFrom: '2026-01-01',
      targets: [
        { assetClassId: welt.id, targetShareBp: 8_800, bandBp: 500 },
        { assetClassId: em.id, targetShareBp: 1_200 },
      ],
    });
    expect(ok.status).toBe(200);
    expect(ok.body['version'].sumBp).toBe(10_000);
    const list = await call('GET', '/asset-classes');
    expect(list.body['assetClasses'].map((c: any) => [c.name, c.target.targetShareBp])).toEqual([
      ['Aktien Welt', 8_800],
      ['Schwellenländer', 1_200],
    ]);
    expect((await call('GET', '/asset-classes/targets')).body['versions']).toHaveLength(1);
    expect(
      (
        await call('PUT', '/asset-classes/targets', {
          validFrom: '2026-02-30',
          targets: [{ assetClassId: welt.id, targetShareBp: 10_000 }],
        })
      ).status,
    ).toBe(400);
    await call('POST', '/securities', { name: 'ETF', kind: 'etf', assetClassId: em.id });
    expect((await call('DELETE', `/asset-classes/${em.id}`)).status).toBe(409);
    expect((await call('DELETE', '/asset-classes/targets/2026-01-01')).status).toBe(200);
    expect((await call('DELETE', '/asset-classes/targets/2026-01-01')).status).toBe(404);
  });

  it('PR4 class validation, archived reads, complete target metadata/tiers and atomic retirement use audited API paths', async () => {
    const invalid = await call('POST', '/asset-classes', { name: ' ' });
    expect(invalid.status).toBe(400);
    expect(invalid.body['message']).toContain('Namen');
    const first = await call('POST', '/asset-classes', { name: '  Klasse A  ', sortOrder: 2 });
    const second = await call('POST', '/asset-classes', { name: 'Klasse B', sortOrder: 1 });
    const a = first.body['assetClass'].id,
      b = second.body['assetClass'].id;
    expect(first.body['assetClass'].name).toBe('Klasse A');
    const duplicate = await call('POST', '/asset-classes', { name: 'klasse a' });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body['message']).toContain('bereits vorhanden');
    const targets = [{ assetClassId: a, targetShareBp: 10000, bandBp: 0, bandMode: 'custom' }];
    const future = await call('PUT', '/asset-classes/targets', {
      validFrom: '2050-01-01',
      label: '  Strategie  ',
      reason: '  Synthetisch  ',
      targets,
      tiers: [
        { upToCents: 1000000, targets },
        { upToCents: null, targets: [{ assetClassId: b, targetShareBp: 10000 }] },
      ],
    });
    expect(future.status).toBe(200);
    expect(future.body['version']).toMatchObject({
      label: 'Strategie',
      reason: 'Synthetisch',
      auditGroupId: future.body['groupId'],
    });
    const blocked = await call('DELETE', `/asset-classes/${a}`);
    expect(blocked.status).toBe(409);
    expect(blocked.body['message']).toContain('zukünftige Sollquote');
    expect(
      (
        await call('PUT', '/asset-classes/targets', {
          validFrom: '2050-01-01',
          targets,
          tiers: [{ upToCents: 0.5, targets }],
        })
      ).status,
    ).toBe(400);
    await call('DELETE', '/asset-classes/targets/2050-01-01');
    await call('PUT', '/asset-classes/targets', { validFrom: TODAY, targets });
    const retired = await call('PUT', '/asset-classes/targets', {
      validFrom: TODAY,
      targets: [{ assetClassId: b, targetShareBp: 10000 }],
      archiveClassId: a,
    });
    expect(retired.status).toBe(200);
    expect(
      (await call('GET', '/asset-classes')).body['assetClasses'].map((c: any) => c.id),
    ).toEqual([b]);
    expect((await call('GET', '/asset-classes?deleted=1')).body['assetClasses']).toHaveLength(2);
    const settings = await call('GET', '/asset-classes/settings');
    expect(settings.status).toBe(200);
    expect(settings.body['classes'].find((c: any) => c.id === a).deletedAt).not.toBeNull();
    expect((await call('POST', `/asset-classes/${a}/restore`)).status).toBe(200);
  });

  it('trades: units rule, settlement booking, decimal units, undo, import key, filters', async () => {
    const sec = (await call('POST', '/securities', { name: 'Welt-ETF', kind: 'etf' })).body[
      'security'
    ];
    const buy = await call('POST', '/trades', {
      securityId: sec.id,
      accountId: 'depot',
      date: '2026-03-02',
      kind: 'buy',
      units: '2.5',
      amountCents: 50_000,
      feeCents: 100,
      importKey: 'k1',
    });
    expect(buy.status).toBe(201);
    expect(buy.body['trade']).toMatchObject({ unitsE8: 250_000_000, amountCents: 50_000 });
    expect(buy.body['bookingId']).toEqual(expect.any(String));
    const booking = await app_get(call, `/bookings/${buy.body['bookingId']}`);
    expect(booking.amountCents).toBe(-50_100);
    const repeat = await call('POST', '/trades', {
      securityId: sec.id,
      accountId: 'depot',
      date: '2026-03-02',
      kind: 'buy',
      units: '2.5',
      amountCents: 50_000,
      feeCents: 100,
      importKey: 'k1',
    });
    expect(repeat.status).toBe(200);
    expect(repeat.body['duplicate']).toBe(true);

    // Validation.
    const wrongSign = await call('POST', '/trades', {
      securityId: sec.id,
      accountId: 'depot',
      date: '2026-03-03',
      kind: 'sell',
      units: '1',
      amountCents: 100,
    });
    expect(wrongSign.status).toBe(400);
    expect(wrongSign.body['message']).toMatch(/negative/);
    expect(
      (
        await call('POST', '/trades', {
          securityId: sec.id,
          accountId: 'depot',
          date: '2026-03-03',
          kind: 'buy',
          units: '1',
          unitsE8: 1,
          amountCents: 100,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('POST', '/trades', {
          securityId: sec.id,
          accountId: 'giro',
          date: '2026-03-03',
          kind: 'buy',
          units: '1',
          amountCents: 100,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('POST', '/trades', {
          securityId: 'nope',
          accountId: 'depot',
          date: '2026-03-03',
          kind: 'buy',
          units: '1',
          amountCents: 100,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call('POST', '/trades', {
          securityId: sec.id,
          accountId: 'depot',
          date: '2026-13-03',
          kind: 'buy',
          units: '1',
          amountCents: 100,
        })
      ).status,
    ).toBe(400);

    // Filters.
    await call('POST', '/trades', {
      securityId: sec.id,
      accountId: 'depot',
      date: '2026-04-02',
      kind: 'sell',
      units: '-1',
      amountCents: 20_000,
    });
    expect((await call('GET', '/trades')).body['trades']).toHaveLength(2);
    expect((await call('GET', '/trades?from=2026-04-01')).body['trades']).toHaveLength(1);
    expect(
      (await call('GET', `/trades?account=depot&security=${sec.id}&to=2026-03-31`)).body['trades'],
    ).toHaveLength(1);
    expect((await call('GET', '/trades?account=giro')).body['trades']).toHaveLength(0);

    // Patch, then undo the patch as one action.
    const patched = await call('PATCH', `/trades/${buy.body['trade'].id}`, { amountCents: 40_000 });
    expect(patched.status).toBe(200);
    expect((await app_get(call, `/bookings/${buy.body['bookingId']}`)).amountCents).toBe(-40_100);
    const undone = await call('POST', '/undo', { groupId: patched.body['groupId'] });
    expect(undone.status).toBe(200);
    expect((await app_get(call, `/bookings/${buy.body['bookingId']}`)).amountCents).toBe(-50_100);

    // Delete a trade: its booking goes, undo brings both back.
    const del = await call('DELETE', `/trades/${buy.body['trade'].id}`);
    expect(del.status).toBe(200);
    expect((await call('GET', '/trades')).body['trades']).toHaveLength(1);
    expect((await call('GET', `/bookings/${buy.body['bookingId']}`)).status).toBe(404);
    await call('POST', '/undo', { groupId: del.body['groupId'] });
    expect((await call('GET', '/trades')).body['trades']).toHaveLength(2);
    expect((await call('GET', `/bookings/${buy.body['bookingId']}`)).status).toBe(200);
  });

  it('bulk booking deletes skip a trade settlement and still apply unrelated selections', async () => {
    const sec = (await call('POST', '/securities', { name: 'Welt-ETF', kind: 'etf' })).body[
      'security'
    ];
    const trade = await call('POST', '/trades', {
      securityId: sec.id,
      accountId: 'depot',
      date: '2026-03-02',
      kind: 'buy',
      units: '1',
      amountCents: 10_000,
    });
    const settlementId = trade.body['bookingId'] as string;
    const plain = await call('POST', '/bookings', {
      type: 'booking',
      accountId: 'giro',
      date: '2026-03-02',
      amountCents: -1_000,
      categoryId: null,
    });
    const plainId = plain.body['id'] as string;

    const result = await call('POST', '/bookings/bulk', {
      action: 'delete',
      ids: [settlementId, plainId],
    });
    expect(result.status).toBe(200);
    expect(result.body['changed']).toEqual([plainId]);
    expect(result.body['skipped']).toMatchObject([{ id: settlementId, reason: 'invalid' }]);
    expect((await call('GET', `/bookings/${settlementId}`)).status).toBe(200);
    expect((await call('GET', `/bookings/${plainId}`)).status).toBe(404);
  });

  it('savings plans: create, change with history, end, executions and apply with an inbox item', async () => {
    const sec = (
      await call('POST', '/securities', { name: 'Welt-ETF', kind: 'etf', assetClassId: null })
    ).body['security'];
    const created = await call('POST', '/savings-plans', {
      securityId: sec.id,
      accountId: 'depot',
      sourceAccountId: 'giro',
      amountCents: 30_000,
      dayOfMonth: 15,
      validFrom: '2026-01-01',
    });
    expect(created.status).toBe(201);
    const id = created.body['plan'].id;
    expect(
      (
        await call('POST', '/savings-plans', {
          securityId: sec.id,
          accountId: 'depot',
          amountCents: 100,
          dayOfMonth: 1,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await call('POST', '/savings-plans', {
          securityId: sec.id,
          accountId: 'depot',
          amountCents: 0,
          dayOfMonth: 1,
        })
      ).status,
    ).toBe(400);

    // Executions: the 15th of August has no buy, the window has passed (today is 17.09.).
    const exec = await call('GET', '/savings-plans/executions?month=2026-08');
    expect(exec.body['executions']).toMatchObject([{ date: '2026-08-15', status: 'missing' }]);
    await call('POST', '/trades', {
      securityId: sec.id,
      accountId: 'depot',
      date: '2026-08-16',
      kind: 'buy',
      units: '1',
      amountCents: 30_000,
    });
    expect(
      (await call('GET', '/savings-plans/executions?month=2026-08')).body['executions'][0].status,
    ).toBe('executed');

    // A change without a day starts at the next execution day.
    const changed = await call('PATCH', `/savings-plans/${id}`, { amountCents: 10_000 });
    expect(changed.body['plan']).toMatchObject({ amountCents: 10_000, validFrom: '2026-10-15' });
    const all = await call('GET', '/savings-plans?ended=1');
    expect(all.body['plans'].map((p: any) => [p.amountCents, p.validTo])).toEqual([
      [30_000, '2026-10-14'],
      [10_000, null],
    ]);
    expect((await call('PATCH', `/savings-plans/${id}`, { amountCents: 1 })).status).toBe(404);
    const newId = changed.body['plan'].id;
    const ended = await call('POST', `/savings-plans/${newId}/end`, { to: '2026-12-31' });
    expect(ended.body['plan'].validTo).toBe('2026-12-31');
    expect((await call('GET', '/savings-plans')).body['plans']).toEqual([]);
    // The executed holding has no quote yet: it is valued at its cost, not refused.
    const unquoted = await call('POST', '/savings-plans/apply');
    expect(unquoted.status).toBe(200);
    expect(
      (await call('PUT', `/securities/${sec.id}/prices/2026-08-16`, { price: '300' })).status,
    ).toBe(200);
    // Nothing to apply without open plans.
    const apply = await call('POST', '/savings-plans/apply');
    expect(apply.status).toBe(200);
    expect(apply.body['changes']).toEqual([]);
    expect(apply.body['inboxItemId']).toBeNull();
    expect((await call('DELETE', `/savings-plans/${newId}`)).status).toBe(200);
  });

  it('GET /portfolio on an empty portfolio answers without history', async () => {
    const res = await call('GET', '/portfolio');
    expect(res.status).toBe(200);
    expect(res.body['portfolio']).toMatchObject({
      valueCents: 0,
      performance: null,
      positions: [],
    });
  });

  it('GET /portfolio keeps a documented realized gain after the only position is fully sold', async () => {
    const sec = (await call('POST', '/securities', { name: 'Muster-ETF', kind: 'etf' })).body[
      'security'
    ];
    expect(
      (await call('PUT', `/securities/${sec.id}/prices/2026-08-31`, { price: '100' })).status,
    ).toBe(200);
    await call('POST', '/trades', {
      securityId: sec.id,
      accountId: 'depot',
      date: '2026-09-01',
      kind: 'buy',
      units: '1',
      amountCents: 10_000,
    });
    await call('POST', '/trades', {
      securityId: sec.id,
      accountId: 'depot',
      date: '2026-09-10',
      kind: 'sell',
      units: '-1',
      amountCents: 12_000,
    });

    const res = await call('GET', '/portfolio?period=1J&view=securities&history=contributions');
    expect(res.status).toBe(200);
    expect(res.body['portfolio']).toMatchObject({
      view: 'securities',
      realizedGainCents: 2_000,
      realizedGainComplete: true,
      positions: [],
    });
    expect(res.body['portfolio'].contributionHistory).toMatchObject({
      from: '2026-08-31',
      startValueCents: 0,
      endValueCents: 0,
      contributionsCents: -2_000,
      gainCents: 2_000,
    });
    expect(
      res.body['portfolio'].contributionHistory.daily.find((p: any) => p.date === '2026-09-09'),
    ).toEqual({ date: '2026-09-09', valueCents: 10_000, investedCents: 10_000 });
    expect(
      res.body['portfolio'].contributionHistory.daily.find((p: any) => p.date === '2026-09-10'),
    ).toEqual({ date: '2026-09-10', valueCents: 0, investedCents: -2_000 });
    expect(res.body['portfolio'].contributionHistory.months[0]).toMatchObject({
      from: '2026-08-31',
      startValueCents: 0,
      inflowsCents: 10_000,
      outflowsCents: -12_000,
      contributionsCents: -2_000,
      gainCents: 2_000,
      valueCents: 0,
      investedCents: -2_000,
    });
  });

  it('GET /portfolio uses gross execution prices without estimate flags', async () => {
    const sec = (await call('POST', '/securities', { name: 'Musterinstrument', kind: 'etf' })).body[
      'security'
    ];
    await call('POST', '/trades', {
      securityId: sec.id,
      accountId: 'depot',
      date: '2026-09-01',
      kind: 'buy',
      units: '1',
      amountCents: 10_000,
      feeCents: 100,
    });

    const res = await call('GET', '/portfolio?period=1J&view=securities');
    expect(res.status).toBe(200);
    expect(res.body['portfolio']).toMatchObject({ valueCents: 10_000 });
    expect(res.body['portfolio'].positions).toEqual([
      expect.objectContaining({ securityId: sec.id, costCents: 10_100, gainCents: -100 }),
    ]);
    expect(res.body['incomplete']).toBeUndefined();

    const report = await call('GET', '/portfolio?period=1J&view=securities&history=contributions');
    expect(report.status).toBe(200);
    expect(report.body['portfolio']).toBeDefined();
    expect(report.body['incomplete']).toBeUndefined();
  });

  it('the contribution series stays unavailable when a security quote needs a missing FX rate', async () => {
    const sec = (
      await call('POST', '/securities', {
        name: 'CHF Instrument',
        kind: 'etf',
        currency: 'CHF',
      })
    ).body['security'];
    await call('PUT', `/securities/${sec.id}/prices/2026-08-31`, { price: '120' });
    await call('POST', '/trades', {
      securityId: sec.id,
      accountId: 'depot',
      date: '2026-09-01',
      kind: 'buy',
      units: '1',
      amountCents: 12_000,
    });

    const res = await call('GET', '/portfolio?period=1J&view=securities&history=contributions');
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({
      error: 'valuation_unavailable',
      missingFxCurrencies: ['CHF'],
    });
    expect(res.body['portfolio']).toBeUndefined();
  });

  it('rejects an unsafe cumulative cent total instead of serializing an inexact report', async () => {
    const sec = (await call('POST', '/securities', { name: 'Large ETF', kind: 'etf' })).body[
      'security'
    ];
    await call('PUT', `/securities/${sec.id}/prices/2026-08-31`, { price: '1' });
    for (const date of ['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04', '2026-09-05']) {
      await call('POST', '/trades', {
        securityId: sec.id,
        accountId: 'depot',
        date,
        kind: 'buy',
        units: '1',
        amountCents: 100,
      });
    }
    // The API refuses such an amount since #1499 (F20); an older row must still not be summed.
    db.update(schema.trade)
      .set({ amountCents: 2_500_000_000_000_000 })
      .where(eq(schema.trade.securityId, sec.id))
      .run();

    const res = await call('GET', '/portfolio?period=1J&history=contributions');
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ error: 'calculation_limit' });
    expect(res.body['portfolio']).toBeUndefined();
  });
});

async function app_get(call: ReturnType<typeof caller>, path: string) {
  const res = await call('GET', path);
  expect(res.status).toBe(200);
  return res.body['booking'] as Record<string, any>;
}
