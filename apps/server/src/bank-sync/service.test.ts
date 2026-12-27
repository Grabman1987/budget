import { createHash, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bookedBalance,
  candidateMatches,
  mergeBankCandidate,
  createBooking,
  createExpectedPayment,
  createTestDatabase,
  learnBankPayee,
  linkOccurrence,
  matchOccurrences,
  readInbox,
  readBookingAssignments,
  resolveInboxItem,
  schema,
  undo,
  accountBalances,
  deleteBooking,
  categories,
  saveIncomeMonthRules,
  updateBooking,
  type OpenedDatabase,
} from '@budget/db';
import { seedBasics } from '../../../../packages/db/src/repos/test-helpers';
import { BankError, type BankProvider, type BankBatch } from './provider';
import { BankSync } from './service';
import { bankSecretBox } from './secrets';
import { bankRecapEntryIds, readBankSyncRecap } from './recap';
import { createLedgerApi } from '../api/index';

let opened: OpenedDatabase;
let service: BankSync;
let provider: BankProvider;
let now: Date;
const consentId = randomUUID();
const linkId = randomUUID();
const box = bankSecretBox('cd'.repeat(32));
const row = {
  reference: 'entry-a',
  date: '2026-09-30',
  amountCents: -1201,
  currency: 'EUR',
  memo: 'Shop A',
};
const batch = (rows: BankBatch['rows']): BankBatch => ({
  rows,
  skippedInvalid: 0,
  skippedOutOfWindow: 0,
});
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
  now = new Date('2026-10-01T03:00:00Z');
  provider = {
    institutions: vi.fn(async () => [
      { name: 'Bank A', country: 'AT', maximumConsentSeconds: 15552000 },
    ]),
    authorize: vi.fn(async () => 'https://auth.enablebanking.com/ais/start'),
    session: vi.fn(async () => ({
      id: 'synthetic-session',
      validUntil: '2026-10-15T03:00:00.000Z',
      accounts: [{ uid: 'synthetic-uid', label: 'Konto A', currency: 'EUR' }],
    })),
    transactions: vi.fn(async () => batch([row])),
    balance: vi.fn(async () => ({ amountCents: 98799, currency: 'EUR', date: '2026-09-30' })),
  };
  service = new BankSync(opened.db, provider, box, 'https://budget.example', () => now);
  opened.db
    .insert(schema.bankSyncConsent)
    .values({
      id: consentId,
      initiator: 'owner-session',
      stateHash: 'synthetic-hash',
      expiresAt: '2026-10-01T03:30:00.000Z',
      label: 'Bank A',
      secret: box.seal('synthetic-session', consentId),
      validUntil: '2026-10-15T03:00:00.000Z',
      status: 'active',
      nextRunAt: '2026-09-20T02:30:00.000Z',
    })
    .run();
  opened.db
    .insert(schema.bankSyncAccount)
    .values({
      id: linkId,
      consentId,
      secret: box.seal('synthetic-uid', linkId),
      label: 'Konto A',
      currency: 'EUR',
      accountId: 'giro',
      fromDate: '2026-09-01',
    })
    .run();
  // Historical opt-in staging policy remains supported; decision 41 is tested below.
  service.setPolicy(consentId, false);
});
afterEach(() => opened.close());
const storedInbox = (day: string) =>
  readInbox(opened.db, day).entries.filter((i) => i.type === 'stored');
const candidates = () => opened.db.select().from(schema.bankSyncCandidate).all();
const connection = () =>
  opened.db
    .select()
    .from(schema.bankSyncConsent)
    .where(eq(schema.bankSyncConsent.id, consentId))
    .get()!;
const nextDay = () => {
  now = new Date(now.getTime() + 86400000);
};

