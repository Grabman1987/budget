import { randomUUID } from 'node:crypto';
import { eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  applyBookingAssignment,
  getBooking,
  readInbox,
  prepareInboxBankSuggestions,
  createTestDatabase,
  deleteBooking,
  markBankBookingTransfer,
  readBookingAssignments,
  recordBookingReview,
  learnInboxAssignment,
  schema,
  updateBooking,
  type OpenedDatabase,
} from '@budget/db';
import { seedBasics } from '../../../../packages/db/src/repos/test-helpers';
import { BankSync } from './service';

// Sync finding F5. Synthetic stored bank candidates only; no provider is contacted.
let opened: OpenedDatabase;
let sync: BankSync;
const now = new Date('2026-11-01T12:00:00Z');
const owner = { actor: 'owner' };
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
  opened.db
    .insert(schema.bankSyncConsent)
    .values({
      id: 'consent',
      initiator: 'synthetic',
      stateHash: 'synthetic',
      expiresAt: now.toISOString(),
      label: 'Synthetic bank',
      nextRunAt: now.toISOString(),
    })
    .run();
  opened.db
    .insert(schema.bankSyncAccount)
    .values({
      id: 'source',
      consentId: 'consent',
      secret: 'not-used',
      label: 'Synthetic account',
      currency: 'EUR',
      accountId: 'giro',
    })
    .run();
  sync = new BankSync(opened.db, null as never, null as never, '', () => now);
});
afterEach(() => opened.close());

function post(
  rawPayee: string,
  date: string,
  amountCents = -1200,
  counterpartyIban: string | null = null,
) {
  const id = randomUUID();
  opened.db
    .insert(schema.bankSyncCandidate)
    .values({
      id,
      accountId: 'giro',
      dedupeKey: id,
      bankStatus: 'booked',
      date,
      amountCents,
      currency: 'EUR',
      memo: 'Synthetic bank text',
      rawPayee,
      counterpartyIban,
      sourceId: 'source',
    })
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
  sync.postExistingBooked({ apply: true });
  const row = opened.db
    .select()
    .from(schema.booking)
    .where(eq(schema.booking.importKey, 'bank-sync:' + id))
    .get()!;
  const splits = opened.db
    .select()
    .from(schema.bookingSplit)
    .where(eq(schema.bookingSplit.bookingId, row.id))
    .all();
  return { row, splits };
}

it('a new bank booking arrives with the payee its bank text is known for, still unchecked', () => {
  const { row, splits } = post('Vermieter', '2026-10-20');
  expect(row).toMatchObject({ payeeId: 'p1', status: 'pending', amountCents: -1200 });
  expect(splits).toMatchObject([{ categoryId: null, amountCents: -1200 }]);
});

it('an unknown bank text stays without payee and category', () => {
  const { row, splits } = post('Unbekannter Synthetikladen', '2026-10-20');
  expect(row).toMatchObject({ payeeId: null, status: 'pending' });
  expect(splits).toMatchObject([{ categoryId: null }]);
});

it('after one confirmed assignment the next booking of that payee arrives with its category and is not confirmed', () => {
  const first = post('Vermieter', '2026-10-20');
  updateBooking(
    opened.db,
    first.row.id,
    { status: 'confirmed', splits: [{ amountCents: -1200, categoryId: 'miete' }] },
    owner,
  );
  learnInboxAssignment(opened.db, first.row.id, owner);
  const second = post('Vermieter', '2026-10-27', -1300);
  expect(second.row).toMatchObject({ payeeId: 'p1', status: 'pending', amountCents: -1300 });
  expect(second.splits).toMatchObject([{ categoryId: 'miete', amountCents: -1300 }]);
  expect(
    opened.db.select().from(schema.booking).where(isNull(schema.booking.deletedAt)).all(),
  ).toHaveLength(2);
});

it('a payee that only starts like the bank text is not written, so no alias is learned from a guess', () => {
  const { row } = post('Vermieter Synthetik Hausverwaltung GmbH', '2026-10-20');
  expect(row.payeeId).toBeNull();
  expect(opened.db.select().from(schema.bankPayeeAlias).all()).toEqual([]);
});

function reviewed(
  date: string,
  categoryId = 'essen',
  amountCents = -1200,
  name = 'Synthetic Broker',
  iban: string | null = null,
) {
  const { row } = post(name, date, amountCents, iban);
  updateBooking(
    opened.db,
    row.id,
    { status: 'confirmed', payeeId: 'p1', splits: [{ amountCents, categoryId }] },
    owner,
  );
  recordBookingReview(opened.db, row.id, date, owner);
  return row.id;
}
const proposals = (id: string) =>
  readBookingAssignments(opened.db, id).suggestions.filter((r) =>
    r.id.startsWith('bank-proposal:'),
  );

