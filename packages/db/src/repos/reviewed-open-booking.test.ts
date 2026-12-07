import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { createTestDatabase, type OpenedDatabase } from '../client';
import { booking } from '../schema';
import { recordBookingReview } from './booking-review';
import { createBooking, getBooking, updateBooking } from './bookings';
import { seedBasics, testCtx as ctx } from './test-helpers';

let db: OpenedDatabase['db'];
const date = '2026-12-01';
const line = (categoryId: string | null) => {
  const id = createBooking(
    db,
    { accountId: 'giro', date, amountCents: -1_099, splits: [{ categoryId, amountCents: -1_099 }] },
    ctx,
  );
  recordBookingReview(db, id, '2026-12-02', ctx);
  return id;
};
const categorise = (id: string) =>
  updateBooking(db, id, { splits: [{ categoryId: 'essen', amountCents: -1_099 }] }, ctx);

beforeEach(() => {
  db = createTestDatabase().db;
  seedBasics(db);
});

it('lets the owner finish a booking that was confirmed in review without a category', () => {
  const id = line(null);
  categorise(id);
  expect(getBooking(db, id)?.splits[0]?.categoryId).toBe('essen');
});

it('keeps a categorised reviewed booking locked', () => {
  const id = line('miete');
  expect(() => categorise(id)).toThrow(/ausdrücklich frei/);
});

it('keeps a reconciled booking locked even without a category', () => {
  const id = line(null);
  db.update(booking).set({ status: 'reconciled' }).where(eq(booking.id, id)).run();
  expect(() => categorise(id)).toThrow();
  expect(getBooking(db, id)?.splits[0]?.categoryId).toBeNull();
});