describe('bank sync workflow', () => {
  it.each([false, true])(
    'recaps exact new rows, not booking dates or old open work (immediate %s)',
    async (immediate) => {
      service.setPolicy(consentId, immediate);
      await service.tick();
      const first = service.status().connections[0]!.accounts[0]!.lastSyncAt!;
      const firstIds = bankRecapEntryIds(opened.db, linkId, first)!;
      expect(firstIds).toHaveLength(immediate ? 2 : 1);
      nextDay();
      vi.mocked(provider.transactions).mockResolvedValue(
        batch([row, { ...row, reference: 'entry-new', amountCents: -2302 }]),
      );
      await service.tick();
      const second = service.status().connections[0]!.accounts[0]!.lastSyncAt!;
      const auditBefore = opened.db.select().from(schema.auditLog).all();
      const balancesBefore = accountBalances(opened.db, '2026-10-02');
      const secondIds = bankRecapEntryIds(opened.db, linkId, second)!;
      expect(secondIds).toHaveLength(immediate ? 2 : 1);
      expect(secondIds.some((id) => firstIds.includes(id))).toBe(false);
      expect(readBankSyncRecap(opened.db, '2026-10-02').accounts).toMatchObject([
        { sourceId: linkId, syncedAt: second, result: { fetched: 2, linked: 0, new: 1 }, open: 1 },
      ]);
      expect(opened.db.select().from(schema.auditLog).all()).toEqual(auditBefore);
      expect(accountBalances(opened.db, '2026-10-02')).toEqual(balancesBefore);
      expect(bankRecapEntryIds(opened.db, 'unknown-source', second)).toBeNull();
      expect(bankRecapEntryIds(opened.db, linkId, '2026-01-01T00:00:00Z')).toBeNull();
      // A repeat fetch has no new identities, even while older work is still open.
      nextDay();
      await service.tick();
      expect(readBankSyncRecap(opened.db, '2026-10-03').accounts[0]).toMatchObject({
        result: { new: 0 },
        open: 0,
      });
      expect(bankRecapEntryIds(opened.db, linkId, first)).toEqual(firstIds);
    },
  );

  it('keeps identical provider references on different accounts separate and filters before pagination', async () => {
    await service.tick();
    const candidate = candidates()[0]!;
    // Provider references are scoped to accounts, not globally unique.
    createBooking(
      opened.db,
      {
        accountId: 'spar',
        date: row.date,
        amountCents: row.amountCents,
        source: 'bank',
        importKey: 'bank-sync:' + candidate.dedupeKey,
        splits: [{ amountCents: row.amountCents }],
      },
      { actor: 'synthetic' },
    );
    const first = service.status().connections[0]!.accounts[0]!.lastSyncAt!;
    expect(bankRecapEntryIds(opened.db, linkId, first)).toEqual([candidate.id]);
    expect(readBankSyncRecap(opened.db, '2026-10-01').accounts[0]!.open).toBe(1);
    nextDay();
    vi.mocked(provider.transactions).mockResolvedValue(
      batch([
        row,
        { ...row, reference: 'new-a', amountCents: -1401 },
        { ...row, reference: 'new-b', amountCents: -1501 },
      ]),
    );
    await service.tick();
    const second = service.status().connections[0]!.accounts[0]!.lastSyncAt!;
    const api = createLedgerApi({
      db: opened.db,
      today: () => '2026-10-02',
      stepUp: async (_c, next) => next(),
    });
    const path = `/inbox?bankSource=${linkId}&bankRecap=${encodeURIComponent(second)}&limit=1`;
    const page1 = (await (await api.request(path)).json()) as { entries: { id: string }[] };
    expect(page1).toMatchObject({ count: 2, totalEntries: 2, next: 1 });
    expect(page1).not.toHaveProperty('bankProgress');
    const page2 = (await (await api.request(path + '&offset=1')).json()) as {
      entries: { id: string }[];
    };
    expect(page2).toMatchObject({ count: 2, totalEntries: 2, next: null });
    expect(page1.entries[0]!.id).not.toBe(page2.entries[0]!.id);
    expect([page1.entries[0]!.id, page2.entries[0]!.id]).not.toContain(candidate.id);
    expect((await api.request('/inbox?bankRecap=' + encodeURIComponent(second))).status).toBe(400);
    expect(
      (await api.request(`/inbox?bankSource=${linkId}&bankRecap=2026-01-01T00:00:00Z`)).status,
    ).toBe(409);
  });

  it('reports missing historical provenance without guessing new rows', () => {
    opened.db
      .update(schema.bankSyncAccount)
      .set({ lastSyncAt: '2026-09-01T12:00:00Z', lastResult: { fetched: 3, linked: 0, new: 3 } })
      .where(eq(schema.bankSyncAccount.id, linkId))
      .run();
    expect(readBankSyncRecap(opened.db, '2026-10-01').accounts[0]).toMatchObject({ open: null });
  });

  it('defaults new connections to decision 41 while preserving explicit confirmation-first policy', async () => {
    await service.start('Bank A', 'AT', 'new-owner-session');
    const fresh = service.status().connections.find((c) => c.id !== consentId)!;
    expect(fresh.bookedToLedger).toBe(true);
    expect(service.status().connections.find((c) => c.id === consentId)?.bookedToLedger).toBe(
      false,
    );
    // A connection with no stored override also follows decision 41.
    opened.db.delete(schema.appSetting).run();
    expect(service.status().connections.find((c) => c.id === consentId)?.bookedToLedger).toBe(true);
  });

  it('exposes the daily request budget and blocks manual runs before the provider is called', () => {
    opened.db
      .update(schema.bankSyncAccount)
      .set({ requestDay: '2026-10-01', requestCount: 4 })
      .run();
    expect(service.status().connections[0]).toMatchObject({
      manualBlockedReason: expect.stringContaining('Tageslimit'),
      manualAvailableAt: '2026-10-01T22:00:00.000Z',
      accounts: [{ requestsToday: 4, requestLimit: 4 }],
    });
    expect(() => service.requestRun(consentId)).toThrow('Tageslimit');
    now = new Date('2026-10-01T22:00:00.000Z');
    expect(service.status().connections[0]).toMatchObject({
      manualBlockedReason: null,
      accounts: [{ requestsToday: 0 }],
    });
    expect(service.requestRun(consentId)).toEqual({ queued: true });
  });

  it.each([
    ['2026-03-29T03:00:00Z', '2026-03-29T22:00:00.000Z'],
    ['2026-10-25T03:00:00Z', '2026-10-25T23:00:00.000Z'],
  ])('resets the request budget at Vienna midnight on %s', (time, next) => {
    now = new Date(time);
    opened.db.update(schema.bankSyncConsent).set({ validUntil: '2027-03-01T00:00:00Z' }).run();
    opened.db
      .update(schema.bankSyncAccount)
      .set({ requestDay: time.slice(0, 10), requestCount: 4 })
      .run();
    expect(service.status().connections[0]).toMatchObject({ manualAvailableAt: next });
  });

  it('excludes older inbox matches from the fetched-row result', async () => {
    await service.tick();
    createBooking(
      opened.db,
      {
        accountId: 'giro',
        date: row.date,
        amountCents: row.amountCents,
        status: 'confirmed',
        splits: [{ amountCents: row.amountCents, categoryId: 'essen' }],
      },
      { actor: 'owner' },
    );
    nextDay();
    vi.mocked(provider.transactions).mockResolvedValue(batch([]));
    await service.tick();
    expect(service.status().connections[0]?.accounts[0]?.lastResult).toEqual({
      fetched: 0,
      linked: 0,
      new: 0,
    });
  });

  it('persists the last complete account result across retries and filters the source inbox', async () => {
    createBooking(
      opened.db,
      {
        accountId: 'giro',
        date: row.date,
        amountCents: row.amountCents,
        status: 'confirmed',
        splits: [{ amountCents: row.amountCents, categoryId: 'essen' }],
      },
      { actor: 'owner' },
    );
    vi.mocked(provider.transactions).mockResolvedValue(
      batch([row, { ...row, reference: 'entry-b', amountCents: -301 }]),
    );
    await service.tick();
    expect(service.status().connections[0]?.accounts[0]).toMatchObject({
      lastResult: { fetched: 2, linked: 1, new: 1 },
      open: 1,
    });
    createBooking(
      opened.db,
      {
        accountId: 'giro',
        date: row.date,
        amountCents: -901,
        splits: [{ amountCents: -901 }],
      },
      { actor: 'owner' },
    );
    expect(readInbox(opened.db, '2026-10-01', linkId).entries.map((e) => e.id)).toEqual([
      candidates().find((c) => c.amountCents === -301)!.id,
    ]);
    service.confirm(candidates().find((c) => c.amountCents === -301)!.id, 'essen');
    expect(service.status().connections[0]?.accounts[0]).toMatchObject({ open: 0 });
    nextDay();
    vi.mocked(provider.transactions).mockRejectedValue(new BankError('unavailable'));
    await service.tick();
    service = new BankSync(opened.db, provider, box, 'https://budget.example', () => now);
    expect(service.status().connections[0]?.accounts[0]).toMatchObject({
      lastResult: { fetched: 2, linked: 1, new: 1 },
      warnings: [expect.objectContaining({ title: 'Bankabruf fehlgeschlagen' })],
    });
  });
  it('applies an income default only at owner classification, with cash unchanged by undo', async () => {
    categories.create(
      opened.db,
      { id: 'salary', name: 'Gehalt', kind: 'income', class: null, groupId: 'g' },
      { actor: 'tester' },
    );
    saveIncomeMonthRules(opened.db, [{ scope: 'category', targetId: 'salary', nextMonth: true }], {
      actor: 'owner',
    });
    service.setPolicy(consentId, true);
    vi.mocked(provider.transactions).mockResolvedValue(batch([{ ...row, amountCents: 200001 }]));
    vi.mocked(provider.balance).mockResolvedValue({
      amountCents: 300001,
      currency: 'EUR',
      date: row.date,
    });
    await service.tick();
    const booking = opened.db.select().from(schema.booking).get()!;
    expect(booking.incomeNextMonth).toBe(false);
    expect(opened.db.select().from(schema.bookingSplit).get()?.categoryId).toBeNull();
    const groupId = randomUUID();
    updateBooking(
      opened.db,
      booking.id,
      { splits: [{ amountCents: 200001, categoryId: 'salary', incomeTypeId: 'income-salary' }] },
      { actor: 'owner', groupId },
    );
    expect(opened.db.select().from(schema.booking).get()?.incomeNextMonth).toBe(true);
    undo(opened.db, { groupId }, { actor: 'owner' });
    expect(opened.db.select().from(schema.booking).get()?.incomeNextMonth).toBe(false);
    expect(opened.db.select().from(schema.bookingSplit).get()?.categoryId).toBeNull();
    expect(
      accountBalances(opened.db, '2026-10-01').find((a) => a.accountId === 'giro')?.balanceCents,
    ).toBe(300001);
  });
  it('counts BOOK immediately by default, leaves PDNG as a candidate, and never assigns a category', async () => {
    opened.db.delete(schema.appSetting).run();
    expect(
      accountBalances(opened.db, '2026-10-01').find((a) => a.accountId === 'giro')?.balanceCents,
    ).toBe(100000);
    vi.mocked(provider.transactions).mockResolvedValue(
      batch([row, { ...row, reference: 'pending-a', bankStatus: 'pending', amountCents: -301 }]),
    );
    await service.tick();
    expect(service.status().connections[0]?.bookedToLedger).toBe(true);
    expect(
      accountBalances(opened.db, '2026-10-01').find((a) => a.accountId === 'giro')?.balanceCents,
    ).toBe(98799);
    expect(bookedBalance(opened.db, 'giro', '2026-10-01')).toBe(100000);
    const bookings = opened.db.select().from(schema.booking).all();
    expect(bookings).toHaveLength(1);
    expect(bookings[0]).toMatchObject({
      status: 'pending',
      source: 'bank',
      incomeNextMonth: false,
    });
    expect(opened.db.select().from(schema.bookingSplit).all()).toMatchObject([
      { categoryId: null, incomeTypeId: null },
    ]);
    const inbox = readInbox(opened.db, '2026-10-01').entries;
    expect(inbox.filter((i) => i.type === 'booking')).toHaveLength(1);
    expect(
      inbox.filter((i) => i.type === 'stored' && i.refType === 'bank-sync-candidate'),
    ).toHaveLength(1);
    expect(inbox.filter((i) => i.kind === 'reconciliation')).toHaveLength(0);
    nextDay();
    await service.tick();
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(1);
    const pending = candidates().find((c) => c.bankStatus === 'pending')!;
    service.confirm(pending.id, 'essen');
    expect(
      accountBalances(opened.db, '2026-10-02').find((a) => a.accountId === 'giro')?.balanceCents,
    ).toBe(98498);
  });
  it('links an unambiguous recurring debit from a new bank line and undoes it in one step (#1102)', async () => {
    service.setPolicy(consentId, true);
    createExpectedPayment(
      opened.db,
      {
        name: 'Abo A',
        accountId: 'giro',
        payeeId: 'p1',
        categoryId: 'essen',
        dueDay: 30,
        startDate: '2026-09-01',
      },
      { validFrom: '2026-09-01', amountCents: 1201 },
      { actor: 'tester' },
      '2026-10-01',
    );
    learnBankPayee(opened.db, linkId, 'Shop A', 'p1', { actor: 'tester' });
    await service.tick();
    const linked = opened.db
      .select()
      .from(schema.expectedOccurrence)
      .all()
      .filter((o) => o.bookingId !== null);
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({ dueDate: '2026-09-30', status: 'received' });
    const entry = opened.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.entityId, linked[0]!.id))
      .all()
      .find((e) => e.actor === 'bank-sync' && e.action === 'update')!;
    undo(opened.db, { groupId: entry.groupId! }, { actor: 'tester' });
    expect(
      opened.db
        .select()
        .from(schema.expectedOccurrence)
        .all()
        .filter((o) => o.bookingId !== null),
    ).toHaveLength(0);
    // The next run does not link the same booking again.
    matchOccurrences(opened.db, '2026-10-01');
    expect(
      opened.db
        .select()
        .from(schema.expectedOccurrence)
        .all()
        .filter((o) => o.bookingId !== null),
    ).toHaveLength(0);
  });
  it('leaves fitting income unlinked and overdue debits expected during bank sync (#1102)', async () => {
    service.setPolicy(consentId, true);
    for (const kind of ['inflow', 'outflow'] as const) {
      createExpectedPayment(
        opened.db,
        {
          name: kind === 'inflow' ? 'Eingang A' : 'Abo A',
          kind,
          accountId: 'giro',
          payeeId: 'p1',
          dueDay: 20,
          startDate: '2026-09-01',
        },
        { validFrom: '2026-09-01', amountCents: 1201 },
        { actor: 'tester' },
        '2026-10-01',
      );
    }
    createBooking(
      opened.db,
      {
        accountId: 'giro',
        date: '2026-09-20',
        amountCents: 1201,
        payeeId: 'p1',
        splits: [{ amountCents: 1201 }],
      },
      { actor: 'tester' },
    );
    const before = opened.db.select().from(schema.expectedOccurrence).all();
    await service.tick();
    expect(opened.db.select().from(schema.expectedOccurrence).all()).toEqual(before);
    expect(before.filter((o) => o.dueDate === '2026-09-20')).toMatchObject([
      { status: 'expected', bookingId: null },
      { status: 'expected', bookingId: null },
    ]);
    // The explicit user run still links income and closes unmatched overdue occurrences.
    expect(matchOccurrences(opened.db, '2026-10-01')).toMatchObject({ received: 1, missed: 1 });
  });

  it('does not refresh the amount status of existing links during bank sync (#1102)', async () => {
    service.setPolicy(consentId, true);
    const { payment } = createExpectedPayment(
      opened.db,
      { name: 'Abo A', accountId: 'giro', payeeId: 'p1', dueDay: 30 },
      { validFrom: '2026-09-01', amountCents: 1201 },
      { actor: 'tester' },
      '2026-10-01',
    );
    const bookingId = createBooking(
      opened.db,
      {
        accountId: 'giro',
        date: row.date,
        amountCents: row.amountCents,
        payeeId: 'p1',
        splits: [{ amountCents: row.amountCents }],
      },
      { actor: 'tester' },
    );
    const occurrence = opened.db
      .select()
      .from(schema.expectedOccurrence)
      .all()
      .find((o) => o.expectedPaymentId === payment.id && o.dueDate === row.date)!;
    linkOccurrence(opened.db, occurrence.id, bookingId, { actor: 'tester' });
    // A stale status would be refreshed by the user-triggered matcher.
    opened.db
      .update(schema.expectedOccurrence)
      .set({ status: 'deviating' })
      .where(eq(schema.expectedOccurrence.id, occurrence.id))
      .run();
    const before = opened.db.select().from(schema.expectedOccurrence).all();
    await service.tick();
    expect(opened.db.select().from(schema.expectedOccurrence).all()).toEqual(before);
    matchOccurrences(opened.db, '2026-10-01');
    expect(
      opened.db
        .select()
        .from(schema.expectedOccurrence)
        .where(eq(schema.expectedOccurrence.id, occurrence.id))
        .get(),
    ).toMatchObject({
      status: 'received',
      bookingId,
    });
  });

  it('promotes a stable pending identity once and does not resurrect a deleted booking', async () => {
    service.setPolicy(consentId, true);
    vi.mocked(provider.transactions).mockResolvedValue(batch([{ ...row, bankStatus: 'pending' }]));
    await service.tick();
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(0);
    vi.mocked(provider.transactions).mockResolvedValue(batch([row]));
    nextDay();
    await service.tick();
    expect(candidates()).toHaveLength(1);
    expect(candidates()[0]?.bankStatus).toBe('booked');
    const booking = opened.db.select().from(schema.booking).get()!;
    deleteBooking(opened.db, booking.id, { actor: 'owner' });
    nextDay();
    await service.tick();
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(1);
    expect(opened.db.select().from(schema.booking).get()?.deletedAt).not.toBeNull();
  });

  it.each([false, true])(
    'keeps one known candidate when PDNG and BOOK overlap (immediate posting: %s)',
    async (immediate) => {
      service.setPolicy(consentId, immediate);
      const pending = { ...row, bankStatus: 'pending' } as const;
      const booked = { ...row, date: '2026-10-01', amountCents: -1202 };
      vi.mocked(provider.transactions).mockResolvedValue(batch([pending]));
      await service.tick();
      const id = candidates()[0]!.id;
      nextDay();
      vi.mocked(provider.transactions).mockResolvedValue(
        batch(immediate ? [booked, pending] : [pending, booked]),
      );
      await service.tick();
      expect(candidates()).toHaveLength(1);
      nextDay();
      // Repeat the overlap after it is recorded as BOOK.
      await service.tick();
      nextDay();
      vi.mocked(provider.transactions).mockResolvedValue(batch([pending]));
      await service.tick();

      expect(candidates()).toMatchObject([
        { id, bankStatus: 'booked', date: '2026-10-01', amountCents: -1202 },
      ]);
      expect(bookedBalance(opened.db, 'giro', '2026-09-30')).toBe(100000);
      if (immediate) {
        expect(opened.db.select().from(schema.booking).all()).toMatchObject([
          { status: 'pending', date: '2026-10-01', amountCents: -1202 },
        ]);
        expect(bookedBalance(opened.db, 'giro', '2026-10-01')).toBe(100000);
        expect(accountBalances(opened.db, '2026-10-01')[0]?.balanceCents).toBe(98798);
        return;
      }
      expect(opened.db.select().from(schema.booking).all()).toHaveLength(0);
      const { bookingId, groupId } = service.confirm(id, null, {
        splits: [
          { categoryId: 'essen', amountCents: -701 },
          { categoryId: 'reise', amountCents: -501 },
        ],
      });
      expect(opened.db.select().from(schema.booking).all()).toMatchObject([
        { id: bookingId, status: 'confirmed', date: '2026-10-01', amountCents: -1202 },
      ]);
      expect(opened.db.select().from(schema.bookingSplit).all()).toMatchObject([
        { categoryId: 'essen', amountCents: -701 },
        { categoryId: 'reise', amountCents: -501 },
      ]);
      expect(bookedBalance(opened.db, 'giro', '2026-09-30')).toBe(100000);
      expect(bookedBalance(opened.db, 'giro', '2026-10-01')).toBe(98798);
      undo(opened.db, { groupId }, { actor: 'owner' });
      expect(bookedBalance(opened.db, 'giro', '2026-10-01')).toBe(100000);
      expect(candidates()).toMatchObject([{ id, bankStatus: 'booked', amountCents: -1202 }]);
    },
  );
  it('keeps automatic ledger creation replayable without replaying provider history', async () => {
    service.setPolicy(consentId, true);
    await service.tick();
    const audit = opened.db
      .select()
      .from(schema.auditLog)
      .all()
      .find((a) => a.entityType === 'booking')!;
    const result = undo(opened.db, { groupId: audit.groupId! }, { actor: 'owner' });
    expect(
      accountBalances(opened.db, '2026-10-01').find((a) => a.accountId === 'giro')?.balanceCents,
    ).toBe(100000);
    expect(candidates()).toHaveLength(1);
    const redo = undo(opened.db, { groupId: result.groupId }, { actor: 'owner' });
    expect(
      accountBalances(opened.db, '2026-10-01').find((a) => a.accountId === 'giro')?.balanceCents,
    ).toBe(98799);
    expect(redo.entries.length).toBeGreaterThan(0);
  });
  it('undoes all BOOK postings from a fetch together without changing PDNG or the bank observation', async () => {
    opened.db.delete(schema.appSetting).run();
    vi.mocked(provider.transactions).mockResolvedValue(
      batch([
        row,
        { ...row, reference: 'booked-b', amountCents: -2302 },
        { ...row, reference: 'pending-b', bankStatus: 'pending', amountCents: -401 },
      ]),
    );
    await service.tick();
    expect(
      accountBalances(opened.db, '2026-10-01').find((a) => a.accountId === 'giro')?.balanceCents,
    ).toBe(96497);
    const postingGroups = opened.db
      .select()
      .from(schema.auditLog)
      .all()
      .filter((a) => a.entityType === 'booking' && a.actor === 'bank-sync')
      .map((a) => a.groupId!);
    expect(postingGroups).toHaveLength(2);
    expect(new Set(postingGroups).size).toBe(1);
    const observation = opened.db.select().from(schema.bankSyncAccount).get()!;
    undo(opened.db, { groupId: postingGroups[0]! }, { actor: 'owner' });
    expect(
      accountBalances(opened.db, '2026-10-01').find((a) => a.accountId === 'giro')?.balanceCents,
    ).toBe(100000);
    expect(candidates()).toHaveLength(3);
    expect(candidates().find((c) => c.bankStatus === 'pending')?.amountCents).toBe(-401);
    expect(opened.db.select().from(schema.bankSyncAccount).get()).toEqual(observation);
    nextDay();
    await service.tick();
    expect(
      accountBalances(opened.db, '2026-10-02').find((a) => a.accountId === 'giro')?.balanceCents,
    ).toBe(100000);
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(2);
    expect(
      opened.db
        .select()
        .from(schema.booking)
        .all()
        .every((b) => b.deletedAt !== null),
    ).toBe(true);
  });
  it('keeps the recorded split booking intact for explicit review when PDNG settles differently', async () => {
    service.setPolicy(consentId, true);
    const pending = { ...row, bankStatus: 'pending' } as const;
    const booked = { ...row, date: '2026-10-01', amountCents: -1202 };
    vi.mocked(provider.transactions).mockResolvedValue(batch([pending]));
    await service.tick();
    const id = candidates()[0]!.id;
    const splits = [
      { categoryId: 'essen', amountCents: -701 },
      { categoryId: 'reise', amountCents: -500 },
    ];
    const { bookingId } = service.confirm(id, null, { splits });
    nextDay();
    vi.mocked(provider.transactions).mockResolvedValue(batch([booked]));
    await service.tick();
    nextDay();
    vi.mocked(provider.transactions).mockResolvedValue(batch([pending, booked]));
    await service.tick();
    expect(candidates()).toMatchObject([
      { id, bankStatus: 'booked', date: '2026-10-01', amountCents: -1202 },
    ]);
    expect(opened.db.select().from(schema.booking).all()).toMatchObject([
      { id: bookingId, date: '2026-09-30', amountCents: -1201 },
    ]);
    expect(opened.db.select().from(schema.bookingSplit).all()).toMatchObject(splits);
    expect(
      storedInbox('2026-10-02').find((item) => item.id === 'bank-changed:' + id)?.detail,
    ).toContain('2026-10-01');
    expect(
      accountBalances(opened.db, '2026-10-02').find((a) => a.accountId === 'giro')?.balanceCents,
    ).toBe(98799);

    const groupId = randomUUID();
    const correctedSplits = [
      { categoryId: 'essen', amountCents: -701 },
      { categoryId: 'reise', amountCents: -501 },
    ];
    updateBooking(
      opened.db,
      bookingId,
      { date: '2026-10-01', amountCents: -1202, splits: correctedSplits },
      { actor: 'owner', groupId },
    );
    expect(opened.db.select().from(schema.booking).all()).toMatchObject([
      { id: bookingId, date: '2026-10-01', amountCents: -1202 },
    ]);
    expect(opened.db.select().from(schema.bookingSplit).all()).toMatchObject(correctedSplits);
    expect(bookedBalance(opened.db, 'giro', '2026-09-30')).toBe(100000);
    expect(bookedBalance(opened.db, 'giro', '2026-10-01')).toBe(98798);
    undo(opened.db, { groupId }, { actor: 'owner' });
    expect(opened.db.select().from(schema.bookingSplit).all()).toMatchObject(splits);
    expect(bookedBalance(opened.db, 'giro', '2026-09-30')).toBe(98799);
  });
  it('explicitly confirms an automatic BOOK again after undo without duplicating it', async () => {
    service.setPolicy(consentId, true);
    await service.tick();
    const audit = opened.db
      .select()
      .from(schema.auditLog)
      .all()
      .find((a) => a.entityType === 'booking')!;
    undo(opened.db, { groupId: audit.groupId! }, { actor: 'owner' });
    service.confirm(candidates()[0]!.id, 'essen');
    expect(opened.db.select().from(schema.booking).all()).toMatchObject([
      { status: 'confirmed', deletedAt: null },
    ]);
    expect(opened.db.select().from(schema.bookingSplit).all()).toMatchObject([
      { categoryId: 'essen' },
    ]);
    expect(bookedBalance(opened.db, 'giro', '2026-10-01')).toBe(98799);
  });
  it('catches up, stages only, warns on expiry and literal balance difference, dedupes repeated runs', async () => {
    await service.tick();
    expect(provider.transactions).toHaveBeenCalledWith(
      'synthetic-uid',
      '2026-09-01',
      '2026-10-01',
      expect.any(Function),
    );
    expect(
      opened.db
        .select()
        .from(schema.bankSyncAccount)
        .where(eq(schema.bankSyncAccount.id, linkId))
        .get(),
    ).toMatchObject({
      balanceCents: 98799,
      balanceDate: '2026-09-30',
      balanceFetchedAt: now.toISOString(),
    });
    expect(candidates()).toHaveLength(1);
    expect(bookedBalance(opened.db, 'giro', '2026-10-01')).toBe(100000);
    const inbox = storedInbox('2026-10-01');
    expect(inbox.filter((i) => i.kind === 'consent')).toHaveLength(1);
    expect(inbox.filter((i) => i.kind === 'reconciliation')).toHaveLength(0);
    expect(connection()).toMatchObject({
      lastSuccessAt: now.toISOString(),
      nextRunAt: '2026-10-02T02:30:00.000Z',
      failures: 0,
      leaseUntil: null,
    });
    await service.tick();
    expect(provider.transactions).toHaveBeenCalledTimes(1);
    nextDay();
    await service.tick();
    expect(candidates()).toHaveLength(1);
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(0);
    expect(JSON.stringify(service.status())).not.toMatch(
      /synthetic-uid|synthetic-session|synthetic-hash|initiator|secret/,
    );
  });
  it('confirms through ledger validation and undoes the booking and inbox decision together', async () => {
    await service.tick();
    const id = candidates()[0]!.id;
    const result = service.confirm(id, 'essen');
    expect(bookedBalance(opened.db, 'giro', '2026-10-01')).toBe(98799);
    expect(() => service.confirm(id, 'essen')).toThrow();
    const undone = undo(opened.db, { groupId: result.groupId }, { actor: 'owner' });
    expect(bookedBalance(opened.db, 'giro', '2026-10-01')).toBe(100000);
    expect(storedInbox('2026-10-01').some((i) => i.id === id)).toBe(true);
    undo(opened.db, { groupId: undone.groupId }, { actor: 'owner' });
    expect(bookedBalance(opened.db, 'giro', '2026-10-01')).toBe(98799);
    undo(opened.db, { groupId: result.groupId }, { actor: 'owner' });
    service.confirm(id, 'essen');
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(1);
  });
  it('rolls back invalid confirmation and preserves a rejected item across repeated sync', async () => {
    await service.tick();
    const id = candidates()[0]!.id;
    expect(() => service.confirm(id, 'missing-category')).toThrow();
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(0);
    expect(
      opened.db.select().from(schema.inboxItem).where(eq(schema.inboxItem.id, id)).get()!
        .resolvedAt,
    ).toBeNull();
    resolveInboxItem(opened.db, id, { actor: 'owner' });
    nextDay();
    await service.tick();
    expect(candidates()).toHaveLength(1);
    expect(storedInbox('2026-10-02').some((i) => i.id === id)).toBe(false);
  });
  it('keeps identical purchases without ids, deduping the next complete window', async () => {
    vi.mocked(provider.transactions).mockResolvedValue(
      batch([
        { ...row, reference: null },
        { ...row, reference: null },
      ]),
    );
    await service.tick();
    expect(candidates()).toHaveLength(2);
    nextDay();
    await service.tick();
    expect(candidates()).toHaveLength(2);
  });
  it('does not publish partial pages or advance success on failure; obeys retry-after and manual throttle', async () => {
    vi.mocked(provider.transactions).mockRejectedValue(new BankError('rate_limited', 3600));
    await service.tick();
    expect(candidates()).toHaveLength(0);
    expect(connection()).toMatchObject({
      failures: 1,
      lastSuccessAt: null,
      nextRunAt: '2026-10-01T04:00:00.000Z',
      leaseUntil: null,
    });
    expect(() => service.requestRun(consentId)).toThrow();
    now = new Date('2026-10-01T03:59:59Z');
    await service.tick();
    expect(provider.transactions).toHaveBeenCalledTimes(1);
    now = new Date('2026-10-01T04:00:00Z');
    vi.mocked(provider.transactions).mockResolvedValue(batch([row]));
    await service.tick();
    expect(candidates()).toHaveLength(1);
    expect(connection().failures).toBe(0);
  });
  it('single claim excludes concurrent workers and expired/paused consents', async () => {
    let release!: (rows: ReturnType<typeof batch>) => void;
    vi.mocked(provider.transactions).mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const first = service.tick();
    expect(connection().nextRunAt).toBe('2026-10-01T03:15:00.000Z');
    await service.tick();
    expect(provider.transactions).toHaveBeenCalledTimes(1);
    release(batch([row]));
    await first;
    now = new Date('2026-10-16T03:00:00Z');
    await service.tick();
    expect(provider.transactions).toHaveBeenCalledTimes(1);
    service.pause(consentId);
    expect(() => service.requestRun(consentId)).toThrow();
  });
  it('requires owner-picked EUR mapping and locks mapping once data was fetched', async () => {
    expect(() => service.map(linkId, 'usd', '2026-09-01')).toThrow();
    expect(() => service.map(linkId, 'giro', '2020-01-01')).toThrow();
    expect(() => service.map(linkId, 'giro', '2026-10-02')).toThrow();
    service.map(linkId, 'giro', '2026-09-01');
    await service.tick();
    expect(() => service.map(linkId, 'spar', '2026-09-01')).toThrow();
  });
  it('binds a one-use state to the initiating session and encrypts account/session ids', async () => {
    await service.start('Bank A', 'AT', 'initiator-a');
    const state = vi.mocked(provider.authorize).mock.calls[0]![1];
    await expect(service.callback('synthetic-code', state, 'initiator-b')).rejects.toThrow();
    const result = await service.callback('synthetic-code', state, 'initiator-a');
    await expect(service.callback('synthetic-code', state, 'initiator-a')).rejects.toThrow();
    expect(provider.session).toHaveBeenCalledTimes(1);
    const saved = opened.db
      .select()
      .from(schema.bankSyncConsent)
      .where(eq(schema.bankSyncConsent.id, result.id))
      .get()!;
    expect(saved.stateHash).toBe(createHash('sha256').update(state).digest('hex'));
    expect(box.open(saved.secret!, result.id)).toBe('synthetic-session');
    expect(
      opened.db
        .select()
        .from(schema.bankSyncAccount)
        .where(eq(schema.bankSyncAccount.consentId, result.id))
        .get()!.accountId,
    ).toBeNull();
    const audits = JSON.stringify(opened.db.select().from(schema.auditLog).all());
    expect(audits).not.toContain('synthetic-session');
    expect(audits).not.toContain('synthetic-code');
    expect(audits).not.toContain(state);
  });
  it('caps a validity longer than requested and rejects one in the past with its own code', async () => {
    await service.start('Bank A', 'AT', 'initiator-a');
    const state = vi.mocked(provider.authorize).mock.calls[0]![1];
    vi.mocked(provider.session).mockResolvedValueOnce({
      id: 'synthetic-session',
      validUntil: '2031-01-01T00:00:00.000Z',
      accounts: [{ uid: 'synthetic-uid', label: 'Konto A', currency: 'EUR' }],
    });
    const result = await service.callback('synthetic-code', state, 'initiator-a');
    const saved = opened.db
      .select()
      .from(schema.bankSyncConsent)
      .where(eq(schema.bankSyncConsent.id, result.id))
      .get()!;
    expect(saved.status).toBe('active');
    expect(saved.validUntil).toBe(new Date(now.getTime() + 15_552_000_000).toISOString());

    await service.start('Bank A', 'AT', 'initiator-b');
    const state2 = vi.mocked(provider.authorize).mock.calls[1]![1];
    vi.mocked(provider.session).mockResolvedValueOnce({
      id: 'synthetic-session',
      validUntil: '2026-09-30T00:00:00.000Z',
      accounts: [{ uid: 'synthetic-uid', label: 'Konto A', currency: 'EUR' }],
    });
    await expect(service.callback('synthetic-code', state2, 'initiator-b')).rejects.toThrow();
    const failed = opened.db
      .select()
      .from(schema.bankSyncConsent)
      .where(
        eq(schema.bankSyncConsent.stateHash, createHash('sha256').update(state2).digest('hex')),
      )
      .get()!;
    expect(failed.status).toBe('failed');
    expect(JSON.stringify(readInbox(opened.db, '2026-10-01'))).toContain('invalid_validity');
  });
  it('shows the failing field in the inbox message without provider values', async () => {
    await service.start('Bank A', 'AT', 'initiator-a');
    const state = vi.mocked(provider.authorize).mock.calls[0]![1];
    vi.mocked(provider.session).mockRejectedValueOnce(
      new BankError('invalid_response', 900, 'too_small@accounts.0.uid'),
    );
    await expect(service.callback('synthetic-code', state, 'initiator-a')).rejects.toThrow();
    expect(JSON.stringify(readInbox(opened.db, '2026-10-01'))).toContain(
      'Fehlerklasse: invalid_response (too_small@accounts.0.uid)',
    );
  });
  it('cannot restore consumed consent protocol state even with forced undo', async () => {
    await service.start('Bank A', 'AT', 'initiator-a');
    const log = opened.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.entityType, 'bank_sync_consent'))
      .get()!;
    expect(() =>
      undo(opened.db, { groupId: log.groupId! }, { actor: 'owner' }, { force: true }),
    ).toThrow(/protocol/);
  });
  it('turns foreign-currency and unavailable booked balances into errors without staged rows', async () => {
    vi.mocked(provider.balance).mockResolvedValue({
      amountCents: 20,
      currency: 'USD',
      date: '2026-09-30',
    });
    await service.tick();
    expect(candidates()).toHaveLength(0);
    expect(connection().lastSuccessAt).toBeNull();
  });
  it('undoes a mapping before fetching but blocks forced remapping afterwards', async () => {
    const result = service.map(linkId, 'spar', '2026-09-01');
    undo(opened.db, { groupId: result.groupId }, { actor: 'owner' });
    expect(
      opened.db
        .select()
        .from(schema.bankSyncAccount)
        .where(eq(schema.bankSyncAccount.id, linkId))
        .get()!.accountId,
    ).toBe('giro');
    const second = service.map(linkId, 'spar', '2026-09-01');
    await service.tick();
    expect(() =>
      undo(opened.db, { groupId: second.groupId }, { actor: 'owner' }, { force: true }),
    ).toThrow();
  });
  it('rolls back the entire account stage when its audit fails', async () => {
    opened.sqlite.exec(
      "CREATE TRIGGER reject_bank_audit BEFORE INSERT ON audit_log WHEN NEW.entity_type = 'bank_sync_candidate' BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END",
    );
    await service.tick();
    expect(candidates()).toHaveLength(0);
    expect(
      opened.db
        .select()
        .from(schema.inboxItem)
        .all()
        .filter((i) => i.refType === 'bank-sync-candidate'),
    ).toHaveLength(0);
    expect(connection().lastSuccessAt).toBeNull();
    expect(connection().failures).toBe(1);
  });
  it('updates unconfirmed references and keeps new additions without failing the run', async () => {
    await service.tick();
    nextDay();
    vi.mocked(provider.transactions).mockResolvedValue(
      batch([
        { ...row, reference: 'new-entry' },
        { ...row, amountCents: -1202, date: '2026-10-01', memo: 'Shop B' },
      ]),
    );
    await service.tick();
    expect(candidates()).toHaveLength(2);
    expect(candidates()[0]!.amountCents).toBe(-1202);
    expect(connection().failures).toBe(0);
    expect(candidates()[0]).toMatchObject({ date: '2026-10-01', memo: 'Shop B' });
    expect(storedInbox('2026-10-02').find((i) => i.id === candidates()[0]!.id)).toMatchObject({
      title: 'Bankumsatz geändert – prüfen',
      detail: expect.stringContaining('Shop B'),
    });
    service.confirm(candidates()[0]!.id, 'essen');
    expect(bookedBalance(opened.db, 'giro', '2026-10-02')).toBe(98798);
  });
  it('warns on changed confirmed history once, preserving the candidate, booking and decision', async () => {
    await service.tick();
    const id = candidates()[0]!.id;
    service.confirm(id, 'essen');
    nextDay();
    vi.mocked(provider.transactions).mockResolvedValue(
      batch([{ ...row, amountCents: -1202, memo: 'Shop B' }]),
    );
    await service.tick();
    expect(candidates()[0]!.amountCents).toBe(-1201);
    expect(bookedBalance(opened.db, 'giro', '2026-10-02')).toBe(98799);
    expect(connection().failures).toBe(0);
    const warning = storedInbox('2026-10-02').find((i) => i.id === 'bank-changed:' + id)!;
    expect(warning).toMatchObject({
      title: 'Bankumsatz geändert',
      detail: expect.stringContaining('12,02'),
    });
    resolveInboxItem(opened.db, warning.id, { actor: 'owner' });
    nextDay();
    await service.tick();
    expect(storedInbox('2026-10-03').some((i) => i.id === warning.id)).toBe(false);
    vi.mocked(provider.transactions).mockResolvedValue(batch([{ ...row, amountCents: -1203 }]));
    nextDay();
    await service.tick();
    expect(storedInbox('2026-10-04').find((i) => i.id === warning.id)?.detail).toContain('12,03');
  });
  it('preserves duplicate references by fingerprint and ordinal across repeated batches', async () => {
    vi.mocked(provider.transactions).mockResolvedValue(
      batch([row, row, { ...row, amountCents: -1202 }]),
    );
    await service.tick();
    expect(candidates().map((c) => c.amountCents)).toEqual([-1201, -1201, -1202]);
    nextDay();
    await service.tick();
    expect(candidates()).toHaveLength(3);
    expect(connection().failures).toBe(0);
  });
  it('retains existing fallback identities when a reused reference later includes PDNG', async () => {
    const other = { ...row, amountCents: -1202 };
    vi.mocked(provider.transactions).mockResolvedValue(batch([row, other]));
    await service.tick();
    const original = candidates();
    expect(original).toHaveLength(2);
    nextDay();
    vi.mocked(provider.transactions).mockResolvedValue(
      batch([row, { ...other, bankStatus: 'pending' }]),
    );
    await service.tick();
    expect(candidates()).toEqual(original);
  });
  it('keeps a previously unseen reference shared by different BOOK and PDNG rows separate', async () => {
    vi.mocked(provider.transactions).mockResolvedValue(
      batch([row, { ...row, bankStatus: 'pending', amountCents: -1202 }]),
    );
    await service.tick();
    expect(candidates()).toMatchObject([
      { bankStatus: 'booked', amountCents: -1201 },
      { bankStatus: 'pending', amountCents: -1202 },
    ]);
  });
  it('isolates a failed account stage and retries only that account, retaining each watermark', async () => {
    const secondId = randomUUID();
    opened.db
      .insert(schema.bankSyncAccount)
      .values({
        id: secondId,
        consentId,
        secret: box.seal('synthetic-uid-b', secondId),
        label: 'Konto B',
        currency: 'EUR',
        accountId: 'spar',
        fromDate: '2026-09-25',
      })
      .run();
    opened.sqlite.exec(
      "CREATE TRIGGER reject_first_bank_audit BEFORE INSERT ON audit_log WHEN NEW.entity_type = 'bank_sync_candidate' AND json_extract(NEW.after_json, '$.account_id') = 'giro' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END",
    );
    await service.tick();
    expect(candidates()).toMatchObject([{ accountId: 'spar' }]);
    const links = opened.db.select().from(schema.bankSyncAccount).all();
    expect(links.find((a) => a.id === linkId)!.lastSyncAt).toBeNull();
    expect(links.find((a) => a.id === secondId)!.lastSyncAt).toBe(now.toISOString());
    expect(connection().failures).toBe(1);
    opened.sqlite.exec('DROP TRIGGER reject_first_bank_audit');
    now = new Date('2026-10-01T03:15:00Z');
    await service.tick();
    expect(provider.transactions).toHaveBeenCalledTimes(3);
    expect(candidates()).toHaveLength(2);
    expect(connection().failures).toBe(0);
    nextDay();
    await service.tick();
    expect(provider.transactions).toHaveBeenLastCalledWith(
      'synthetic-uid-b',
      '2026-09-25',
      '2026-10-02',
      expect.any(Function),
    );
    expect(vi.mocked(provider.transactions).mock.calls[3]![1]).toBe('2026-09-10');
  });
  it('persists transactions without a balance date and shows only redacted skip counts', async () => {
    vi.mocked(provider.balance).mockResolvedValue({
      amountCents: 98799,
      currency: 'EUR',
      date: null,
    });
    vi.mocked(provider.transactions).mockResolvedValue({
      rows: [row],
      skippedInvalid: 2,
      skippedOutOfWindow: 3,
    });
    await service.tick();
    expect(candidates()).toHaveLength(1);
    expect(connection().lastSuccessAt).toBe(now.toISOString());
    const inbox = storedInbox('2026-10-01');
    expect(inbox.find((i) => i.id === 'bank-balance-date:giro')?.detail).toContain('ohne Stichtag');
    expect(inbox.find((i) => i.id === 'bank-skipped:' + linkId)?.detail).toBe(
      'Ungültige Zeilen: 2; außerhalb des Zeitraums: 3. Datenquelle prüfen.',
    );
    expect(inbox.filter((i) => i.kind === 'reconciliation')).toHaveLength(0);
  });
  it.each([
    ['history_unavailable', 'historischen Zeitraum'],
    ['auth_failed', 'Signierschlüssel'],
  ] as const)('shows a clear owner message for %s', async (code, message) => {
    vi.mocked(provider.transactions).mockRejectedValue(new BankError(code));
    await service.tick();
    expect(
      storedInbox('2026-10-01').find((i) => i.id === 'bank-error:' + linkId + ':' + code)?.detail,
    ).toContain(message);
    expect(candidates()).toHaveLength(0);
  });
  it('re-encrypts successful live identifiers using the current key version', async () => {
    const rotated = bankSecretBox('ab'.repeat(32), '2', { '1': 'cd'.repeat(32) });
    service = new BankSync(opened.db, provider, rotated, 'https://budget.example', () => now);
    await service.tick();
    const saved = opened.db.select().from(schema.bankSyncAccount).get()!;
    expect(saved.secret).toMatch(/^v2:/);
    expect(connection().secret).toMatch(/^v2:/);
    expect(rotated.open(saved.secret, saved.id)).toBe('synthetic-uid');
    expect(rotated.open(connection().secret!, consentId)).toBe('synthetic-session');
  });
  it('updates a single balance warning per account and suppresses it when candidates are open', async () => {
    vi.mocked(provider.transactions).mockResolvedValue(batch([]));
    await service.tick();
    const warnings = () =>
      opened.db
        .select()
        .from(schema.inboxItem)
        .all()
        .filter((i) => i.kind === 'reconciliation');
    expect(warnings()).toMatchObject([
      { id: 'bank-balance:giro', detail: expect.stringContaining('12,01') },
    ]);
    nextDay();
    vi.mocked(provider.balance).mockResolvedValue({
      amountCents: 98798,
      currency: 'EUR',
      date: '2026-10-01',
    });
    await service.tick();
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]!.detail).toContain('12,02');
    nextDay();
    vi.mocked(provider.transactions).mockResolvedValue(batch([row]));
    await service.tick();
    expect(warnings()[0]!.resolvedAt).not.toBeNull();
    resolveInboxItem(opened.db, candidates()[0]!.id, { actor: 'owner' });
    nextDay();
    await service.tick();
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]!.resolvedAt).toBeNull();
    resolveInboxItem(opened.db, warnings()[0]!.id, { actor: 'owner' });
    nextDay();
    await service.tick();
    expect(warnings()[0]!.resolvedAt).not.toBeNull();
  });
  it('reserves at most four requests per account/day across retries and service restarts', async () => {
    let requests = 0;
    vi.mocked(provider.transactions).mockImplementation(async (_uid, _from, _to, reserve) => {
      reserve!();
      requests++;
      throw new BankError('unavailable');
    });
    for (let attempt = 0; attempt < 6; attempt++) {
      await service.tick();
      now = new Date(connection().nextRunAt);
      service = new BankSync(opened.db, provider, box, 'https://budget.example', () => now);
      if (attempt === 4) break;
    }
    expect(requests).toBe(4);
    const saved = opened.db.select().from(schema.bankSyncAccount).get()!;
    expect(saved).toMatchObject({ requestDay: '2026-10-01', requestCount: 4, lastSyncAt: null });
    const log = opened.db
      .select()
      .from(schema.auditLog)
      .all()
      .find((a) => a.entityType === 'bank_sync_account')!;
    expect(() =>
      undo(opened.db, { groupId: log.groupId! }, { actor: 'owner' }, { force: true }),
    ).toThrow();
    await service.tick();
    expect(requests).toBe(5);
  });
  it.each(['pending', 'failed'])(
    'prunes expired %s callbacks, retaining audited tombstones',
    async (status) => {
      const id = randomUUID();
      opened.db
        .insert(schema.bankSyncConsent)
        .values({
          id,
          initiator: 'old-session',
          stateHash: id,
          label: 'Bank B',
          expiresAt: now.toISOString(),
          nextRunAt: now.toISOString(),
          status,
        })
        .run();
      await service.tick();
      expect(service.status().connections.some((c) => c.id === id)).toBe(false);
      expect(
        opened.db
          .select()
          .from(schema.bankSyncConsent)
          .where(eq(schema.bankSyncConsent.id, id))
          .get(),
      ).toMatchObject({ status: 'abandoned', initiator: '', usedAt: now.toISOString() });
      expect(connection().status).toBe('active');
      expect(
        opened.db
          .select()
          .from(schema.auditLog)
          .all()
          .some((a) => a.entityId === id),
      ).toBe(true);
    },
  );
  it('catches heartbeat write failures without throwing from the timer', async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    let release!: (batch: BankBatch) => void;
    vi.mocked(provider.transactions).mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    try {
      const run = service.tick();
      opened.sqlite.exec(
        "CREATE TRIGGER reject_heartbeat BEFORE UPDATE ON bank_sync_consent BEGIN SELECT RAISE(ABORT, 'synthetic private error'); END",
      );
      expect(() => vi.advanceTimersByTime(30000)).not.toThrow();
      expect(log).toHaveBeenCalledWith(
        'Bank sync: heartbeat write unavailable; SQLite may be busy.',
      );
      opened.sqlite.exec('DROP TRIGGER reject_heartbeat');
      release(batch([row]));
      await run;
      expect(connection().failures).toBe(0);
    } finally {
      vi.useRealTimers();
      log.mockRestore();
    }
  });
  it('refuses undo that would give one app account two active sources', () => {
    const result = service.map(linkId, 'spar', '2026-09-01');
    const secondId = randomUUID();
    opened.db
      .insert(schema.bankSyncAccount)
      .values({
        id: secondId,
        consentId,
        secret: box.seal('synthetic-uid-b', secondId),
        label: 'Konto B',
        currency: 'EUR',
        accountId: 'giro',
        fromDate: '2026-09-01',
      })
      .run();
    expect(() =>
      undo(opened.db, { groupId: result.groupId }, { actor: 'owner' }, { force: true }),
    ).toThrow(/active/);
    expect(
      opened.db
        .select()
        .from(schema.bankSyncAccount)
        .where(eq(schema.bankSyncAccount.id, linkId))
        .get()!.accountId,
    ).toBe('spar');
  });
});

