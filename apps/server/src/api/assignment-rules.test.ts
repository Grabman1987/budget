/* eslint-disable @typescript-eslint/no-explicit-any -- Inspect JSON API boundary. */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  createBooking,
  accountBalances,
  createTestDatabase,
  getBooking,
  listAssignmentRules,
  schema,
  undo,
  mergePayees,
  mergeCategories,
  suggestedBankPayee,
  readAssignmentCandidate,
  readBookingAssignments,
  type OpenedDatabase,
} from '@budget/db';
import { type AssignmentRuleInput } from '@budget/domain';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedBasics } from '../../../../packages/db/src/repos/test-helpers';
import { recordBookingReview } from '../../../../packages/db/src/repos/booking-review';
import { createApp, type AuthGate } from '../app';
import { BankSync } from '../bank-sync/service';
import { bankSecretBox } from '../bank-sync/secrets';
import type { BankProvider } from '../bank-sync/provider';
import { withContactNote } from './contact-note-fixture';

let opened: OpenedDatabase, app: ReturnType<typeof createApp>, sync: BankSync;
let authenticated: boolean;
const today = '2026-10-02';
const input: AssignmentRuleInput = {
  name: 'Shop zuordnen',
  enabled: true,
  automatic: false,
  match: { mode: 'all', conditions: [{ type: 'contains', text: 'Shop A' }] },
  actions: { payeeId: 'p1', categoryId: 'essen', memo: 'Prüfnotiz', flag: 'blue' },
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(today + 'T12:00:00Z'));
  opened = createTestDatabase();
  seedBasics(opened.db);
  authenticated = true;
  const auth: AuthGate = {
    routes: new Hono(),
    originGuard: async (c, next) =>
      c.req.method === 'GET' || c.req.header('origin') === 'https://budget.example'
        ? next()
        : c.json({ error: 'origin_rejected' }, 403),
    requireSession: async (c, next) =>
      authenticated ? next() : c.json({ error: 'unauthorized' }, 401),
    requireStepUp: async (_c, next) => next(),
  };
  const provider = {} as BankProvider; // Confirmation uses only the staged synthetic rows.
  sync = new BankSync(
    opened.db,
    provider,
    bankSecretBox('ef'.repeat(32)),
    'https://budget.example',
    () => new Date(today + 'T12:00:00Z'),
  );
  app = createApp({
    webDir: 'test-results/no-web',
    auth,
    ledger: { db: opened.db, bankSync: sync, today: () => today },
  });
});
afterEach(() => {
  opened.close();
  vi.useRealTimers();
});
async function call(
  method: string,
  path: string,
  body?: unknown,
  origin = 'https://budget.example',
) {
  const response = await app.request('/api' + path, {
    method,
    headers: { origin, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(withContactNote(method, path, body)) }),
  });
  return { status: response.status, body: (await response.json()) as any };
}
function candidate(
  memo = 'SEPA-Lastschrift Shop A Ref: SYN-42',
  accountId = 'giro',
  amountCents = -1201,
) {
  const id = randomUUID();
  opened.db
    .insert(schema.bankSyncCandidate)
    .values({ id, accountId, dedupeKey: id, date: today, amountCents, currency: 'EUR', memo })
    .run();
  opened.db
    .insert(schema.inboxItem)
    .values({
      id,
      kind: 'import',
      title: 'Bankumsatz prüfen',
      refType: 'bank-sync-candidate',
      refId: id,
    })
    .run();
  return id;
}
const SOURCE = 'bulk-source';
function bulkSource(id = SOURCE) {
  opened.db
    .insert(schema.bankSyncConsent)
    .values({
      id: 'consent-' + id,
      initiator: 'synthetic',
      stateHash: 'state-' + id,
      expiresAt: '2026-11-01T00:00:00Z',
      label: 'Bank A',
      nextRunAt: '2026-10-02T00:00:00Z',
    })
    .run();
  opened.db
    .insert(schema.bankSyncAccount)
    .values({
      id,
      consentId: 'consent-' + id,
      secret: 'synthetic-encrypted-placeholder',
      label: 'Konto ' + id,
      currency: 'EUR',
      accountId: 'giro',
    })
    .run();
  return id;
}
function bulkCandidate(memo?: string, amountCents?: number, sourceId = SOURCE) {
  if (
    !opened.db
      .select()
      .from(schema.bankSyncAccount)
      .where(eq(schema.bankSyncAccount.id, sourceId))
      .get()
  )
    bulkSource(sourceId);
  const id = candidate(memo, 'giro', amountCents);
  opened.db
    .update(schema.bankSyncCandidate)
    .set({ sourceId })
    .where(eq(schema.bankSyncCandidate.id, id))
    .run();
  return id;
}
function bankBooking(amountCents: number, memo: string, sourceId = SOURCE) {
  return createBooking(
    opened.db,
    {
      accountId: 'giro',
      date: today,
      amountCents,
      memo,
      status: 'pending',
      source: 'bank',
      importKey: 'bank-sync:' + randomUUID(),
      bankRawText: memo,
      bankSourceId: sourceId,
      splits: [{ amountCents }],
    },
    { actor: 'test' },
  );
}
function candidateRule(id: string, name?: string) {
  const review = readAssignmentCandidate(opened.db, id);
  const rule = name ? review.suggestions.find((r) => r.name === name)! : review.suggestions[0]!;
  return {
    type: 'candidate',
    id,
    suggestion: {
      action: 'rule',
      ruleId: rule.id,
      revision: rule.revision,
      candidateRevision: review.candidateRevision,
    },
  };
}
const bulk = (
  action: 'dismiss' | 'confirm',
  rows: unknown[],
  expectedChanged: number,
  sourceId: string | null = SOURCE,
) =>
  call('POST', '/bank-sync/inbox/bulk', {
    action,
    ...(sourceId === null ? {} : { sourceId }),
    expectedChanged,
    rows,
  });
