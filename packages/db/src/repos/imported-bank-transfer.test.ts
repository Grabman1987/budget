import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestDatabase, type OpenedDatabase } from '../client';
import { booking, bookingSplit, category, categoryGroup, contact } from '../schema';
import { assignmentFromBooking, listAssignmentRules } from './assignment-rules';
import { undo } from './audit';
import { bookingReviewedOn, recordBookingReview } from './booking-review';
import {
  AmbiguousBankTransferError,
  createBooking,
  getBooking,
  markBankBookingTransfer,
  updateBooking,
} from './bookings';
import { accounts } from './entities';

const ctx = { actor: 'owner' };
const date = '2026-09-10';
let opened: OpenedDatabase;

beforeEach(() => {
  opened = createTestDatabase();
  const { db } = opened;
  for (const [id, name, type, currency] of [
    ['a', 'Konto A', 'checking', 'EUR'],
    ['b', 'Konto B', 'credit_card', 'EUR'],
    ['c', 'Konto C', 'checking', 'USD'],
  ] as const)
    accounts.create(
      db,
      {
        id,
        name,
        type,
        currency,
        role: currency === 'EUR' ? 'budget' : 'reserve',
        onBudget: currency === 'EUR',
        openingDate: '2026-09-01',
        openingBalanceCents: 0,
      },
      ctx,
    );
  db.insert(categoryGroup).values({ id: 'group', name: 'Gruppe X' }).run();
  db.insert(category)
    .values({ id: 'fee', groupId: 'group', name: 'Kategorie X', class: 'need' })
    .run();
});
afterEach(() => opened.close());

function line(accountId = 'a', amountCents = -1275, bookedOn = date) {
  return createBooking(
    opened.db,
    {
      accountId,
      date: bookedOn,
      amountCents,
      status: 'pending',
      ...(accountId === 'a' ? { source: 'bank', bankRawText: 'Händler X' } : {}),
      splits: [{ amountCents }],
    },
    ctx,
  );
}
const convert = (id: string, extra = {}, target = 'b', counterpartId?: string) =>
  markBankBookingTransfer(opened.db, id, target, null, ctx, counterpartId, { date, ...extra });

it('links the unique opposite booking seven days later and round-trips the grouped Undo', () => {
  const { db } = opened;
  const id = line();
  const partner = line('b', 1275, '2026-09-17');
  const before = [getBooking(db, id), getBooking(db, partner)];
  const result = convert(id);
  expect(result.counterpartId).toBe(partner);
  expect(getBooking(db, partner)).toMatchObject({ date: '2026-09-17' });
  expect(getBooking(db, id)).toMatchObject({
    status: 'confirmed',
    transferId: getBooking(db, partner)?.transferId,
  });
  expect(bookingReviewedOn(db, id)).toBe(date);
  const inverse = undo(db, { groupId: result.groupId }, ctx);
  expect([getBooking(db, id), getBooking(db, partner)]).toEqual(before);
  expect(bookingReviewedOn(db, id)).toBeUndefined();
  undo(db, { groupId: inverse.groupId }, ctx);
  expect(getBooking(db, id)?.transferId).toBeTruthy();
});

it('creates a counter-booking when the only opposite amount is outside seven days', () => {
  const { db } = opened;
  const id = line();
  const distant = line('b', 1275, '2026-09-18');
  const result = convert(id);
  expect(result.counterpartId).not.toBe(distant);
  expect(getBooking(db, result.counterpartId)).toMatchObject({
    date,
    amountCents: 1275,
    accountId: 'b',
  });
  undo(db, { groupId: result.groupId }, ctx);
  expect(getBooking(db, result.counterpartId)).toBeUndefined();
});

it('returns all ambiguous candidates without writing and accepts an existing choice', () => {
  const id = line();
  const first = line('b', 1275, '2026-09-03');
  const second = line('b', 1275, '2026-09-16');
  const before = getBooking(opened.db, id);
  try {
    convert(id);
    expect.unreachable();
  } catch (error) {
    expect(error).toBeInstanceOf(AmbiguousBankTransferError);
    expect(
      (error as AmbiguousBankTransferError).candidates.map((candidate) => candidate.id).sort(),
    ).toEqual([first, second].sort());
  }
  expect(getBooking(opened.db, id)).toEqual(before);
  expect(() => convert(id, {}, 'b', 'missing')).toThrow('Gegenbuchung');
  expect(convert(id, {}, 'b', second).counterpartId).toBe(second);
});

it('keeps the original cash amount, links the net split and learns only the transfer target', () => {
  const { db } = opened;
  const id = line();
  const partner = line('b', 1200);
  const before = getBooking(db, id);
  const result = convert(id, { feeCents: 75, feeCategoryId: 'fee' });
  expect(result.counterpartId).toBe(partner);
  const target = getBooking(db, partner);
  expect(target?.transferId).toBeTruthy();
  expect(getBooking(db, id)).toMatchObject({
    amountCents: -1275,
    transferId: null,
    splits: [
      { amountCents: -1200, transferId: target?.transferId, categoryId: null },
      { amountCents: -75, transferId: null, categoryId: 'fee' },
    ],
  });
  expect(listAssignmentRules(db)).toHaveLength(0);
  expect(assignmentFromBooking(db, id)).toMatchObject({
    match: {
      conditions: [
        { type: 'counterparty', text: 'händler x' },
        { type: 'account', accountId: 'a' },
        { type: 'direction', direction: 'outflow' },
      ],
    },
    actions: { transferAccountId: 'b' },
  });
  undo(db, { groupId: result.groupId }, ctx);
  expect(getBooking(db, id)).toEqual(before);
  expect(getBooking(db, partner)?.transferId).toBeNull();
});

it.each(['reviewed', 'reconciled', 'transfer', 'contact', 'currency', 'invalid fee'])(
  'refuses a %s conversion without changing the source',
  (reason) => {
    const { db } = opened;
    const id = line();
    if (reason === 'reviewed') recordBookingReview(db, id, date, ctx);
    if (reason === 'reconciled')
      db.update(booking).set({ status: 'reconciled' }).where(eq(booking.id, id)).run();
    if (reason === 'transfer') convert(id);
    if (reason === 'contact') {
      db.insert(contact).values({ id: 'x', name: 'Kontakt X' }).run();
      db.update(bookingSplit).set({ contactId: 'x' }).where(eq(bookingSplit.bookingId, id)).run();
    }
    const before = getBooking(db, id);
    expect(() =>
      convert(
        id,
        reason === 'invalid fee' ? { feeCents: 1275, feeCategoryId: 'fee' } : {},
        reason === 'currency' ? 'c' : 'b',
      ),
    ).toThrow();
    expect(getBooking(db, id)).toEqual(before);
  },
);

it('lets the imported fee transfer counter-booking advance its bank status', () => {
  const { db } = opened;
  const id = line();
  const partner = line('b', 1200);
  convert(id, { feeCents: 75, feeCategoryId: 'fee' });
  updateBooking(db, partner, { status: 'confirmed', memo: 'Buchung X' }, ctx);
  expect(getBooking(db, partner)).toMatchObject({
    status: 'confirmed',
    memo: 'Buchung X',
    amountCents: 1200,
  });
});
