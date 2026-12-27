import {
  createBooking,
  createExpectedPayment,
  createTestDatabase,
  linkOccurrence,
  matchOccurrences,
  schema,
  unlinkOccurrence,
  type OpenedDatabase,
} from '@budget/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seedBasics } from '../../../../packages/db/src/repos/test-helpers';
import { createLedgerApi } from './index';

/** #1499 (F19): matching runs with the write, and a confirmed link teaches the next one. */
const TODAY = '2026-03-12';
const ctx = { actor: 'tester' };
let opened: OpenedDatabase;
let api: ReturnType<typeof createLedgerApi>;
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
  api = createLedgerApi({
    db: opened.db,
    today: () => TODAY,
    bankSync: null,
    stepUp: async (_c, next) => next(),
  });
});
afterEach(() => opened.close());

const plan = (over: Record<string, unknown>, amountCents = 2_100) =>
  createExpectedPayment(
    opened.db,
    { name: 'Plan', accountId: 'giro', dueDay: 10, startDate: '2026-02-01', ...over } as never,
    { validFrom: '2026-01-01', amountCents },
    ctx,
    TODAY,
  ).payment.id;
const occurrence = (paymentId: string, dueDate: string) =>
  opened.db
    .select()
    .from(schema.expectedOccurrence)
    .all()
    .find((o) => o.expectedPaymentId === paymentId && o.dueDate === dueDate)!;
const post = async (path: string, body: unknown) => {
  const response = await api.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(response.status, await response.clone().text()).toBeLessThan(300);
  return (await response.json()) as { groupId: string };
};
const bankLine = (date: string, text: string, amountCents = -2_100) =>
  createBooking(
    opened.db,
    {
      accountId: 'giro',
      date,
      amountCents,
      source: 'bank',
      memo: text,
      bankRawText: text,
      splits: [{ amountCents, categoryId: null }],
    },
    ctx,
  );
const open = (occurrenceId: string) =>
  opened.db
    .select()
    .from(schema.inboxItem)
    .all()
    .filter((i) => i.refId === occurrenceId && i.resolvedAt === null);

describe('after a write', () => {
  it('links a new transfer at once, releases it on undo and leaves other accounts alone', async () => {
    const id = plan({ targetAccountId: 'spar' });
    const elsewhere = plan({ accountId: 'spar', payeeId: 'p1', dueDay: 1 });
    const { groupId } = await post('/bookings', {
      type: 'transfer',
      fromAccountId: 'giro',
      toAccountId: 'spar',
      date: '2026-03-10',
      amountCents: 2_100,
    });
    expect(occurrence(id, '2026-03-10')).toMatchObject({ status: 'received' });
    expect(occurrence(id, '2026-03-10').bookingId).not.toBeNull();
    await post('/undo', { groupId });
    expect(occurrence(id, '2026-03-10').bookingId).toBeNull();
    expect(occurrence(elsewhere, '2026-03-01').bookingId).toBeNull();
    // The corrected entry links again: the undone one was no decision about the date.
    await post('/bookings', {
      type: 'transfer',
      fromAccountId: 'giro',
      toAccountId: 'spar',
      date: '2026-03-10',
      amountCents: 2_100,
    });
    expect(occurrence(id, '2026-03-10')).toMatchObject({ status: 'received' });
  });

  it('settles a date that was already marked as missed', async () => {
    const id = plan({ payeeId: 'p1', dueDay: 2, dateWindowDays: 3 });
    matchOccurrences(opened.db, TODAY);
    expect(occurrence(id, '2026-03-02').status).toBe('missed');
    await post('/bookings', {
      type: 'booking',
      accountId: 'giro',
      date: '2026-03-03',
      amountCents: -2_100,
      payeeId: 'p1',
    });
    expect(occurrence(id, '2026-03-02')).toMatchObject({ status: 'received' });
  });
});

describe('what a confirmed link teaches', () => {
  const february = 'IE 21,00 E-COMM 11.02.26 01:54 D2, MUSTER* CLOUD SUB D04 DUBLIN 4,';
  const march = 'US 21,00 E-COMM 11.03.26 07:12 D9, MUSTER* CLOUD SUB 94104 SAN FRANCISCO';

  it.each([
    ['with a payee', { payeeId: 'p1', categoryId: 'miete' }],
    ['with only a category', { categoryId: 'miete' }],
  ])('links the next bank line of the counterparty by itself (%s)', (_name, over) => {
    const id = plan(over);
    const first = bankLine('2026-02-11', february);
    matchOccurrences(opened.db, '2026-02-12');
    const due = occurrence(id, '2026-02-10');
    // Unknown counterparty: a proposal, never a link.
    expect(due.bookingId).toBeNull();
    expect(open(due.id)).toHaveLength(1);
    linkOccurrence(opened.db, due.id, first, ctx);
    const next = bankLine('2026-03-11', march);
    matchOccurrences(opened.db, TODAY);
    expect(occurrence(id, '2026-03-10').bookingId).toBe(next);
  });

  it('proposes the counterparty confirmed last when several bookings fit (#516)', () => {
    const id = plan({ categoryId: 'miete' });
    linkOccurrence(
      opened.db,
      occurrence(id, '2026-02-10').id,
      bankLine('2026-02-11', february),
      ctx,
    );
    bankLine('2026-03-10', 'AT 21,00 POS 10.03.26 10:00 K1, ANDERER LADEN 1010 WIEN');
    const known = bankLine('2026-03-12', march);
    matchOccurrences(opened.db, TODAY);
    const due = occurrence(id, '2026-03-10');
    expect(due.bookingId).toBeNull();
    expect(open(due.id).map((i) => i.id)).toEqual([`expected-link:${due.id}:${known}`]);
  });

  it('keeps an unlinked pair rejected although its counterparty is known', () => {
    const id = plan({ categoryId: 'miete' });
    linkOccurrence(
      opened.db,
      occurrence(id, '2026-02-10').id,
      bankLine('2026-02-11', february),
      ctx,
    );
    const next = bankLine('2026-03-11', march);
    matchOccurrences(opened.db, TODAY);
    const due = occurrence(id, '2026-03-10');
    expect(due.bookingId).toBe(next);
    unlinkOccurrence(opened.db, due.id, ctx);
    matchOccurrences(opened.db, TODAY);
    expect(occurrence(id, '2026-03-10').bookingId).toBeNull();
    expect(open(due.id)).toHaveLength(0);
  });

  it('never takes a transfer for a payment that names a payee', () => {
    const id = plan({ payeeId: 'p1' });
    createBooking(
      opened.db,
      {
        accountId: 'giro',
        date: '2026-03-10',
        amountCents: -2_100,
        splits: [{ amountCents: -2_100 }],
        payeeId: null,
      },
      ctx,
    );
    const { bookingId } = opened.db
      .select({ bookingId: schema.booking.id })
      .from(schema.booking)
      .all()[0]!;
    opened.db.insert(schema.transfer).values({ id: 't' }).run();
    opened.sqlite.prepare("UPDATE booking SET transfer_id = 't' WHERE id = ?").run(bookingId);
    matchOccurrences(opened.db, TODAY);
    const due = occurrence(id, '2026-03-10');
    expect(due.bookingId).toBeNull();
    expect(open(due.id)).toHaveLength(0);
  });
});