/** Everything a rejected batch must leave untouched: bookings, splits, inbox, aliases, audit, balance. */
function ledgerState() {
  const { db } = opened;
  return JSON.stringify({
    bookings: db.select().from(schema.booking).all(),
    splits: db.select().from(schema.bookingSplit).all(),
    inbox: db.select().from(schema.inboxItem).all(),
    aliases: db.select().from(schema.bankPayeeAlias).all(),
    audit: db.select().from(schema.auditLog).all().length,
    sum: giroSum(),
  });
}
function giroSum() {
  return opened.db
    .select()
    .from(schema.booking)
    .all()
    .filter((b) => !b.deletedAt && b.accountId === 'giro')
    .reduce((total, b) => total + b.amountCents, 0);
}
describe('assignment API and owner confirmation', () => {
  it('bulk merges five prepared rows through the existing path and restores their references with one undo', async () => {
    const pairs = Array.from({ length: 5 }, (_, index) => {
      const amountCents = -1201 - index;
      const id = bulkCandidate('Shop A', amountCents);
      const bookingId = createBooking(
        opened.db,
        {
          accountId: 'giro',
          date: '2026-10-01',
          amountCents,
          memo: 'Owner note',
          status: 'pending',
          splits: [{ amountCents, categoryId: 'essen' }],
        },
        { actor: 'test' },
      );
      return { id, bookingId };
    });
    const rows = pairs.map(({ id, bookingId }) => ({
      type: 'candidate',
      id,
      suggestion: {
        action: 'merge',
        bookingId,
        candidateRevision: readAssignmentCandidate(opened.db, id).candidateRevision,
      },
    }));
    const result = await bulk('confirm', rows, 5);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ changedCount: 5, skippedCount: 0 });
    for (const { bookingId } of pairs)
      expect(getBooking(opened.db, bookingId)).toMatchObject({
        date: today,
        memo: 'Owner note',
        source: 'bank',
        status: 'confirmed',
        splits: [{ categoryId: 'essen' }],
      });
    undo(opened.db, { groupId: result.body.groupId }, { actor: 'test' });
    for (const { bookingId } of pairs)
      expect(getBooking(opened.db, bookingId)).toMatchObject({
        date: '2026-10-01',
        memo: 'Owner note',
        source: 'manual',
        importKey: null,
        status: 'pending',
      });
    expect(
      opened.db
        .select()
        .from(schema.inboxItem)
        .all()
        .every((item) => item.resolvedAt === null),
    ).toBe(true);
  });
  it('bulk confirms five prepared candidates with one undo group and skips unprepared rows', async () => {
    await call('POST', '/assignment-rules', { ...input, automatic: true });
    const ids = Array.from({ length: 5 }, () => bulkCandidate());
    const rows = ids.map((id) => candidateRule(id));
    const skipped = bulkCandidate('Other shop');
    const result = await bulk('confirm', [...rows, { type: 'candidate', id: skipped }], 5);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ changedCount: 5, skippedCount: 1 });
    const booked = opened.db.select().from(schema.booking).all();
    expect(booked).toHaveLength(5);
    expect(booked.every((b) => b.status === 'confirmed' && b.amountCents === -1201)).toBe(true);
    const reviewed = await call('GET', `/bookings/${booked[0]!.id}/edit-protection`);
    expect(reviewed.body).toMatchObject({ reconciled: false, reviewedOn: [today] });
    const refused = await call('PATCH', `/bookings/${booked[0]!.id}`, { amountCents: -1401 });
    expect(refused.body).toMatchObject({ error: 'reconciled_locked' });
    expect(getBooking(opened.db, booked[0]!.id)?.amountCents).toBe(-1201);
    undo(opened.db, { groupId: result.body.groupId }, { actor: 'test' });
    expect(
      opened.db
        .select()
        .from(schema.inboxItem)
        .all()
        .every((i) => i.resolvedAt === null),
    ).toBe(true);
    expect(booked.every((b) => !getBooking(opened.db, b.id))).toBe(true);
  });
  it('bulk dismissal restores all five candidates with one undo and rolls back stale confirmation', async () => {
    const ids = Array.from({ length: 5 }, () => bulkCandidate());
    const result = await bulk(
      'dismiss',
      ids.map((id) => ({ type: 'candidate', id })),
      5,
    );
    expect(result.status).toBe(200);
    expect(result.body.changedCount).toBe(5);
    undo(opened.db, { groupId: result.body.groupId }, { actor: 'test' });
    expect(
      opened.db
        .select()
        .from(schema.inboxItem)
        .all()
        .every((i) => i.resolvedAt === null),
    ).toBe(true);
    await call('POST', '/assignment-rules', { ...input, automatic: true });
    const rows = ids.slice(0, 2).map((id) => candidateRule(id));
    rows[1]!.suggestion.candidateRevision = '0'.repeat(64);
    expect((await bulk('confirm', rows, 2)).status).toBe(409);
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(0);
    expect(
      opened.db
        .select()
        .from(schema.inboxItem)
        .all()
        .every((i) => i.resolvedAt === null),
    ).toBe(true);
    expect((await bulk('dismiss', [rows[0], rows[0]], 1)).status).toBe(400);
    expect(
      (
        await call(
          'POST',
          '/bank-sync/inbox/bulk',
          {
            action: 'dismiss',
            sourceId: SOURCE,
            expectedChanged: 1,
            rows: [{ type: 'candidate', id: ids[0] }],
          },
          'https://other.example',
        )
      ).status,
    ).toBe(403);
    authenticated = false;
    expect((await bulk('dismiss', [{ type: 'candidate', id: ids[0] }], 1)).status).toBe(401);
  });
  it('bulk rolls back every row, audit entry and balance when a later row fails', async () => {
    await call('POST', '/assignment-rules', { ...input, automatic: true });
    const first = bulkCandidate();
    const later = bankBooking(-1500, 'SEPA Shop A Ref: SYN-7');
    const rule = readBookingAssignments(opened.db, later).suggestions[0]!;
    const before = ledgerState();
    const result = await bulk(
      'confirm',
      [
        candidateRule(first),
        {
          type: 'booking',
          id: later,
          suggestion: { action: 'rule', ruleId: rule.id, revision: '0'.repeat(64) },
        },
      ],
      2,
    );
    expect(result.status).toBe(409);
    expect(ledgerState()).toBe(before);
    expect(getBooking(opened.db, later)).toMatchObject({ status: 'pending' });
  });
  it('bulk never deletes ledger bookings: dismissal of a booking row is rejected without writes', async () => {
    const booked = bankBooking(-1500, 'Shop A');
    const pendingCandidate = bulkCandidate();
    const before = ledgerState();
    const rows = [{ type: 'booking', id: booked }];
    expect((await bulk('dismiss', rows, 1)).status).toBe(400);
    const mixed = [{ type: 'candidate', id: pendingCandidate }, ...rows];
    expect((await bulk('dismiss', mixed, 2)).status).toBe(400);
    expect(ledgerState()).toBe(before);
    expect(getBooking(opened.db, booked)).toBeTruthy();
  });
  it('bulk rejects the whole batch for a foreign source, a missing source id or a changed count', async () => {
    await call('POST', '/assignment-rules', { ...input, automatic: true });
    bulkSource('other-source');
    const own = bulkCandidate();
    const foreign = bulkCandidate('Shop A', -1301, 'other-source');
    const ownBooking = bankBooking(-1500, 'Shop A');
    const foreignBooking = bankBooking(-1600, 'Shop A', 'other-source');
    const rule = readBookingAssignments(opened.db, foreignBooking).suggestions[0]!;
    const dismissOwn = [{ type: 'candidate', id: own }];
    expect(
      (
        await bulk(
          'dismiss',
          [own, foreign].map((id) => ({ type: 'candidate', id })),
          2,
        )
      ).status,
    ).toBe(409);
    expect((await bulk('confirm', [candidateRule(own), candidateRule(foreign)], 2)).status).toBe(
      409,
    );
    const foreignRule = {
      type: 'booking',
      id: foreignBooking,
      suggestion: { action: 'rule', ruleId: rule.id, revision: rule.revision },
    };
    expect((await bulk('confirm', [candidateRule(own), foreignRule], 2)).status).toBe(409);
    expect((await bulk('dismiss', dismissOwn, 1, 'missing')).status).toBe(409);
    expect((await bulk('dismiss', dismissOwn, 1, null)).status).toBe(400);
    // A booking row that is not a bank-inbox task of this source is refused as well.
    const manual = createBooking(
      opened.db,
      {
        accountId: 'giro',
        date: today,
        amountCents: -900,
        status: 'pending',
        splits: [{ amountCents: -900 }],
      },
      { actor: 'test' },
    );
    const before2 = ledgerState();
    expect(
      (
        await bulk(
          'confirm',
          [{ type: 'booking', id: manual, suggestion: foreignRule.suggestion }],
          1,
        )
      ).status,
    ).toBe(409);
    expect(ledgerState()).toBe(before2);
    // The count shown in the preview must be the count the server would change.
    expect((await bulk('dismiss', dismissOwn, 2)).status).toBe(409);
    expect(
      (await bulk('confirm', [candidateRule(own), { type: 'booking', id: ownBooking }], 2)).status,
    ).toBe(409);
    expect(ledgerState()).toBe(before2);
    expect((await bulk('dismiss', dismissOwn, 1)).status).toBe(200);
  });
  it('bulk refuses a rule for a candidate with a matching own booking, like the single path', async () => {
    await call('POST', '/assignment-rules', { ...input, automatic: true });
    const id = bulkCandidate();
    createBooking(
      opened.db,
      {
        accountId: 'giro',
        date: '2026-10-01',
        amountCents: -1201,
        status: 'pending',
        splits: [{ amountCents: -1201, categoryId: 'essen' }],
      },
      { actor: 'test' },
    );
    const matches = await call('GET', '/bank-sync/candidates/' + id + '/matches');
    expect(matches.body.merge).toHaveLength(1);
    const before = ledgerState();
    const result = await bulk('confirm', [candidateRule(id)], 1);
    expect(result.status).toBe(409);
    expect(result.body.message ?? result.body.error).toContain('Passende Buchung vorhanden');
    expect(ledgerState()).toBe(before);
  });
  it('applies and confirms an imported booking in one undoable write', async () => {
    await call('POST', '/assignment-rules', input);
    const id = bankBooking(-1707, 'Shop A · Muster');
    const rule = readBookingAssignments(opened.db, id).suggestions[0]!;
    const path = '/assignment-rules/bookings/' + id + '/apply';
    const result = await call('POST', path, {
      ruleId: rule.id,
      revision: rule.revision,
      confirm: true,
    });
    expect(result.status).toBe(200);
    expect(getBooking(opened.db, id)).toMatchObject({
      status: 'confirmed',
      amountCents: -1707,
      payeeId: 'p1',
      splits: [{ categoryId: 'essen', amountCents: -1707 }],
    });
    undo(opened.db, { groupId: result.body.groupId }, { actor: 'test' });
    expect(getBooking(opened.db, id)).toMatchObject({
      status: 'pending',
      splits: [{ categoryId: null, amountCents: -1707 }],
    });
  });
  it('bulk mixes merge and rule rows: the ledger grows by exactly the new rows and undo restores it', async () => {
    await call('POST', '/assignment-rules', { ...input, automatic: true });
    const manual = createBooking(
      opened.db,
      {
        accountId: 'giro',
        date: '2026-10-01',
        amountCents: -1301,
        memo: 'Owner note',
        status: 'pending',
        splits: [{ amountCents: -1301, categoryId: 'essen' }],
      },
      { actor: 'test' },
    );
    const merged = bulkCandidate('Shop A', -1301);
    const ruled = bulkCandidate();
    const booked = bankBooking(-1500, 'SEPA Shop A Ref: SYN-9');
    const bookedRule = readBookingAssignments(opened.db, booked).suggestions[0]!;
    const partial = bankBooking(-1700, 'Partial Shop Z');
    const partialRule = await call('POST', '/assignment-rules', {
      ...input,
      name: 'Nur Empfänger',
      automatic: false,
      match: { mode: 'all', conditions: [{ type: 'contains', text: 'Partial Shop Z' }] },
      actions: { payeeId: 'p1' },
    });
    const partialRevision = readBookingAssignments(opened.db, partial).suggestions.find(
      (r) => r.id === partialRule.body.id,
    )!.revision;
    const sumBefore = giroSum();
    const result = await bulk(
      'confirm',
      [
        {
          type: 'candidate',
          id: merged,
          suggestion: {
            action: 'merge',
            bookingId: manual,
            candidateRevision: readAssignmentCandidate(opened.db, merged).candidateRevision,
          },
        },
        candidateRule(ruled),
        {
          type: 'booking',
          id: booked,
          suggestion: { action: 'rule', ruleId: bookedRule.id, revision: bookedRule.revision },
        },
        {
          type: 'booking',
          id: partial,
          suggestion: { action: 'rule', ruleId: partialRule.body.id, revision: partialRevision },
        },
      ],
      4,
    );
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ changedCount: 4, skippedCount: 0 });
    // Only the rule candidate adds money; the merge and both booking rules reclassify existing rows.
    expect(giroSum()).toBe(sumBefore - 1201);
    expect(getBooking(opened.db, manual)).toMatchObject({ source: 'bank', status: 'confirmed' });
    expect(getBooking(opened.db, booked)).toMatchObject({
      status: 'confirmed',
      splits: [{ categoryId: 'essen' }],
    });
    // The rule left an unclassified split: it is applied, but stays an open task and unconfirmed.
    expect(getBooking(opened.db, partial)).toMatchObject({
      status: 'pending',
      payeeId: 'p1',
      splits: [{ categoryId: null }],
    });
    undo(opened.db, { groupId: result.body.groupId }, { actor: 'test' });
    expect(giroSum()).toBe(sumBefore);
    expect(getBooking(opened.db, manual)).toMatchObject({ source: 'manual', status: 'pending' });
    expect(getBooking(opened.db, booked)).toMatchObject({ status: 'pending' });
    expect(getBooking(opened.db, partial)).toMatchObject({ status: 'pending', payeeId: null });
  });
  it('bulk applies every row as previewed: payee aliases are learned only after the last row', async () => {
    const withPayee = await call('POST', '/assignment-rules', {
      ...input,
      name: 'Mit Empfänger',
      automatic: false,
    });
    const withoutPayee = await call('POST', '/assignment-rules', {
      ...input,
      name: 'Ohne Empfänger',
      automatic: false,
      actions: { categoryId: 'reise' },
    });
    expect([withPayee.status, withoutPayee.status]).toEqual([201, 201]);
    const one = bulkCandidate('Shop A Terminal');
    const two = bulkCandidate('Shop A Terminal');
    expect(readAssignmentCandidate(opened.db, two).cleanup.payeeId).toBeNull();
    const result = await bulk(
      'confirm',
      [candidateRule(one, 'Mit Empfänger'), candidateRule(two, 'Ohne Empfänger')],
      2,
    );
    expect(result.status).toBe(200);
    const booked = opened.db.select().from(schema.booking).all();
    expect(booked.map((b) => b.payeeId).sort()).toEqual([null, 'p1']);
    expect(opened.db.select().from(schema.bankPayeeAlias).all()).toHaveLength(1);
  });
  it('does not replace a learned category when only confirming an unassigned booking', async () => {
    const make = () =>
      createBooking(
        opened.db,
        {
          accountId: 'giro',
          date: today,
          amountCents: -2307,
          payeeId: 'p1',
          status: 'pending',
          splits: [{ amountCents: -2307 }],
        },
        { actor: 'test' },
      );
    const first = make();
    expect(
      (
        await call('PATCH', '/bookings/' + first, {
          status: 'confirmed',
          splits: [{ amountCents: -2307, categoryId: 'essen' }],
        })
      ).status,
    ).toBe(200);
    const second = make();
    expect((await call('PATCH', '/bookings/' + second, { status: 'confirmed' })).status).toBe(200);
    const third = make();
    const review = (await call('GET', '/assignment-rules/bookings/' + third)).body;
    expect(review.suggestions).toHaveLength(1);
    expect(review.suggestions[0].actions.categoryId).toBe('essen');
  });
  it('a learned suggestion never replaces an existing category with none, also for legacy rules', async () => {
    // The owner confirms a booking with payee but without category: the learned rule is payee-only.
    const first = bankBooking(-2307, 'Shop A');
    expect(
      (await call('PATCH', '/bookings/' + first, { payeeId: 'p1', status: 'confirmed' })).status,
    ).toBe(200);
    const learned = listAssignmentRules(opened.db).filter((r) => r.id.startsWith('inbox-learn:'));
    expect(learned.length).toBeGreaterThan(0);
    for (const rule of learned) expect(rule.actions.categoryId).toBeUndefined();
    // A rule stored before the fix still says "no category": it is read without that action.
    for (const rule of learned)
      opened.db
        .update(schema.assignmentRule)
        .set({ actionJson: JSON.stringify({ ...rule.actions, categoryId: null }) })
        .where(eq(schema.assignmentRule.id, rule.id))
        .run();
    const second = bankBooking(-2307, 'Shop A');
    expect(
      (
        await call('PATCH', '/bookings/' + second, {
          splits: [{ amountCents: -2307, categoryId: 'essen' }],
        })
      ).status,
    ).toBe(200);
    const review = (await call('GET', '/assignment-rules/bookings/' + second)).body;
    const suggestion = review.suggestions.find((r: any) => r.id.startsWith('inbox-learn:'));
    expect(suggestion).toBeDefined();
    expect('categoryId' in suggestion.actions).toBe(false);
    expect(
      (
        await call('POST', '/assignment-rules/bookings/' + second + '/apply', {
          ruleId: suggestion.id,
          revision: suggestion.revision,
        })
      ).status,
    ).toBe(200);
    expect(getBooking(opened.db, second)?.splits[0]?.categoryId).toBe('essen');
  });
  it('applying a learned suggestion to a booking confirmed in Prüfen needs the explicit release', async () => {
    const make = () =>
      createBooking(
        opened.db,
        {
          accountId: 'giro',
          date: today,
          amountCents: -2307,
          payeeId: 'p1',
          status: 'pending',
          splits: [{ amountCents: -2307 }],
        },
        { actor: 'test' },
      );
    const first = make();
    expect(
      (
        await call('PATCH', '/bookings/' + first, {
          status: 'confirmed',
          splits: [{ amountCents: -2307, categoryId: 'essen' }],
        })
      ).status,
    ).toBe(200);
    const second = make();
    expect((await call('PATCH', '/bookings/' + second, { status: 'confirmed' })).status).toBe(200);
    recordBookingReview(opened.db, second, today, { actor: 'test' });
    const review = (await call('GET', '/assignment-rules/bookings/' + second)).body;
    expect(review.reviewedOn).toBe(today);
    const body = { ruleId: review.suggestions[0].id, revision: review.suggestions[0].revision };
    const refused = await call('POST', '/assignment-rules/bookings/' + second + '/apply', body);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(getBooking(opened.db, second)?.splits[0]?.categoryId ?? null).toBeNull();
    expect(
      (
        await call('POST', '/assignment-rules/bookings/' + second + '/apply', {
          ...body,
          release: true,
        })
      ).status,
    ).toBe(200);
    expect(getBooking(opened.db, second)?.splits[0]?.categoryId).toBe('essen');
  });
  it('retains category and income type together when learning and applying an inflow', async () => {
    opened.db.insert(schema.incomeType).values({ id: 'income-a', name: 'Einkommen A' }).run();
    const make = () =>
      createBooking(
        opened.db,
        {
          accountId: 'giro',
          date: today,
          amountCents: 4207,
          payeeId: 'p1',
          status: 'pending',
          splits: [{ amountCents: 4207 }],
        },
        { actor: 'test' },
      );
    const first = make();
    expect(
      (
        await call('PATCH', '/bookings/' + first, {
          status: 'confirmed',
          splits: [{ amountCents: 4207, categoryId: 'reise', incomeTypeId: 'income-a' }],
        })
      ).status,
    ).toBe(200);
    const second = make();
    const review = await call('GET', '/assignment-rules/bookings/' + second);
    expect(review.status).toBe(200);
    expect(review.body.suggestions[0].actions).toMatchObject({
      categoryId: 'reise',
      incomeTypeId: 'income-a',
    });
    expect(
      (
        await call('POST', '/assignment-rules/bookings/' + second + '/apply', {
          ruleId: review.body.suggestions[0].id,
          revision: review.body.suggestions[0].revision,
        })
      ).status,
    ).toBe(200);
    expect(getBooking(opened.db, second)?.splits[0]).toMatchObject({
      amountCents: 4207,
      categoryId: 'reise',
      incomeTypeId: 'income-a',
    });
    const accepted = await call('GET', `/bookings/${second}/edit-protection`);
    expect(accepted.body).toMatchObject({ reviewedOn: [today] });
  });
  it('keeps bank source accounts and rejects unavailable learned targets without writing', async () => {
    const first = candidate();
    await call('POST', '/bank-sync/candidates/' + first + '/confirm', { categoryId: 'essen' });
    const otherAccount = candidate('Shop A', 'spar');
    const review = (await call('GET', '/assignment-rules/candidates/' + otherAccount)).body;
    expect(review.suggestions).toHaveLength(1);
    expect(review.suggestions[0].unavailable).toBeTruthy();
    expect(
      (
        await call('POST', '/bank-sync/candidates/' + otherAccount + '/confirm', {
          categoryId: null,
          ruleId: review.suggestions[0].id,
          revision: review.suggestions[0].revision,
        })
      ).status,
    ).toBe(409);
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(1);
    expect(
      (
        await call('POST', '/bank-sync/candidates/' + otherAccount + '/confirm', {
          categoryId: null,
          actions: { categoryId: 'essen', accountId: 'giro' },
        })
      ).status,
    ).toBe(409);
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(1);
    opened.db
      .update(schema.category)
      .set({ deletedAt: today + 'T12:00:00Z' })
      .where(eq(schema.category.id, 'essen'))
      .run();
    const next = candidate('Shop A');
    const unavailable = (await call('GET', '/assignment-rules/candidates/' + next)).body;
    expect(unavailable.suggestions[0].unavailable).toBeTruthy();
    expect(
      (
        await call('POST', '/bank-sync/candidates/' + next + '/confirm', {
          categoryId: null,
          ruleId: unavailable.suggestions[0].id,
          revision: unavailable.suggestions[0].revision,
        })
      ).status,
    ).toBe(409);
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(1);
  });

  it('does not learn unfinished or failed owner edits or contact assignments', async () => {
    const make = () =>
      createBooking(
        opened.db,
        {
          accountId: 'giro',
          date: today,
          amountCents: -1201,
          payeeId: 'p1',
          status: 'pending',
          splits: [{ amountCents: -1201 }],
        },
        { actor: 'test' },
      );
    const id = make();
    expect(
      (
        await call('PATCH', '/bookings/' + id, {
          splits: [{ amountCents: -1201, categoryId: 'essen' }],
        })
      ).status,
    ).toBe(200);
    expect(listAssignmentRules(opened.db)).toEqual([]);
    expect(
      (
        await call('PATCH', '/bookings/' + id, {
          status: 'confirmed',
          splits: [{ amountCents: -1200, categoryId: 'essen' }],
        })
      ).status,
    ).toBe(422);
    expect(listAssignmentRules(opened.db)).toEqual([]);
    expect(getBooking(opened.db, id)?.status).toBe('pending');
    expect(
      (
        await call('PATCH', '/bookings/' + id, {
          status: 'confirmed',
          splits: [{ amountCents: -1201, categoryId: 'auslagen', contactId: 'k1' }],
        })
      ).status,
    ).toBe(200);
    expect(listAssignmentRules(opened.db)).toEqual([]);
  });

  it('remembers an explicitly empty payee instead of using a future cleanup fallback', async () => {
    const id = candidate('SYN-42');
    opened.db
      .update(schema.bankSyncCandidate)
      .set({ rawPayee: 'Vermieter' })
      .where(eq(schema.bankSyncCandidate.id, id))
      .run();
    expect(
      (
        await call('POST', '/bank-sync/candidates/' + id + '/confirm', {
          categoryId: 'essen',
          payeeId: null,
        })
      ).status,
    ).toBe(200);
    const next = candidate('SYN-43');
    opened.db
      .update(schema.bankSyncCandidate)
      .set({ rawPayee: 'Vermieter' })
      .where(eq(schema.bankSyncCandidate.id, next))
      .run();
    const review = (await call('GET', '/assignment-rules/candidates/' + next)).body;
    expect(review.cleanup.payeeId).toBe('p1');
    expect(review.suggestions[0].actions.payeeId).toBeNull();
    const applied = await call('POST', '/bank-sync/candidates/' + next + '/confirm', {
      categoryId: null,
      ruleId: review.suggestions[0].id,
      revision: review.suggestions[0].revision,
    });
    expect(applied.status).toBe(200);
    expect(getBooking(opened.db, applied.body.bookingId)?.payeeId).toBeNull();
  });

  it('learns confirmation, matches normalized counterparties only in the same direction, and deletes with undo', async () => {
    const first = candidate();
    const confirmed = await call('POST', '/bank-sync/candidates/' + first + '/confirm', {
      categoryId: 'essen',
      payeeId: 'p1',
    });
    expect(confirmed.status).toBe(200);
    const next = candidate('  shop   a  ', 'giro', -2307);
    const review = (await call('GET', '/assignment-rules/candidates/' + next)).body;
    expect(review.suggestions).toHaveLength(1);
    const learned = review.suggestions[0];
    expect(learned.automatic).toBe(false);
    expect(learned.actions).toEqual({ categoryId: 'essen', payeeId: 'p1', accountId: 'giro' });
    expect(getBooking(opened.db, confirmed.body.bookingId)?.splits[0]?.categoryId).toBe('essen');
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(1);
    const opposite = candidate('Shop A', 'giro', 2307);
    expect(
      (await call('GET', '/assignment-rules/candidates/' + opposite)).body.suggestions,
    ).toEqual([]);
    const different = candidate('Shop AB');
    expect(
      (await call('GET', '/assignment-rules/candidates/' + different)).body.suggestions,
    ).toEqual([]);
    const removed = await call('DELETE', '/assignment-rules/' + learned.id);
    expect(removed.status).toBe(200);
    expect((await call('GET', '/assignment-rules/candidates/' + next)).body.suggestions).toEqual(
      [],
    );
    undo(opened.db, { groupId: removed.body.groupId }, { actor: 'owner' });
    expect(
      (await call('GET', '/assignment-rules/candidates/' + next)).body.suggestions,
    ).toHaveLength(1);
    undo(opened.db, { groupId: confirmed.body.groupId }, { actor: 'owner' });
    expect((await call('GET', '/assignment-rules/candidates/' + next)).body.suggestions).toEqual(
      [],
    );
  });

  it('learns income type and account on owner classification, replaces the last choice and applies explicitly', async () => {
    opened.db.insert(schema.incomeType).values({ id: 'income-a', name: 'Einkommen A' }).run();
    const make = () =>
      createBooking(
        opened.db,
        {
          accountId: 'giro',
          date: today,
          amountCents: 4207,
          payeeId: 'p1',
          status: 'pending',
          splits: [{ amountCents: 4207, categoryId: null }],
        },
        { actor: 'owner' },
      );
    const first = make();
    expect(
      (
        await call('PATCH', '/bookings/' + first, {
          accountId: 'spar',
          status: 'confirmed',
          splits: [{ amountCents: 4207, categoryId: null, incomeTypeId: 'income-a' }],
        })
      ).status,
    ).toBe(200);
    const second = make();
    const review = (await call('GET', '/assignment-rules/bookings/' + second)).body;
    expect(review.suggestions).toHaveLength(1);
    expect(review.suggestions[0].actions).toEqual({
      categoryId: null,
      incomeTypeId: 'income-a',
      payeeId: 'p1',
      accountId: 'spar',
    });
    expect(getBooking(opened.db, second)?.status).toBe('pending');
    const applied = await call('POST', '/assignment-rules/bookings/' + second + '/apply', {
      ruleId: review.suggestions[0].id,
      revision: review.suggestions[0].revision,
    });
    expect(applied.status).toBe(200);
    expect(getBooking(opened.db, second)).toMatchObject({ accountId: 'spar', status: 'confirmed' });
    expect(getBooking(opened.db, second)?.splits[0]?.incomeTypeId).toBe('income-a');
    const third = make();
    const changed = await call('PATCH', '/bookings/' + third, {
      status: 'confirmed',
      splits: [{ amountCents: 4207, categoryId: 'reise' }],
    });
    expect(changed.status).toBe(200);
    const fourth = make();
    const updated = (await call('GET', '/assignment-rules/bookings/' + fourth)).body;
    expect(updated.suggestions).toHaveLength(1);
    expect(updated.suggestions[0].actions).toEqual({
      categoryId: 'reise',
      payeeId: 'p1',
      accountId: 'giro',
    });
    expect(
      (
        await call('POST', '/assignment-rules/bookings/' + fourth + '/apply', {
          ruleId: review.suggestions[0].id,
          revision: review.suggestions[0].revision,
        })
      ).status,
    ).toBe(409);
    undo(opened.db, { groupId: changed.body.groupId }, { actor: 'owner' });
    expect(
      (await call('GET', '/assignment-rules/bookings/' + fourth)).body.suggestions[0].actions
        .incomeTypeId,
    ).toBe('income-a');
  });

  it('previews the same payee fallback as unchecked bookings and honors an explicit cleared payee', async () => {
    const rawPayee = 'Vermieter';
    const id = candidate('SYN-88');
    opened.db
      .update(schema.bankSyncCandidate)
      .set({ rawPayee })
      .where(eq(schema.bankSyncCandidate.id, id))
      .run();
    const result = await call('POST', '/bank-sync/candidates/' + id + '/confirm', {
      categoryId: null,
      payeeId: null,
    });
    expect(result.status).toBe(200);
    expect(getBooking(opened.db, result.body.bookingId)?.payeeId).toBeNull();
    const rule = {
      ...input,
      match: { mode: 'all', conditions: [{ type: 'payee', payeeId: 'p1' }] },
    };
    const created = await call('POST', '/assignment-rules', rule);
    expect(
      (
        await call('GET', '/assignment-rules/bookings/' + result.body.bookingId)
      ).body.suggestions.map((r: { id: string }) => r.id),
    ).toEqual([created.body.id]);
    expect((await call('POST', '/assignment-rules/preview', rule)).body.count).toBe(1);
  });
  it('matches a separate raw payee in suggestions and staged and confirmed history', async () => {
    const id = candidate('Referenz SYN-77');
    opened.db
      .update(schema.bankSyncCandidate)
      .set({ rawPayee: 'Shop A' })
      .where(eq(schema.bankSyncCandidate.id, id))
      .run();
    const rule = await call('POST', '/assignment-rules', input);
    const review = (await call('GET', '/assignment-rules/candidates/' + id)).body;
    expect(review.suggestions.map((r: { id: string }) => r.id)).toEqual([rule.body.id]);
    expect((await call('POST', '/assignment-rules/preview', input)).body.count).toBe(1);
    const confirmed = await call('POST', '/bank-sync/candidates/' + id + '/confirm', {
      categoryId: null,
      ruleId: rule.body.id,
      revision: rule.body.revision,
      candidateRevision: review.candidateRevision,
    });
    expect(confirmed.status).toBe(200);
    expect((await call('POST', '/assignment-rules/preview', input)).body.count).toBe(1);
    expect(getBooking(opened.db, confirmed.body.bookingId)?.bankRawPayee).toBe('Shop A');
  });
  it('rejects stale rule and bank revisions before writing, and automatic rules still need confirmation', async () => {
    const id = candidate();
    const created = await call('POST', '/assignment-rules', { ...input, automatic: true });
    const review = (await call('GET', '/assignment-rules/candidates/' + id)).body;
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(0);
    const edited = await call('PUT', '/assignment-rules/' + created.body.id, {
      ...input,
      automatic: true,
      actions: { categoryId: 'reise' },
    });
    expect(
      (
        await call('POST', '/bank-sync/candidates/' + id + '/confirm', {
          categoryId: null,
          ruleId: created.body.id,
          revision: created.body.revision,
        })
      ).status,
    ).toBe(409);
    opened.db
      .update(schema.bankSyncCandidate)
      .set({ memo: 'Shop A geändert' })
      .where(eq(schema.bankSyncCandidate.id, id))
      .run();
    expect(
      (
        await call('POST', '/bank-sync/candidates/' + id + '/confirm', {
          categoryId: null,
          candidateRevision: review.candidateRevision,
          ruleId: created.body.id,
          revision: edited.body.revision,
        })
      ).status,
    ).toBe(409);
    const result = await call('POST', '/bank-sync/candidates/' + id + '/confirm', {
      categoryId: null,
    });
    expect(result.status).toBe(200);
    expect(getBooking(opened.db, result.body.bookingId)?.splits[0]?.categoryId).toBe('reise');
  });
  it('revises a bank candidate when transfer choices change while retaining category-only revisions', async () => {
    const id = candidate();
    const rule = { ...input, automatic: true };
    const first = await call('POST', '/assignment-rules', rule);
    const before = readAssignmentCandidate(opened.db, id);
    expect(before.suggestions.map(({ id }) => id)).toEqual([first.body.id]);

    await call('POST', '/assignment-rules', { ...rule, name: 'Synthetic second category' });
    const categoryReview = readAssignmentCandidate(opened.db, id);
    expect(categoryReview.suggestions).toHaveLength(2);
    expect(categoryReview.candidateRevision).toBe(before.candidateRevision);

    const transfer = await call('POST', '/assignment-rules', {
      ...rule,
      name: 'Synthetic transfer rule',
      actions: { transferAccountId: 'spar' },
    });
    const withTransfer = readAssignmentCandidate(opened.db, id);
    expect(withTransfer.suggestions).toContainEqual(
      expect.objectContaining({ id: transfer.body.id, actions: { transferAccountId: 'spar' } }),
    );
    expect(withTransfer.candidateRevision).not.toBe(categoryReview.candidateRevision);
  });
  it('confirms both staged transfer legs once, restores them after undo and attaches later bank evidence', async () => {
    const transfer = await call('POST', '/assignment-rules', {
      ...input,
      actions: { transferAccountId: 'spar' },
    });
    const id = candidate(),
      other = candidate('Gegenumsatz A', 'spar', 1201);
    const confirm = () =>
      call('POST', '/bank-sync/candidates/' + id + '/confirm', {
        categoryId: null,
        ruleId: transfer.body.id,
        revision: transfer.body.revision,
      });
    const first = await confirm();
    expect(first.status).toBe(200);
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(2);
    expect((await call('GET', '/assignment-rules/candidates/' + other)).status).toBe(409);
    undo(opened.db, { groupId: first.body.groupId }, { actor: 'owner' });
    expect((await call('GET', '/assignment-rules/candidates/' + other)).status).toBe(200);
    const second = await confirm();
    expect(second.status).toBe(200);
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(2);
    const extra = candidate('Shop A zweite Umbuchung', 'giro', -2203);
    const lateConfirm = await call('POST', '/bank-sync/candidates/' + extra + '/confirm', {
      categoryId: null,
      ruleId: transfer.body.id,
      revision: transfer.body.revision,
    });
    expect(lateConfirm.status).toBe(200);
    const late = candidate('Gegenumsatz B', 'spar', 2203);
    expect(
      (await call('GET', '/assignment-rules/candidates/' + late)).body.existingTransfer,
    ).not.toBeNull();
    // #1048: "Alle Felder" extras must not be silently dropped when the line only completes a transfer.
    for (const extras of [
      { memo: 'Notiz' },
      { projectId: 'p-any' },
      {
        splits: [
          { categoryId: 'essen', amountCents: 1000 },
          { categoryId: 'spar', amountCents: 1203 },
        ],
      },
      { receiptIds: ['r1'] },
    ]) {
      const refused = await call('POST', '/bank-sync/candidates/' + late + '/confirm', {
        categoryId: null,
        ...extras,
      });
      expect(refused.status).toBe(409);
    }
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(4);
    const attached = await call('POST', '/bank-sync/candidates/' + late + '/confirm', {
      categoryId: null,
    });
    expect(attached.status).toBe(200);
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(4);
    expect(getBooking(opened.db, attached.body.bookingId)?.bankRawText).toBe('Gegenumsatz B');
  });
  it('split policy of "Alle Felder": zero lines are refused, a repeated category is kept (#1048)', async () => {
    const confirmWith = (id: string, splits: { categoryId: string; amountCents: number }[]) =>
      call('POST', '/bank-sync/candidates/' + id + '/confirm', { categoryId: null, splits });
    const zero = candidate('Shop Z', 'giro', -1000);
    const refused = await confirmWith(zero, [
      { categoryId: 'essen', amountCents: -1000 },
      { categoryId: 'reise', amountCents: 0 },
    ]);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.status).toBeLessThan(500);
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(0);
    const twice = await confirmWith(zero, [
      { categoryId: 'essen', amountCents: -400 },
      { categoryId: 'essen', amountCents: -600 },
    ]);
    expect(twice.status).toBe(200);
    expect(
      getBooking(opened.db, twice.body.bookingId)?.splits.map((x) => [x.categoryId, x.amountCents]),
    ).toEqual([
      ['essen', -400],
      ['essen', -600],
    ]);
  });
  it('refuses ambiguous transfer counterparts atomically', async () => {
    const transfer = await call('POST', '/assignment-rules', {
      ...input,
      actions: { transferAccountId: 'spar' },
    });
    const id = candidate();
    candidate('Gegenumsatz A', 'spar', 1201);
    candidate('Gegenumsatz B', 'spar', 1201);
    const result = await call('POST', '/bank-sync/candidates/' + id + '/confirm', {
      categoryId: null,
      ruleId: transfer.body.id,
      revision: transfer.body.revision,
    });
    expect(result.status).toBe(422);
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(0);
    expect(
      opened.db
        .select()
        .from(schema.inboxItem)
        .all()
        .every((r) => r.resolvedAt === null),
    ).toBe(true);
  });
  it('remaps split categories, payee conditions and aliases in merge/undo groups', async () => {
    opened.db.insert(schema.payee).values({ id: 'p2', name: 'Shop B' }).run();
    const id = createBooking(
      opened.db,
      {
        accountId: 'giro',
        date: today,
        amountCents: -1201,
        memo: 'Shop A',
        source: 'bank',
        status: 'pending',
        splits: [{ amountCents: -1201 }],
      },
      { actor: 'test' },
    );
    await call('PATCH', '/bookings/' + id, { payeeId: 'p1' });
    const rule = await call('POST', '/assignment-rules', {
      ...input,
      match: { mode: 'all', conditions: [{ type: 'payee', payeeId: 'p1' }] },
      actions: {
        payeeId: 'p1',
        splits: [
          { categoryId: 'essen', weightBp: 5000 },
          { categoryId: 'reise', weightBp: 5000 },
        ],
      },
    });
    const mergedPayee = mergePayees(opened.db, ['p1'], 'p2', { actor: 'owner' });
    expect(listAssignmentRules(opened.db)[0]?.match.conditions).toEqual([
      { type: 'payee', payeeId: 'p2' },
    ]);
    expect(opened.db.select().from(schema.bankPayeeAlias).all()[0]?.payeeId).toBe('p2');
    undo(opened.db, { groupId: mergedPayee.groupId }, { actor: 'owner' });
    expect(listAssignmentRules(opened.db)[0]?.actions.payeeId).toBe('p1');
    const mergedCategory = mergeCategories(opened.db, ['essen'], 'reise', { actor: 'owner' });
    expect(listAssignmentRules(opened.db)[0]?.actions.splits?.map((s) => s.categoryId)).toEqual([
      'reise',
      'reise',
    ]);
    undo(opened.db, { groupId: mergedCategory.groupId }, { actor: 'owner' });
    expect(listAssignmentRules(opened.db)[0]?.id).toBe(rule.body.id);
    expect(listAssignmentRules(opened.db)[0]?.actions.splits?.map((s) => s.categoryId)).toEqual([
      'essen',
      'reise',
    ]);
  });
  it('suggests the main payee for merged names, lists and removes aliases, and undoes the merge', async () => {
    opened.db
      .insert(schema.payee)
      .values([
        { id: 'main', name: 'Baeckerei Muster' },
        { id: 'dup', name: 'Payment for Baeckerei Muster' },
        { id: 'typo', name: 'Baeckerei Mustr' },
      ])
      .run();
    const preview = await call('POST', '/payees/merge/preview', {
      sourceIds: ['dup', 'typo'],
      targetId: 'main',
    });
    expect(preview.body).toMatchObject({
      bookings: 0,
      rules: 0,
      aliases: ['Payment for Baeckerei Muster', 'Baeckerei Mustr'],
    });
    const before = opened.db.select().from(schema.bankPayeeAlias).all();
    const merged = await call('POST', '/payees/merge', {
      sourceIds: ['dup', 'typo'],
      targetId: 'main',
    });
    expect(merged.body['aliases']).toEqual(['Payment for Baeckerei Muster', 'Baeckerei Mustr']);
    // The merged name and its cleaned form now point at the main payee for any bank source.
    for (const source of ['', 'some-source'])
      for (const raw of ['PAYMENT FOR Baeckerei  Muster', 'BAECKEREI  MUSTR 4711']) {
        const hit = suggestedBankPayee(opened.db, source, raw, '');
        expect(hit.payeeId).toBe('main');
      }
    expect(suggestedBankPayee(opened.db, '', 'Tankstelle Beispiel', '').payeeId).toBeNull();
    const listed = (await call('GET', '/payees/aliases')).body['aliases'] as Array<{
      id: string;
      payeeId: string;
    }>;
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((a) => a.payeeId === 'main')).toBe(true);
    // Removing an alias is its own undoable step.
    const removed = await call('DELETE', '/payees/aliases/' + listed[0]!.id);
    expect(((await call('GET', '/payees/aliases')).body['aliases'] as unknown[]).length).toBe(
      listed.length - 1,
    );
    await call('POST', '/undo', { groupId: removed.body['groupId'] });
    expect(((await call('GET', '/payees/aliases')).body['aliases'] as unknown[]).length).toBe(
      listed.length,
    );
    // One undo takes back bookings, rules, the payee deletion and the aliases.
    await call('POST', '/undo', { groupId: merged.body['groupId'] });
    expect(((await call('GET', '/payees/aliases')).body['aliases'] as unknown[]).length).toBe(0);
    expect(
      opened.db
        .select()
        .from(schema.bankPayeeAlias)
        .all()
        .filter((a) => a.deletedAt === null),
    ).toEqual(before);
    expect(suggestedBankPayee(opened.db, '', 'PAYMENT FOR Baeckerei Muster', '').payeeId).toBe(
      'dup',
    );
  });
  it('keeps source cleanup and aliases isolated, with undoable configuration', async () => {
    opened.db
      .insert(schema.bankSyncConsent)
      .values({
        id: 'source-consent',
        initiator: 'synthetic',
        stateHash: 'source-state',
        expiresAt: '2026-11-01T00:00:00Z',
        label: 'Bank A',
        nextRunAt: '2026-10-02T00:00:00Z',
      })
      .run();
    for (const id of ['source-a', 'source-b'])
      opened.db
        .insert(schema.bankSyncAccount)
        .values({
          id,
          consentId: 'source-consent',
          secret: 'synthetic-encrypted-placeholder',
          label: 'Konto ' + id,
          currency: 'EUR',
        })
        .run();
    const id = candidate('Terminal Shop A Ref: SYN');
    opened.db
      .update(schema.bankSyncCandidate)
      .set({ sourceId: 'source-a', rawPayee: 'Shop B' })
      .where(eq(schema.bankSyncCandidate.id, id))
      .run();
    const config = {
      useMemo: true,
      stripSepa: true,
      stripCards: true,
      stripDates: true,
      stripReferences: true,
      prefixes: ['Terminal'],
    };
    const changed = await call('PUT', '/assignment-rules/cleanup', {
      sourceId: 'source-a',
      config,
    });
    expect(changed.status).toBe(200);
    expect((await call('GET', '/assignment-rules/candidates/' + id)).body.cleanup.cleaned).toBe(
      'Shop A',
    );
    const confirmed = await call('POST', '/bank-sync/candidates/' + id + '/confirm', {
      categoryId: 'essen',
      payeeId: 'p1',
    });
    expect(confirmed.status).toBe(200);
    const second = candidate('Terminal Shop A Ref: SYN');
    opened.db
      .update(schema.bankSyncCandidate)
      .set({ sourceId: 'source-b', rawPayee: 'Shop B' })
      .where(eq(schema.bankSyncCandidate.id, second))
      .run();
    expect(
      (await call('GET', '/assignment-rules/candidates/' + second)).body.cleanup.payeeId,
    ).toBeNull();
    undo(opened.db, { groupId: changed.body.groupId }, { actor: 'owner' });
    const third = candidate('Terminal Shop A Ref: SYN');
    opened.db
      .update(schema.bankSyncCandidate)
      .set({ sourceId: 'source-a', rawPayee: 'Shop B' })
      .where(eq(schema.bankSyncCandidate.id, third))
      .run();
    const review = (await call('GET', '/assignment-rules/candidates/' + third)).body;
    expect([review.cleanup.cleaned, review.cleanup.payeeId, review.cleanup.learned]).toEqual([
      'Shop B',
      'p1',
      true,
    ]);
  });
  it('guards sessions/origins, validates targets and refuses unsafe regex and invalid splits', async () => {
    authenticated = false;
    expect((await call('GET', '/assignment-rules')).status).toBe(401);
    authenticated = true;
    expect((await call('POST', '/assignment-rules', input, 'https://other.example')).status).toBe(
      403,
    );
    expect((await call('POST', '/assignment-rules', { ...input, extra: true })).status).toBe(400);
    expect(
      (await call('POST', '/assignment-rules', { ...input, actions: { categoryId: 'missing' } }))
        .status,
    ).toBe(409);
    expect(
      (
        await call('POST', '/assignment-rules', {
          ...input,
          match: { mode: 'all', conditions: [{ type: 'regex', pattern: '(a+)+$' }] },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('POST', '/assignment-rules', {
          ...input,
          actions: {
            splits: [
              { categoryId: 'essen', weightBp: 5000 },
              { categoryId: 'reise', weightBp: 4999 },
            ],
          },
        })
      ).status,
    ).toBe(400);
    expect(listAssignmentRules(opened.db)).toHaveLength(0);
  });
  it('previews once, requires confirmation, applies all actions atomically and undoes alias plus ledger', async () => {
    const id = candidate();
    const rule = await call('POST', '/assignment-rules', input);
    expect(rule.status).toBe(201);
    expect((await call('POST', '/assignment-rules/preview', input)).body.count).toBe(1);
    const review = await call('GET', '/assignment-rules/candidates/' + id);
    expect(review.body.cleanup.cleaned).toBe('Shop A');
    expect(review.body.suggestions[0].id).toBe(rule.body.id);
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(0);
    const confirmed = await call('POST', '/bank-sync/candidates/' + id + '/confirm', {
      categoryId: null,
      ruleId: rule.body.id,
      revision: rule.body.revision,
    });
    expect(confirmed.status).toBe(200);
    const booked = getBooking(opened.db, confirmed.body.bookingId)!;
    expect([
      booked.amountCents,
      booked.payeeId,
      booked.memo,
      booked.flag,
      booked.bankRawText,
      booked.splits[0]?.categoryId,
    ]).toEqual([-1201, 'p1', 'Prüfnotiz', 'blue', 'SEPA-Lastschrift Shop A Ref: SYN-42', 'essen']);
    expect((await call('POST', '/assignment-rules/preview', input)).body.count).toBe(1);
    expect(
      (await call('POST', '/bank-sync/candidates/' + id + '/confirm', { categoryId: null })).status,
    ).toBe(409);
    expect(
      (await call('GET', '/assignment-rules/bookings/' + booked.id + '/learn')).body.draft
        .automatic,
    ).toBe(false);
    expect(opened.db.select().from(schema.bankPayeeAlias).all()).toHaveLength(1);
    const undone = undo(opened.db, { groupId: confirmed.body.groupId }, { actor: 'owner' });
    expect(getBooking(opened.db, booked.id)).toBeUndefined();
    expect((await call('GET', '/assignment-rules/candidates/' + id)).body.cleanup.learned).toBe(
      false,
    );
    undo(opened.db, { groupId: undone.groupId }, { actor: 'owner' });
    expect(getBooking(opened.db, booked.id)?.splits[0]?.categoryId).toBe('essen');
  });
  it('orders/enables/removes with undo and applies splits with literal cent expectations', async () => {
    const one = await call('POST', '/assignment-rules', input);
    const twoInput = {
      ...input,
      name: 'Split',
      actions: {
        splits: [
          { categoryId: 'essen', weightBp: 5000 },
          { categoryId: 'reise', weightBp: 5000 },
        ],
      },
    };
    const two = await call('POST', '/assignment-rules', twoInput);
    const moved = await call('PUT', '/assignment-rules/order', { ids: [two.body.id, one.body.id] });
    expect(listAssignmentRules(opened.db).map((r) => r.name)).toEqual(['Split', 'Shop zuordnen']);
    expect(
      (await call('PUT', '/assignment-rules/order', { ids: [two.body.id, two.body.id] })).status,
    ).toBe(409);
    const id = candidate();
    const confirmed = await call('POST', '/bank-sync/candidates/' + id + '/confirm', {
      categoryId: null,
      ruleId: two.body.id,
      revision: two.body.revision,
    });
    expect(confirmed.status).toBe(200);
    expect(
      getBooking(opened.db, confirmed.body.bookingId)?.splits.map((s) => s.amountCents),
    ).toEqual([-601, -600]);
    undo(opened.db, { groupId: moved.body.groupId }, { actor: 'owner' });
    const disabled = await call('PUT', '/assignment-rules/' + one.body.id, {
      ...input,
      enabled: false,
    });
    expect(disabled.status).toBe(200);
    const removed = await call('DELETE', '/assignment-rules/' + two.body.id);
    expect(listAssignmentRules(opened.db)).toHaveLength(2);
    expect(
      listAssignmentRules(opened.db).find((r) => r.id.startsWith('inbox-learn:'))?.actions.splits,
    ).toEqual([
      { categoryId: 'essen', weightBp: 5004 },
      { categoryId: 'reise', weightBp: 4996 },
    ]);
    undo(opened.db, { groupId: removed.body.groupId }, { actor: 'owner' });
    expect(listAssignmentRules(opened.db)).toHaveLength(3);
  });
  it('learns corrections from bank rows without changing raw text; failed correction rolls back', async () => {
    const id = createBooking(
      opened.db,
      {
        accountId: 'giro',
        date: today,
        amountCents: -1201,
        memo: 'Original Shop A',
        source: 'bank',
        status: 'pending',
        splits: [{ amountCents: -1201 }],
      },
      { actor: 'test' },
    );
    const corrected = await call('PATCH', '/bookings/' + id, {
      payeeId: 'p1',
      memo: 'Neue Notiz',
      splits: [{ amountCents: -1201, categoryId: 'essen' }],
    });
    expect(corrected.status).toBe(200);
    expect(opened.db.select().from(schema.bankPayeeAlias).all()[0]?.rawKey).toBe('original shop a');
    const next = candidate('Original Shop A');
    expect((await call('GET', '/assignment-rules/candidates/' + next)).body.cleanup.payeeId).toBe(
      'p1',
    );
    expect((await call('PATCH', '/bookings/' + id, { payeeId: 'missing' })).status).toBe(422);
    undo(opened.db, { groupId: corrected.body.groupId }, { actor: 'owner' });
    expect(
      (await call('GET', '/assignment-rules/candidates/' + next)).body.cleanup.payeeId,
    ).toBeNull();
    expect(getBooking(opened.db, id)?.memo).toBe('Original Shop A');
  });
  it('applies suggestions only to eligible bank rows, preserves rollback and supports transfer undo', async () => {
    const id = createBooking(
      opened.db,
      {
        accountId: 'giro',
        date: today,
        amountCents: -1201,
        source: 'bank',
        status: 'pending',
        memo: 'Shop A',
        splits: [{ amountCents: -1201 }],
      },
      { actor: 'test' },
    );
    const rule = await call('POST', '/assignment-rules', {
      ...input,
      actions: { transferAccountId: 'spar' },
    });
    const applied = await call('POST', '/assignment-rules/bookings/' + id + '/apply', {
      ruleId: rule.body.id,
      revision: rule.body.revision,
    });
    expect(applied.status).toBe(200);
    const rows = opened.db.select().from(schema.booking).all();
    expect(rows.map((r) => r.amountCents).sort((a, b) => a - b)).toEqual([-1201, 1201]);
    expect(rows.every((r) => r.transferId === getBooking(opened.db, id)?.transferId)).toBe(true);
    undo(opened.db, { groupId: applied.body.groupId }, { actor: 'owner' });
    expect(getBooking(opened.db, id)?.transferId).toBeNull();
    const changed = await call('PUT', '/assignment-rules/' + rule.body.id, {
      ...input,
      actions: { transferAccountId: 'usd' },
    });
    expect(changed.status).toBe(200);
    expect(
      (
        await call('POST', '/assignment-rules/bookings/' + id + '/apply', {
          ruleId: rule.body.id,
          revision: rule.body.revision,
        })
      ).status,
    ).toBe(409);
    expect(getBooking(opened.db, id)?.splits[0]?.categoryId).toBeNull();
    opened.db
      .update(schema.booking)
      .set({ status: 'reconciled' })
      .where(eq(schema.booking.id, id))
      .run();
    expect((await call('GET', '/assignment-rules/bookings/' + id)).status).toBe(409);
  });
});

