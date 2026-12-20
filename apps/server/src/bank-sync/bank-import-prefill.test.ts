import { randomUUID } from 'node:crypto';
import { eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  createTestDatabase,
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

function post(rawPayee: string, date: string, amountCents = -1200) {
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
