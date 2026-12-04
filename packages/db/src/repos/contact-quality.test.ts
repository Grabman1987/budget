import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestDatabase, type OpenedDatabase } from '../client';
import { seedBasics, testCtx } from './test-helpers';
import { createBooking, getBooking, updateBooking } from './bookings';
import { settleContact } from './contacts';
import { contactQualityGaps } from './contact-quality';
import { BookingInvariantError } from './errors';

let opened: OpenedDatabase;
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
});
afterEach(() => opened.close());

function outlay(
  date: string,
  extra: { payeeId?: string; memo?: string; amountCents?: number } = {},
) {
  const amount = extra.amountCents ?? 1000;
  return createBooking(
    opened.db,
    {
      accountId: 'giro',
      date,
      amountCents: -amount,
      ...(extra.payeeId ? { payeeId: extra.payeeId } : {}),
      ...(extra.memo ? { memo: extra.memo } : {}),
      splits: [{ categoryId: 'essen', contactId: 'k1', amountCents: -amount }],
    },
    testCtx,
    { contactModel: true },
  );
}

it('lets a settled outlay get a payee without unlock, but still refuses economic edits', () => {
  const id = outlay('2026-10-02');
  settleContact(
    opened.db,
    'k1',
    { accountId: 'giro', date: '2026-10-05', amountCents: 1000 },
    testCtx,
  );
  updateBooking(opened.db, id, { payeeId: 'p1' }, testCtx, { contactModel: true });
  expect(getBooking(opened.db, id)!.payeeId).toBe('p1');
  expect(() =>
    updateBooking(opened.db, id, { amountCents: -900 }, testCtx, { contactModel: true }),
  ).toThrow(BookingInvariantError);
});

it('lists only real-money contact movements of the current settlement that lack payee or note', () => {
  const noPayee = outlay('2026-10-03', { memo: 'Notiz' });
  const noNote = outlay('2026-10-04', { payeeId: 'p1' });
  outlay('2026-10-05', { payeeId: 'p1', memo: 'Notiz' });
  outlay('2026-09-30');
  const gaps = contactQualityGaps(opened.db);
  expect(gaps.map((g) => [g.bookingId, g.missingPayee, g.missingNote])).toEqual([
    [noNote, false, true],
    [noPayee, true, false],
  ]);
  expect(gaps[0]!.contactName).toBe('Freund');
});

it('flags the same payee, date and amount on two bookings as a possible duplicate', () => {
  const first = outlay('2026-10-06', { payeeId: 'p1', memo: 'Notiz', amountCents: 1500 });
  const second = outlay('2026-10-06', { payeeId: 'p1', memo: 'Notiz', amountCents: 1500 });
  outlay('2026-10-07', { payeeId: 'p1', memo: 'Notiz', amountCents: 1500 });
  const gaps = contactQualityGaps(opened.db);
  expect(gaps.map((g) => [g.bookingId, g.duplicate, g.missingPayee, g.missingNote]).sort()).toEqual(
    [
      [first, true, false, false],
      [second, true, false, false],
    ].sort(),
  );
});