it('prefills two consecutive recurring own-account moves, reuses the other bank leg, and undoes once', async () => {
  const stage = (memo: string, date: string, accountId = 'giro', amount = -1201) => {
    const id = candidate(memo, accountId, amount);
    opened.db
      .update(schema.bankSyncCandidate)
      .set({ date })
      .where(eq(schema.bankSyncCandidate.id, id))
      .run();
    return id;
  };
  const first = stage('SEPA-Lastschrift Synthetic Platform', '2026-08-01');
  sync.confirm(first, null, { actions: { transferAccountId: 'spar' } });
  const second = stage('Synthetic  PLATFORM', '2026-09-01');
  expect(readAssignmentCandidate(opened.db, second).recurringTransferAccountId).toBeNull();
  sync.confirm(second, null, { actions: { transferAccountId: 'spar' } });
  const source = stage('Synthetic Platform', today);
  const other = stage('Synthetic source bank', today, 'spar', 1201);
  const { bookingId: existing } = sync.confirm(other, null);
  const before = accountBalances(opened.db, today);
  const review = readAssignmentCandidate(opened.db, source);
  expect(review.recurringTransferAccountId).toBe('spar');
  expect(accountBalances(opened.db, today)).toEqual(before);
  const result = await call('POST', '/bank-sync/candidates/' + source + '/confirm', {
    categoryId: null,
    candidateRevision: review.candidateRevision,
    actions: { transferAccountId: 'spar' },
  });
  expect(result.status).toBe(200);
  const paired = getBooking(opened.db, result.body.bookingId)!;
  expect(paired.amountCents).toBe(-1201);
  expect(paired.payeeId).toBeNull();
  const legs = opened.db
    .select()
    .from(schema.booking)
    .where(eq(schema.booking.transferId, paired.transferId!))
    .all();
  expect(legs.map(({ accountId, amountCents }) => [accountId, amountCents]).sort()).toEqual([
    ['giro', -1201],
    ['spar', 1201],
  ]);
  expect(legs.find((leg) => leg.accountId === 'spar')?.id).toBe(existing);
  const after = accountBalances(opened.db, today);
  expect(after.find((row) => row.accountId === 'giro')?.balanceCents).toBe(96397);
  expect(after.find((row) => row.accountId === 'spar')?.balanceCents).toBe(3603);
  undo(opened.db, { groupId: result.body.groupId }, { actor: 'owner' });
  expect(accountBalances(opened.db, today)).toEqual(before);
  expect(readAssignmentCandidate(opened.db, source).recurringTransferAccountId).toBe('spar');
  const conflicting = stage('Synthetic Platform', '2026-10-01');
  sync.confirm(conflicting, 'essen');
  expect(readAssignmentCandidate(opened.db, source).recurringTransferAccountId).toBeNull();
});

it.each([today, '2026-09-27'])(
  'refuses a new transfer when a reconciled counterpart exists on %s',
  async (date) => {
    const source = candidate('Synthetic investment');
    const review = readAssignmentCandidate(opened.db, source);
    createBooking(
      opened.db,
      {
        accountId: 'spar',
        date,
        amountCents: 1201,
        status: 'reconciled',
        splits: [{ amountCents: 1201 }],
      },
      { actor: 'owner' },
    );
    const before = accountBalances(opened.db, today);
    expect(before.find((row) => row.accountId === 'spar')?.balanceCents).toBe(1201);
    const result = await call('POST', '/bank-sync/candidates/' + source + '/confirm', {
      categoryId: null,
      candidateRevision: review.candidateRevision,
      verifyNewTransfer: true,
      actions: { transferAccountId: 'spar' },
    });
    expect(result.status).toBe(409);
    expect(accountBalances(opened.db, today)).toEqual(before);
    expect(readAssignmentCandidate(opened.db, source).candidate.id).toBe(source);
  },
);
