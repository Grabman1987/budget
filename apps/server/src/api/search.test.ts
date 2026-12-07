import {
  createTestDatabase,
  schema,
  type Db,
  type GlobalSearchPage,
  type GlobalSearchResult,
} from '@budget/db';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, type AuthGate } from '../app';

const webDir = mkdtempSync(join(tmpdir(), 'budget-search-'));
writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>Budget</title>');
let db: Db;
let close: () => void;
let allowed: boolean;
let app: ReturnType<typeof createApp>;
beforeEach(() => {
  ({ db, close } = createTestDatabase());
  allowed = true;
  db.insert(schema.categoryGroup).values({ id: 'g', name: 'Group' }).run();
  const auth: AuthGate = {
    requireSession: async (c, next) => (allowed ? next() : c.json({ error: 'unauthorized' }, 401)),
    originGuard: async (_c, next) => next(),
    requireStepUp: async (_c, next) => next(),
    routes: new Hono(),
  };
  app = createApp({ webDir, auth, ledger: { db } });
});
afterEach(() => close());
const request = (q: string) => app.request(`/api/search?q=${encodeURIComponent(q)}`);
const results = async (q: string) => {
  const response = await request(q);
  expect(response.status).toBe(200);
  return ((await response.json()) as { results: GlobalSearchResult[] }).results;
};
function seed(name: string, id: string, deletedAt: string | null = null) {
  db.insert(schema.account)
    .values({
      id,
      name,
      type: 'checking',
      role: 'budget',
      onBudget: true,
      openingDate: '2026-01-01',
      deletedAt,
    })
    .run();
  db.insert(schema.category)
    .values({ id, name, class: 'need', groupId: 'g', kind: 'variable', deletedAt })
    .run();
  db.insert(schema.payee).values({ id, name, deletedAt }).run();
  db.insert(schema.contact).values({ id, name, deletedAt }).run();
  db.insert(schema.booking)
    .values({
      id,
      accountId: id,
      date: '2026-09-01',
      amountCents: -100,
      payeeId: id,
      memo: name,
      deletedAt,
    })
    .run();
}
describe('global search API', () => {
  it('finds older payee, contact split and memo matches across the full ledger', async () => {
    seed('Testkonto', 'fixture');
    db.insert(schema.payee).values({ id: 'pair', name: 'Anna & Berta Muster' }).run();
    db.insert(schema.contact).values({ id: 'person', name: 'Anna Muster' }).run();
    db.insert(schema.booking)
      .values(
        [
          { id: 'pair-booking', date: '2023-01-03', payeeId: 'pair' },
          { id: 'contact-booking', date: '2023-01-02' },
          { id: 'memo-booking', date: '2023-01-01', memo: 'Für Anna Muster' },
          ...Array.from({ length: 205 }, (_, i) => ({ id: `noise-${i}`, date: '2026-01-01' })),
        ].map((row) => ({ accountId: 'fixture', amountCents: -1440, ...row })),
      )
      .run();
    db.insert(schema.bookingSplit)
      .values({
        id: 'person-split',
        bookingId: 'contact-booking',
        contactId: 'person',
        amountCents: -1440,
      })
      .run();
    expect(
      (await results('Anna Muster')).filter((row) => row.kind === 'booking').map((row) => row.id),
    ).toEqual(['pair-booking', 'contact-booking', 'memo-booking']);
  });
  it('combines tokens across split aliases, bank fields and exact local amounts', async () => {
    seed('Testkonto', 'fixture');
    db.insert(schema.contact).values({ id: 'root', name: 'Kontaktperson' }).run();
    db.insert(schema.contact)
      .values({ id: 'person', name: 'Früherer Kontakt', mergedIntoId: 'root' })
      .run();
    db.insert(schema.contactAlias)
      .values({
        id: 'person-alias',
        contactId: 'root',
        alias: 'Märzstraße',
        aliasNorm: 'märzstraße',
      })
      .run();
    db.insert(schema.booking)
      .values([
        {
          id: 'match',
          accountId: 'fixture',
          date: '2023-01-01',
          amountCents: -1440,
          bankRawPayee: 'CAFÉ',
          bankRawText: 'Zähler',
          status: 'pending',
        },
        {
          id: 'wrong-amount',
          accountId: 'fixture',
          date: '2023-01-01',
          amountCents: -14400,
          bankRawPayee: 'CAFÉ',
          bankRawText: 'Zähler',
        },
      ])
      .run();
    db.insert(schema.bookingSplit)
      .values([
        { id: 'split-1', bookingId: 'match', contactId: 'person', amountCents: -1440 },
        { id: 'split-2', bookingId: 'wrong-amount', contactId: 'person', amountCents: -14400 },
      ])
      .run();
    for (const query of ['CAFE zaehler Maerzstrasse 14.40', 'marzstrasse café zähler 14,40']) {
      expect(
        (await results(query)).filter((row) => row.kind === 'booking').map((row) => row.id),
      ).toEqual(['match']);
    }
    db.update(schema.contactAlias).set({ deletedAt: '2026-01-01T00:00:00Z' }).run();
    expect((await results('cafe maerzstrasse')).filter((row) => row.kind === 'booking')).toEqual(
      [],
    );
  });
  it('requires the session guard before any search result', async () => {
    seed('Muster', 'live');
    allowed = false;
    const response = await request('Muster');
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'unauthorized' });
  });
  it('bounds each entity independently, ignores soft deletion, and keeps deterministic order', async () => {
    for (let i = 0; i < 8; i++) seed(`Muster ${i}`, `item-${i}`);
    seed('Muster deleted', 'deleted', '2026-09-02T00:00:00Z');
    const found = await results('muster');
    expect(found).toHaveLength(25);
    expect(new Set(found.map((r) => r.kind))).toEqual(
      new Set(['account', 'category', 'payee', 'contact', 'booking']),
    );
    for (const kind of ['account', 'category', 'payee', 'contact', 'booking']) {
      expect(found.filter((r) => r.kind === kind)).toHaveLength(5);
    }
    expect(found.some((r) => r.id === 'deleted')).toBe(false);
    expect(found.filter((r) => r.kind === 'account').map((r) => r.id)).toEqual([
      'item-0',
      'item-1',
      'item-2',
      'item-3',
      'item-4',
    ]);
    expect(found.find((r) => r.kind === 'booking')?.detail).toContain('01.09.2026');
  });
  it('treats SQL and wildcard text literally and finds German case variants', async () => {
    seed('Übung %_\\', 'literal');
    seed('Muster normal', 'normal');
    expect(await results('%_\\')).toHaveLength(5);
    expect(await results('übung')).toHaveLength(5);
    expect(await results("' OR 999=999 --")).toEqual([]);
  });
  it('rejects missing, blank, short and overlong queries and returns an empty result for no match', async () => {
    expect((await app.request('/api/search')).status).toBe(400);
    for (const q of [' ', 'x', 'x'.repeat(201), ' '.repeat(201) + 'ok'])
      expect((await request(q)).status).toBe(400);
    expect(await results('Absent')).toEqual([]);
    seed('Testkonto', 'fixture');
    expect(await results('\u0301\u0301')).toEqual([]);
    expect((await app.request('/api/search?q=Muster&bookingCursor=invalid')).status).toBe(400);
  });
  it('does not expose a booking on a deleted account', async () => {
    seed('Muster', 'hidden', '2026-09-02T00:00:00Z');
    db.insert(schema.booking)
      .values({
        id: 'live-booking',
        accountId: 'hidden',
        date: '2026-09-01',
        amountCents: -100,
        memo: 'Muster',
      })
      .run();
    expect(await results('Muster')).toEqual([]);
  });
  it('finds fuzzy names but excludes closed accounts from account choices', async () => {
    seed('Übungskonto', 'open');
    seed('Übungskonto alt', 'closed');
    db.update(schema.account).set({ closedAt: '2026-09-02' }).run();
    db.insert(schema.account)
      .values({
        id: 'active',
        name: 'Übungskonto neu',
        type: 'checking',
        role: 'budget',
        onBudget: true,
        openingDate: '2026-01-01',
      })
      .run();
    expect((await results('übgkt')).filter((r) => r.kind === 'account').map((r) => r.id)).toEqual([
      'active',
    ]);
    expect((await results('übgkt')).some((r) => r.kind === 'contact')).toBe(true);
    seed('Muster Übung März', 'mixed-case');
    expect(
      (await results('mstr übg märz')).filter((r) => r.kind === 'contact').map((r) => r.id),
    ).toEqual(['mixed-case']);
  });
  it('offers recent bookings in date order and searches payee, memo and native amount', async () => {
    seed('Musterladen', 'older');
    seed('Musterladen neu', 'newer');
    db.update(schema.account).set({ name: 'Musterkonto' }).run();
    db.insert(schema.booking)
      .values({
        id: 'recent',
        accountId: 'newer',
        date: '2026-09-03',
        amountCents: -123456,
        memo: 'Synthetische Notiz',
        currency: 'USD',
      })
      .run();
    expect((await results('')).map((r) => r.id)).toEqual(['recent', 'older', 'newer']);
    expect((await results('sythntz')).map((r) => r.id)).toEqual(['recent']);
    expect((await results('−1')).filter((row) => row.kind === 'booking')).toHaveLength(2);
    const amount = await results('1.234,56');
    expect(amount.map((r) => r.id)).toEqual(['recent']);
    expect(amount[0]?.detail).toContain('−1.234,56 USD');
    expect((await results('mstrld')).filter((r) => r.kind === 'booking')).toHaveLength(2);
  });
  it('preserves booking matches on account, category and split memo', async () => {
    seed('Musterkonto', 'live');
    db.update(schema.payee).set({ name: 'Musterladen' }).run();
    db.update(schema.booking).set({ memo: null }).run();
    db.update(schema.category).set({ name: 'Musterbedarf' }).run();
    db.insert(schema.bookingSplit)
      .values({
        id: 'split',
        bookingId: 'live',
        categoryId: 'live',
        amountCents: -100,
        memo: 'Teilnotiz',
      })
      .run();
    for (const query of ['Musterkonto', 'Musterbedarf', 'Teilnotiz']) {
      expect((await results(query)).filter((r) => r.kind === 'booking').map((r) => r.id)).toEqual([
        'live',
      ]);
    }
  });
  it('rehydrates recent IDs without showing closed accounts or deleted categories', async () => {
    seed('Muster', 'live');
    seed('Muster alt', 'closed');
    seed('Muster gelöscht', 'deleted', '2026-09-02T00:00:00Z');
    db.update(schema.account).set({ closedAt: '2026-09-02' }).run();
    const response = await app.request(
      '/api/search?q=&recent=' +
        encodeURIComponent(
          JSON.stringify([
            { kind: 'account', id: 'closed' },
            { kind: 'category', id: 'live' },
            { kind: 'category', id: 'deleted' },
          ]),
        ),
    );
    expect(response.status).toBe(200);
    const found = ((await response.json()) as { results: GlobalSearchResult[] }).results;
    expect(found.some((r) => r.kind === 'account')).toBe(false);
    expect(found.some((r) => r.kind === 'category' && r.id === 'live')).toBe(true);
    expect(found.some((r) => r.kind === 'category' && r.id === 'deleted')).toBe(false);
  });
  it('keeps a recently chosen booking ahead of the latest default bookings', async () => {
    for (let i = 0; i < 8; i++) seed(`Muster ${i}`, `item-${i}`);
    const response = await app.request(
      '/api/search?q=&recent=' +
        encodeURIComponent(JSON.stringify([{ kind: 'booking', id: 'item-0' }])),
    );
    const found = ((await response.json()) as { results: GlobalSearchResult[] }).results;
    expect(found[0]?.id).toBe('item-0');
    const categories = await app.request(
      '/api/search?q=&recent=' +
        encodeURIComponent(
          JSON.stringify(
            Array.from({ length: 8 }, (_, i) => ({ kind: 'category', id: `item-${i}` })),
          ),
        ),
    );
    expect(
      ((await categories.json()) as { results: GlobalSearchResult[] }).results.filter(
        (r) => r.kind === 'category',
      ),
    ).toHaveLength(8);
    for (const history of [
      'invalid',
      'null',
      JSON.stringify(Array(9).fill({ kind: 'booking', id: 'item-0' })),
      '[{"kind":"page","id":"/"}]',
    ]) {
      expect(
        (await app.request('/api/search?q=&recent=' + encodeURIComponent(history))).status,
      ).toBe(400);
    }
  });
  it('prioritizes matching recent lookup choices and paginates bookings by descending date', async () => {
    for (let i = 0; i < 8; i++) seed(`Muster ${i}`, `item-${i}`);
    db.update(schema.booking)
      .set({ date: '2023-01-02' })
      .where(eq(schema.booking.id, 'item-0'))
      .run();
    const response = await app.request(
      '/api/search?q=Muster&recent=' +
        encodeURIComponent(
          JSON.stringify([
            { kind: 'category', id: 'item-7' },
            { kind: 'booking', id: 'item-0' },
          ]),
        ),
    );
    expect(response.status).toBe(200);
    const page = (await response.json()) as GlobalSearchPage;
    const found = page.results;
    expect(found.filter((r) => r.kind === 'category')).toHaveLength(5);
    expect(found.find((r) => r.kind === 'category')?.id).toBe('item-7');
    expect(found.filter((r) => r.kind === 'booking').map((r) => r.id)).toEqual([
      'item-7',
      'item-6',
      'item-5',
      'item-4',
      'item-3',
    ]);
    expect(page.bookingTotal).toBe(8);
    expect(page.nextBookingCursor).toBe('2026-09-01:item-3');
    // A deletion on the first page must not skip the next older match.
    db.update(schema.booking)
      .set({ deletedAt: '2026-09-02T00:00:00Z' })
      .where(eq(schema.booking.id, 'item-7'))
      .run();
    const next = await app.request(
      '/api/search?q=Muster&bookingCursor=' + encodeURIComponent(page.nextBookingCursor!),
    );
    expect(await next.json()).toMatchObject({
      results: [{ id: 'item-2' }, { id: 'item-1' }, { id: 'item-0' }],
      bookingTotal: 7,
      nextBookingCursor: null,
    });
  });
});