describe('matching bank lines against existing bookings', () => {
  const existing = (
    date: string,
    amountCents = -1201,
    status: 'pending' | 'confirmed' = 'confirmed',
  ) =>
    createBooking(
      opened.db,
      {
        accountId: 'giro',
        date,
        amountCents,
        memo: 'Handnotiz',
        status,
        splits: [{ amountCents, categoryId: 'essen' }],
      },
      { actor: 'owner' },
    );
  const bookings = () => opened.db.select().from(schema.booking).all();
  const item = (id: string) =>
    opened.db.select().from(schema.inboxItem).where(eq(schema.inboxItem.id, id)).get()!;

  it('keeps memo-based payee cleanup intact when the provider supplies an IBAN', async () => {
    service.setPolicy(consentId, true);
    const memo = 'SEPA Lastschrift: Vermieter';
    const counterpartyIban = 'AT611904300234573201';
    vi.mocked(provider.transactions).mockResolvedValue(batch([{ ...row, memo, counterpartyIban }]));
    await service.tick();
    expect(candidates()[0]).toMatchObject({ counterpartyIban, memo });
    const posted = bookings()[0]!;
    expect(posted).toMatchObject({ bankRawText: memo, bankRawPayee: null, payeeId: 'p1' });
    expect(readBookingAssignments(opened.db, posted.id).cleanup.cleaned).toBe('Vermieter');
  });

  it('links a single match instead of creating a duplicate and keeps what the owner entered', async () => {
    service.setPolicy(consentId, true);
    const id = existing('2026-09-27');
    vi.mocked(provider.transactions).mockResolvedValue(
      batch([{ ...row, date: '2026-09-30', rawPayee: 'Shop A GmbH' }]),
    );
    await service.tick();
    expect(bookings()).toHaveLength(1);
    expect(bookings()[0]).toMatchObject({
      id,
      date: '2026-09-27',
      status: 'confirmed',
      memo: 'Handnotiz',
      source: 'manual',
      bankSourceId: linkId,
      bankRawText: 'Shop A',
      bankRawPayee: 'Shop A GmbH',
      importKey: 'bank-sync:' + candidates()[0]!.dedupeKey,
    });
    expect(opened.db.select().from(schema.bookingSplit).all()).toMatchObject([
      { categoryId: 'essen' },
    ]);
    expect(item(candidates()[0]!.id).resolution).toBe('Mit vorhandener Buchung verknüpft: ' + id);
    nextDay();
    await service.tick();
    expect(bookings()).toHaveLength(1);
  });
  it('links at the edge of the window, but not five days away', async () => {
    service.setPolicy(consentId, true);
    existing('2026-09-26');
    vi.mocked(provider.transactions).mockResolvedValue(batch([row]));
    await service.tick();
    expect(bookings()).toHaveLength(1);
    expect(bookings()[0]!.bankSourceId).toBe(linkId);
    nextDay();
    vi.mocked(provider.transactions).mockResolvedValue(
      batch([{ ...row, reference: 'entry-b', date: '2026-10-01' }]),
    );
    await service.tick();
    expect(bookings()).toHaveLength(2);
    expect(bookings().filter((b) => b.source === 'bank')).toHaveLength(1);
  });
  it('links eight hand-entered bookings dated a day early instead of duplicating them (#1499)', async () => {
    service.setPolicy(consentId, true);
    // Two amounts are ten cents apart; every booking is one day before its bank value date.
    const amounts = [-1_250, -1_260, -3_499, -7_010, -820, -15_000, -249, -61_300];
    const entered = amounts.map((amountCents, i) => ({
      id: existing(`2026-09-${20 + Math.floor(i / 2)}`, amountCents),
      amountCents,
      date: `2026-09-${20 + Math.floor(i / 2)}`,
      valueDate: `2026-09-${21 + Math.floor(i / 2)}`,
    }));
    const balance = () => accountBalances(opened.db, '2026-10-01');
    const before = balance();
    vi.mocked(provider.transactions).mockResolvedValue(
      batch(
        entered.map((b, i) => ({
          ...row,
          reference: `value-${i}`,
          date: b.valueDate,
          amountCents: b.amountCents,
          memo: `Muster Händler ${'abcdefgh'[i]}`,
        })),
      ),
    );
    await service.tick();
    expect(bookings()).toHaveLength(8);
    expect(balance()).toEqual(before);
    for (const b of entered) {
      const stored = bookings().find((x) => x.id === b.id)!;
      // The owner's date stays; the bank value date is kept with the bank line.
      expect(stored).toMatchObject({ date: b.date, source: 'manual', bankSourceId: linkId });
      const line = candidates().find((c) => 'bank-sync:' + c.dedupeKey === stored.importKey)!;
      expect(line).toMatchObject({ date: b.valueDate, amountCents: b.amountCents });
    }
  });
  it('links a locked migrated booking without touching its import key or status', async () => {
    service.setPolicy(consentId, true);
    const id = existing('2026-09-30');
    opened.db
      .update(schema.booking)
      .set({ source: 'migration', importKey: 'ynab:1', status: 'reconciled' })
      .where(eq(schema.booking.id, id))
      .run();
    await service.tick();
    expect(bookings()).toHaveLength(1);
    expect(bookings()[0]).toMatchObject({
      source: 'migration',
      importKey: 'ynab:1',
      status: 'reconciled',
      bankSourceId: linkId,
    });
  });
  it('posts without a match as an unchecked booking that stays visible in the inbox', async () => {
    service.setPolicy(consentId, true);
    await service.tick();
    expect(bookings()).toMatchObject([
      {
        status: 'pending',
        source: 'bank',
        bankSourceId: linkId,
        bankRawText: row.memo,
      },
    ]);
    expect(item(candidates()[0]!.id).resolution).toMatch(/^Als ungeprüfte Buchung angelegt/);
    expect(
      readInbox(opened.db, '2026-10-01').entries.filter((i) => i.type === 'booking'),
    ).toHaveLength(1);
  });
  it('leaves one ambiguous BOOK line open with immediate posting enabled', async () => {
    service.setPolicy(consentId, true);
    const recent = existing('2026-09-29');
    const older = existing('2026-10-01');
    for (const [id, ts] of [
      [older, '2026-10-01T01:00:00Z'],
      [recent, '2026-10-01T02:00:00Z'],
    ] as const) {
      opened.db.update(schema.auditLog).set({ ts }).where(eq(schema.auditLog.entityId, id)).run();
    }
    const before = bookings();
    await service.tick();
    expect(bookings()).toEqual(before);
    expect(bookedBalance(opened.db, 'giro', '2026-10-01')).toBe(97598);
    expect(candidates()).toHaveLength(1);
    const [candidate] = candidates();
    expect(candidate).toMatchObject({ bankStatus: 'booked', amountCents: -1201 });
    const open = item(candidate!.id);
    expect(open.resolvedAt).toBeNull();
    expect(open.detail).toContain('Mehrdeutige Zuordnung');
    expect(candidateMatches(opened.db, candidate!.id)).toMatchObject({
      preferredBookingId: recent,
      alternativeCount: 1,
    });
    nextDay();
    await service.tick();
    expect(item(candidate!.id).detail?.match(/Mehrdeutige Zuordnung/g)).toHaveLength(1);
    expect(item(candidate!.id).resolvedAt).toBeNull();
    expect(bookings()).toEqual(before);
    expect(bookedBalance(opened.db, 'giro', '2026-10-01')).toBe(97598);
  });
  it('keeps identical groups open, ranks by confirmation, and restores a choice with one Undo', async () => {
    service.setPolicy(consentId, true);
    const old = existing('2026-09-30');
    const recent = existing('2026-09-29');
    for (const [id, ts] of [
      [old, '2026-09-30T01:00:00Z'],
      [recent, '2026-09-30T02:00:00Z'],
    ] as const) {
      opened.db.update(schema.auditLog).set({ ts }).where(eq(schema.auditLog.entityId, id)).run();
    }
    const before = bookings();
    vi.mocked(provider.transactions).mockResolvedValue(
      batch([
        { ...row, reference: 'a' },
        { ...row, reference: 'b' },
      ]),
    );
    await service.tick();
    expect(bookings()).toEqual(before);
    expect(bookedBalance(opened.db, 'giro', '2026-10-01')).toBe(97598);
    const [a, b] = candidates();
    expect(candidates()).toHaveLength(2);
    for (const candidate of [a!, b!]) {
      expect(item(candidate.id).resolvedAt).toBeNull();
      expect(candidateMatches(opened.db, candidate.id)).toMatchObject({
        preferredBookingId: recent,
        alternativeCount: 1,
      });
    }
    const confirmed = mergeBankCandidate(
      opened.db,
      a!.id,
      old,
      { actor: 'owner' },
      now.toISOString(),
    );
    expect(confirmed.bookingId).toBe(old);
    expect(item(a!.id).resolvedAt).not.toBeNull();
    expect(() =>
      mergeBankCandidate(opened.db, b!.id, old, { actor: 'owner' }, now.toISOString()),
    ).toThrow();
    nextDay();
    await service.tick();
    expect(item(b!.id).resolvedAt).toBeNull();
    expect(bookedBalance(opened.db, 'giro', '2026-10-01')).toBe(97598);
    undo(opened.db, { groupId: confirmed.groupId }, { actor: 'owner' });
    expect(bookings()).toEqual(before);
    expect([item(a!.id).resolvedAt, item(b!.id).resolvedAt]).toEqual([null, null]);
  });
  it.each(['different target dates', 'competing source groups'])(
    '%s stay open without changing money or provenance',
    async (scenario) => {
      service.setPolicy(consentId, true);
      existing('2026-09-30');
      existing(scenario === 'different target dates' ? '2026-09-29' : '2026-09-30');
      const before = bookings();
      vi.mocked(provider.transactions).mockResolvedValue(
        batch([
          { ...row, reference: 'a' },
          { ...row, reference: 'b' },
          ...(scenario === 'competing source groups'
            ? [
                { ...row, reference: 'c', date: '2026-10-01' },
                { ...row, reference: 'd', date: '2026-10-01' },
              ]
            : []),
        ]),
      );
      await service.tick();
      expect(connection().failures).toBe(0);
      expect(bookings()).toEqual(before);
      expect(bookedBalance(opened.db, 'giro', '2026-10-01')).toBe(97598);
      for (const candidate of candidates()) {
        expect(item(candidate.id).resolvedAt).toBeNull();
        expect(item(candidate.id).detail).toContain('Mehrdeutige Zuordnung');
      }
      nextDay();
      await service.tick();
      expect(bookings()).toEqual(before);
      expect(candidates()).toHaveLength(scenario === 'competing source groups' ? 4 : 2);
    },
  );

  it('rolls back a failed automatic link and retries the 21-day overlap without advancing its watermark', async () => {
    const target = existing('2026-09-10');
    const before = bookings();
    opened.db
      .update(schema.bankSyncConsent)
      .set({ lastSuccessAt: '2026-10-01T02:00:00.000Z' })
      .where(eq(schema.bankSyncConsent.id, consentId))
      .run();
    opened.db
      .update(schema.bankSyncAccount)
      .set({ lastSyncAt: '2026-10-01T02:00:00.000Z' })
      .where(eq(schema.bankSyncAccount.id, linkId))
      .run();
    vi.mocked(provider.transactions).mockResolvedValue(batch([{ ...row, date: '2026-09-10' }]));
    opened.sqlite.exec(
      "CREATE TRIGGER reject_link_audit BEFORE INSERT ON audit_log WHEN NEW.entity_type = 'booking' BEGIN SELECT RAISE(ABORT, 'synthetic link failure'); END",
    );
    await service.tick();
    expect(provider.transactions).toHaveBeenLastCalledWith(
      'synthetic-uid',
      '2026-09-10',
      '2026-10-01',
      expect.any(Function),
    );
    expect(bookings()).toEqual(before);
    expect(candidates()).toEqual([]);
    expect(
      opened.db
        .select()
        .from(schema.bankSyncAccount)
        .where(eq(schema.bankSyncAccount.id, linkId))
        .get()!.lastSyncAt,
    ).toBe('2026-10-01T02:00:00.000Z');
    opened.sqlite.exec('DROP TRIGGER reject_link_audit');
    now = new Date('2026-10-01T03:15:00Z');
    await service.tick();
    expect(provider.transactions).toHaveBeenLastCalledWith(
      'synthetic-uid',
      '2026-09-10',
      '2026-10-01',
      expect.any(Function),
    );
    expect(bookings()).toHaveLength(1);
    expect(bookings()[0]).toMatchObject({ id: target, bankSourceId: linkId });
    const linkAudit = opened.db
      .select()
      .from(schema.auditLog)
      .all()
      .find((entry) => entry.entityType === 'booking' && entry.actor === 'bank-sync')!;
    undo(opened.db, { groupId: linkAudit.groupId! }, { actor: 'owner' });
    expect(bookings()).toEqual(before);
    expect(item(candidates()[0]!.id).resolvedAt).toBeNull();
  });
  it('keeps both singleton claims open without adding or altering money', async () => {
    service.setPolicy(consentId, true);
    existing('2026-09-30');
    vi.mocked(provider.transactions).mockResolvedValue(
      batch([
        { ...row, reference: 'a' },
        { ...row, reference: 'b' },
      ]),
    );
    await service.tick();
    expect(bookings()).toHaveLength(1);
    expect(bookings()[0]).toMatchObject({ source: 'manual', bankSourceId: null });
    expect(candidates()).toHaveLength(2);
    expect(candidates().map(({ id }) => item(id).resolvedAt)).toEqual([null, null]);
    expect(bookedBalance(opened.db, 'giro', '2026-10-01')).toBe(98799);
  });
  it('keeps an ambiguous candidate open when a provider revision would leave one match', async () => {
    service.setPolicy(consentId, true);
    existing('2026-09-30');
    existing('2026-09-30');
    const other = createBooking(
      opened.db,
      {
        accountId: 'giro',
        date: '2026-09-30',
        amountCents: -2402,
        splits: [{ amountCents: -2402 }],
        status: 'confirmed',
      },
      { actor: 'owner' },
    );
    await service.tick();
    const [candidate] = candidates();
    expect(item(candidate!.id).resolvedAt).toBeNull();
    expect(item(candidate!.id).detail).toContain('Mehrdeutige Zuordnung');
    nextDay();
    vi.mocked(provider.transactions).mockResolvedValue(
      batch([{ ...row, amountCents: -2402, memo: 'Synthetic revision' }]),
    );
    await service.tick();
    expect(item(candidate!.id).resolvedAt).toBeNull();
    expect(item(candidate!.id).detail).toContain('Mehrdeutige Zuordnung');
    expect(candidateMatches(opened.db, candidate!.id)).toMatchObject({
      preferredBookingId: other,
      alternativeCount: 0,
    });
    expect(bookedBalance(opened.db, 'giro', '2026-10-01')).toBe(95196);
  });
  it('matches an open candidate of an earlier fetch on the next fetch', async () => {
    await service.tick();
    expect(bookings()).toHaveLength(0);
    const id = candidates()[0]!.id;
    expect(item(id).resolvedAt).toBeNull();
    const booked = existing('2026-09-28');
    service.setPolicy(consentId, true);
    nextDay();
    vi.mocked(provider.transactions).mockResolvedValue(batch([]));
    await service.tick();
    expect(bookings()).toHaveLength(1);
    expect(bookings()[0]).toMatchObject({ id: booked, bankSourceId: linkId });
    expect(item(id).resolvedAt).not.toBeNull();
  });
  const undoneBankBooking = async () => {
    service.setPolicy(consentId, true);
    await service.tick();
    const created = bookings();
    expect(created).toHaveLength(1);
    const audit = opened.db
      .select()
      .from(schema.auditLog)
      .all()
      .find((a) => a.entityType === 'booking')!;
    undo(opened.db, { groupId: audit.groupId! }, { actor: 'owner' });
    const id = candidates()[0]!.id;
    expect(bookings()[0]!.deletedAt).not.toBeNull();
    expect(item(id).resolvedAt).toBeNull();
    return { id, deleted: created[0]!.id, key: created[0]!.importKey! };
  };
  it('links an undone line to an existing booking instead of pointing at the deleted one', async () => {
    const { id, deleted, key } = await undoneBankBooking();
    const migrated = existing('2026-09-29');
    nextDay();
    vi.mocked(provider.transactions).mockResolvedValue(batch([]));
    await service.tick();
    expect(item(id).resolution).toBe('Mit vorhandener Buchung verknüpft: ' + migrated);
    const target = bookings().find((b) => b.id === migrated)!;
    expect(target).toMatchObject({ bankSourceId: linkId, deletedAt: null });
    // The deleted row keeps the unique key, so the live one must not claim it.
    expect(target.importKey).toBeNull();
    expect(bookings().find((b) => b.id === deleted)).toMatchObject({ importKey: key });
    expect(bookings().filter((b) => !b.deletedAt)).toHaveLength(1);
  });
  it('keeps an undone line open when nothing matches and the ledger opt-in is off', async () => {
    const { id } = await undoneBankBooking();
    service.setPolicy(consentId, false);
    nextDay();
    vi.mocked(provider.transactions).mockResolvedValue(batch([]));
    await service.tick();
    expect(item(id).resolvedAt).toBeNull();
    expect(bookings().filter((b) => !b.deletedAt)).toHaveLength(0);
  });
  it('without the ledger opt-in links a match but never posts a line without one', async () => {
    existing('2026-09-30');
    vi.mocked(provider.transactions).mockResolvedValue(
      batch([row, { ...row, reference: 'other', amountCents: -500 }]),
    );
    await service.tick();
    expect(bookings()).toHaveLength(1);
    expect(bookings()[0]!.bankSourceId).toBe(linkId);
    const byAmount = candidates().find((c) => c.amountCents === -500)!;
    expect(item(byAmount.id).resolvedAt).toBeNull();
  });
});