it('proposes the two last reviewed transfers without creating or linking another leg', () => {
  for (const date of ['2026-08-01', '2026-09-01']) {
    const { row } = post('Synthetic Broker', date);
    markBankBookingTransfer(opened.db, row.id, 'spar', null, owner, undefined, { date });
  }
  const { row } = post(' SYNTHETIC   Broker ', '2026-10-01', -1450);
  expect(row).toMatchObject({ status: 'pending', transferId: null, payeeId: null });
  expect(proposals(row.id)).toMatchObject([
    {
      name: 'Umbuchung auf Sparen · wie zuletzt bestätigt',
      automatic: false,
      actions: { transferAccountId: 'spar' },
    },
  ]);
  expect(opened.db.select().from(schema.booking).all()).toHaveLength(5);
  const rule = proposals(row.id)[0]!;
  applyBookingAssignment(opened.db, row.id, rule.id, owner, rule.revision);
  expect(getBooking(opened.db, row.id)).toMatchObject({
    status: 'confirmed',
    transferId: expect.any(String),
  });
  expect(savedProposal(row.id)).toBeUndefined();
  expect(opened.db.select().from(schema.booking).all()).toHaveLength(6);
});

it('offers a payee and category, ignoring deleted, unreviewed, later and opposite-sign rows', () => {
  reviewed('2026-06-01');
  reviewed('2026-07-01');
  deleteBooking(opened.db, reviewed('2026-08-01', 'reise'), owner, { unlockReconciled: true });
  reviewed('2026-09-01', 'reise', 1200);
  const other = post('Synthetic Broker', '2026-09-12');
  updateBooking(
    opened.db,
    other.row.id,
    { status: 'confirmed', payeeId: 'p1', splits: [{ categoryId: 'reise', amountCents: -1200 }] },
    owner,
  );
  reviewed('2026-10-20', 'reise');
  const { row, splits } = post('Synthetic Broker', '2026-10-01', -1400);
  expect(row.status).toBe('pending');
  expect(splits[0]?.categoryId).toBeNull();
  const entries = prepareInboxBankSuggestions(
    opened.db,
    readInbox(opened.db, '2026-11-01').entries,
  );
  expect(entries.find((e) => e.type === 'booking' && e.bookingId === row.id)).toMatchObject({
    suggestion: { payeeId: 'p1', categoryId: 'essen', basis: 'Regel: Wie zuletzt bestätigt' },
  });
  expect(proposals(row.id)).toMatchObject([
    {
      automatic: false,
      name: 'Wie zuletzt bestätigt',
      actions: { payeeId: 'p1', categoryId: 'essen' },
    },
  ]);
});

it('does not learn from a single match or look past a conflicting recent decision', () => {
  reviewed('2026-06-01');
  expect(proposals(post('Synthetic Broker', '2026-07-01').row.id)).toEqual([]);
  reviewed('2026-08-01');
  reviewed('2026-09-01', 'reise');
  expect(proposals(post('Synthetic Broker', '2026-10-01').row.id)).toEqual([]);
});

it('uses the full IBAN ahead of the name and leaves exact own IBAN handling first', () => {
  const iban = 'AT61 1904 3002 3457 3201';
  reviewed('2026-06-01', 'essen', -1200, 'Synthetic Broker ' + iban);
  reviewed('2026-07-01', 'essen', -1200, 'Synthetic Broker ' + iban);
  expect(proposals(post('Synthetic Broker AT611904300234573202', '2026-08-01').row.id)).toEqual([]);
  expect(proposals(post('Other Name at611904300234573201', '2026-09-01').row.id)).toHaveLength(1);
  opened.db
    .update(schema.account)
    .set({ name: 'Synthetic savings ' + iban })
    .where(eq(schema.account.id, 'spar'))
    .run();
  expect(post('New Name ' + iban, '2026-10-01').row.transferId).not.toBeNull();
});

function savedProposal(id: string) {
  return opened.db
    .select()
    .from(schema.appSetting)
    .where(eq(schema.appSetting.id, 'bank-proposal:' + id))
    .get();
}

it('replays staged IBANs across name changes and deletes the hint with its booking', () => {
  const iban = 'AT611904300234573201';
  reviewed('2026-06-01', 'essen', -1200, 'Synthetic One', iban);
  reviewed('2026-07-01', 'essen', -1200, 'Synthetic Two', iban);
  const { row } = post('Synthetic Three', '2026-08-01', -1300, iban);
  expect(row.bankRawText).toBe('Synthetic bank text');
  expect(proposals(row.id)).toHaveLength(1);
  deleteBooking(opened.db, row.id, owner);
  expect(savedProposal(row.id)).toBeUndefined();
});

it('stops at 24 months even with a second decision just outside the window', () => {
  reviewed('2026-06-01');
  reviewed('2026-07-01');
  expect(proposals(post('Synthetic Broker', '2028-06-01').row.id)).toHaveLength(1);
  expect(proposals(post('Synthetic Broker', '2028-06-02').row.id)).toEqual([]);
});

it('stops after 512 reviewed rows even on a busy single day', () => {
  reviewed('2026-06-01');
  reviewed('2026-07-01');
  opened.sqlite.exec(`
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<511)
    INSERT INTO booking(id,account_id,date,amount_cents,source,bank_raw_payee)
    SELECT 'other-'||i,'giro','2026-08-01',-100,'bank','Synthetic Other' FROM n;
    INSERT INTO app_setting(id,value) SELECT 'ledger.booking-review.'||id,'2026-08-01' FROM booking WHERE id LIKE 'other-%';
  `);
  expect(proposals(post('Synthetic Broker', '2026-09-01').row.id)).toEqual([]);
  opened.sqlite.exec("DELETE FROM app_setting WHERE id='ledger.booking-review.other-1'");
  expect(proposals(post('Synthetic Broker', '2026-09-02').row.id)).toHaveLength(1);
});
