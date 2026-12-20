import { randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createBooking, createTestDatabase, schema, type OpenedDatabase } from '@budget/db';
import { seedBasics } from '../../../../packages/db/src/repos/test-helpers';
import { BankSync } from './service';

// Sync finding F6. Synthetic stored bank candidates and an invented IBAN; no provider is contacted.
const SAVINGS_IBAN = 'AT61 1904 3002 3457 3201';
let opened: OpenedDatabase;
let sync: BankSync;
const now = new Date('2026-11-01T12:00:00Z');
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
  for (const [id, accountId, label] of [
    ['source', 'giro', 'Synthetic account'],
    ['source-savings', 'spar', 'Synthetic savings ' + SAVINGS_IBAN],
  ] as const)
    opened.db
      .insert(schema.bankSyncAccount)
      .values({ id, consentId: 'consent', secret: 'not-used', label, currency: 'EUR', accountId })
      .run();
  sync = new BankSync(opened.db, null as never, null as never, '', () => now);
});
afterEach(() => opened.close());

function post(memo: string, date: string, amountCents: number, accountId = 'giro') {
  const id = randomUUID();
  opened.db
    .insert(schema.bankSyncCandidate)
    .values({
      id,
      accountId,
      dedupeKey: id,
      bankStatus: 'booked',
      date,
      amountCents,
      currency: 'EUR',
      memo,
      rawPayee: null,
      sourceId: accountId === 'giro' ? 'source' : 'source-savings',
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
  return id;
}
const live = (accountId: string) =>
  opened.db
    .select()
    .from(schema.booking)
    .where(and(eq(schema.booking.accountId, accountId), isNull(schema.booking.deletedAt)))
    .all();

it('a debit that names the full IBAN of one other own account arrives as a transfer, and the other bank line joins it', () => {
  post('Umbuchung an ' + SAVINGS_IBAN, '2026-10-20', -25000);
  const [debit] = live('giro');
  const [credit] = live('spar');
  expect(debit).toMatchObject({ amountCents: -25000, status: 'pending' });
  expect(debit!.transferId).not.toBeNull();
  expect(credit).toMatchObject({ amountCents: 25000, transferId: debit!.transferId });
  // The savings bank reports its side a day later: it ties to the existing leg, no third booking.
  post('Eingang vom Girokonto', '2026-10-21', 25000, 'spar');
  expect(live('spar')).toHaveLength(1);
  expect(live('spar')[0]).toMatchObject({ id: credit!.id, bankRawText: 'Eingang vom Girokonto' });
  expect(live('giro')).toHaveLength(1);
});

it('a partly known IBAN or an account name stays a proposal', () => {
  post('Umbuchung an Konto ...3201', '2026-10-20', -25000);
  post('Sparen', '2026-10-21', -100);
  expect(live('giro').map((b) => b.transferId)).toEqual([null, null]);
  expect(live('spar')).toEqual([]);
});

it.each(['2026-10-21', '2026-10-20'])(
  'an unlinked opposite booking entered by hand in the other account (%s) leaves the pair to the owner',
  (date) => {
    createBooking(
      opened.db,
      {
        accountId: 'spar',
        date,
        amountCents: 25000,
        status: 'pending',
        splits: [{ amountCents: 25000 }],
      },
      { actor: 'owner' },
    );
    post('Umbuchung an ' + SAVINGS_IBAN, '2026-10-20', -25000);
    expect(live('giro')[0]!.transferId).toBeNull();
    expect(live('spar')).toHaveLength(1);
  },
);