describe('multi-currency source (currency XXX)', () => {
  const usd = { ...row, reference: 'usd-a', currency: 'USD', amountCents: -999 };
  beforeEach(() => {
    opened.db
      .update(schema.bankSyncAccount)
      .set({ currency: 'XXX' })
      .where(eq(schema.bankSyncAccount.id, linkId))
      .run();
    service.setPolicy(consentId, true);
  });
  it('can be mapped to an EUR app account', () => {
    opened.db
      .update(schema.bankSyncAccount)
      .set({ accountId: null, fromDate: null })
      .where(eq(schema.bankSyncAccount.id, linkId))
      .run();
    service.map(linkId, 'giro', '2026-09-01');
    expect(
      opened.db
        .select()
        .from(schema.bankSyncAccount)
        .where(eq(schema.bankSyncAccount.id, linkId))
        .get()!.accountId,
    ).toBe('giro');
  });
  it('books app-currency lines, holds foreign lines in the inbox and skips a missing balance', async () => {
    vi.mocked(provider.transactions).mockResolvedValue(batch([row, usd]));
    vi.mocked(provider.balance).mockResolvedValue(null);
    await service.tick();
    expect(provider.balance).toHaveBeenCalledWith('synthetic-uid', expect.any(Function), 'EUR');
    expect(connection().failures).toBe(0);
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(1);
    const foreign = candidates().find((c) => c.currency === 'USD')!;
    const inbox = opened.db
      .select()
      .from(schema.inboxItem)
      .where(eq(schema.inboxItem.id, foreign.id))
      .get()!;
    expect(inbox).toMatchObject({
      title: 'Fremdwährung, bitte manuell prüfen',
      resolvedAt: null,
    });
    expect(inbox.detail).toContain('-9,99 USD');
    expect(
      opened.db
        .select()
        .from(schema.inboxItem)
        .where(eq(schema.inboxItem.id, 'bank-balance-currency:giro'))
        .get(),
    ).toMatchObject({ title: 'Bankstand nicht in Kontowährung' });
    nextDay();
    await service.tick();
    expect(candidates()).toHaveLength(2);
    expect(opened.db.select().from(schema.booking).all()).toHaveLength(1);
  });
  it('uses a balance in the app currency when the bank reports one', async () => {
    vi.mocked(provider.transactions).mockResolvedValue(batch([usd]));
    await service.tick();
    expect(
      opened.db
        .select()
        .from(schema.bankSyncAccount)
        .where(eq(schema.bankSyncAccount.id, linkId))
        .get(),
    ).toMatchObject({ balanceCents: 98799, balanceDate: '2026-09-30' });
  });
});
