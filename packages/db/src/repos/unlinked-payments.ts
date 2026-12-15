import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { account, booking, expectedOccurrence, expectedPayment } from '../schema';
import { isRejectedPair, openLinkProposals, rejectedLinkPairs } from './expected-auto-link';
import { memoizedShared } from './request-memo';
import type { Executor } from './types';

/** The booking that already holds the amount of an open date. */
export interface UnlinkedPayment {
  settledOn: string;
  bookingId: string;
  accountId: string;
  cents: number;
}

/**
 * Open dates whose booking is already recorded but not linked (#1456), by `paymentId|dueDate`: the
 * cash holds the amount, so no plan may repeat it. Only a single pair with the exact amount,
 * account and date window counts, and only when nothing contradicts it: the booking is a raw bank
 * row without any detail, or the owner already sees the date as a link proposal. A `missed` date
 * needs the proposal. Pairs the owner rejected or took apart stay two payments. Never links.
 */
export function unlinkedPayments(db: Executor): ReadonlyMap<string, UnlinkedPayment> {
  return memoizedShared(db, 'unlinkedPayments', () => readUnlinkedPayments(db));
}

function readUnlinkedPayments(db: Executor): Map<string, UnlinkedPayment> {
  const proposed = [...openLinkProposals(db).keys()];
  const found = db
    .select({
      occurrenceId: expectedOccurrence.id,
      paymentId: expectedPayment.id,
      dueDate: expectedOccurrence.dueDate,
      bookingId: booking.id,
      settledOn: booking.date,
      accountId: booking.accountId,
      cents: booking.amountCents,
    })
    .from(expectedOccurrence)
    .innerJoin(expectedPayment, eq(expectedPayment.id, expectedOccurrence.expectedPaymentId))
    .innerJoin(account, eq(account.id, expectedPayment.accountId))
    .innerJoin(
      booking,
      and(
        eq(booking.accountId, account.id),
        eq(booking.amountCents, expectedOccurrence.expectedAmountCents),
        eq(booking.currency, 'EUR'),
        isNull(booking.deletedAt),
        isNull(booking.transferId),
        // A booking before the opening date is not part of the balance.
        sql`${booking.date} >= ${account.openingDate}`,
        sql`${booking.date} BETWEEN
          date(${expectedOccurrence.dueDate}, '-' || ${expectedPayment.dateWindowDays} || ' days') AND
          date(${expectedOccurrence.dueDate}, '+' || ${expectedPayment.dateWindowDays} || ' days')`,
      ),
    )
    .where(
      and(
        isNull(expectedOccurrence.deletedAt),
        isNull(expectedPayment.deletedAt),
        isNull(expectedOccurrence.bookingId),
        sql`NOT EXISTS (SELECT 1 FROM expected_payment_version v
          WHERE v.expected_payment_id = ${expectedPayment.id} AND v.deleted_at IS NULL
            AND v.currency <> 'EUR')`,
        sql`NOT EXISTS (SELECT 1 FROM expected_occurrence o
          WHERE o.booking_id = ${booking.id} AND o.deleted_at IS NULL)`,
        or(
          and(
            eq(expectedOccurrence.status, 'expected'),
            isNull(booking.payeeId),
            sql`NOT EXISTS (SELECT 1 FROM booking_split s WHERE s.booking_id = ${booking.id}
              AND (s.category_id IS NOT NULL OR s.income_type_id IS NOT NULL
                OR s.contact_id IS NOT NULL OR s.transfer_id IS NOT NULL))`,
          ),
          and(
            inArray(expectedOccurrence.status, ['expected', 'missed']),
            inArray(expectedOccurrence.id, proposed),
            sql`EXISTS (SELECT 1 FROM inbox_item i WHERE i.resolved_at IS NULL
              AND i.id = 'expected-link:' || ${expectedOccurrence.id} || ':' || ${booking.id})`,
          ),
        ),
      ),
    )
    .all();
  if (found.length === 0) return new Map();
  const rejected = rejectedLinkPairs(db, [...new Set(found.map((p) => p.occurrenceId))]);
  const pairs = found.filter((p) => !isRejectedPair(rejected, p.occurrenceId, p.bookingId));
  const single = (key: 'occurrenceId' | 'bookingId', value: string) =>
    pairs.filter((p) => p[key] === value).length === 1;
  return new Map(
    pairs
      .filter((p) => single('occurrenceId', p.occurrenceId) && single('bookingId', p.bookingId))
      .map(({ paymentId, dueDate, settledOn, bookingId, accountId, cents }) => [
        `${paymentId}|${dueDate}`,
        { settledOn, bookingId, accountId, cents },
      ]),
  );
}

/** The receipt of a planned transfer that is recorded on the target account without its debit. */
export interface UnlinkedCredit {
  bookingId: string;
  date: string;
}

/**
 * Receipts already booked on the target account of a planned transfer, by `paymentId|dueDate`
 * (#1456): exact amount inside the date window, not part of a recorded transfer, a single pair.
 */
export function unlinkedTransferCredits(db: Executor): ReadonlyMap<string, UnlinkedCredit> {
  return memoizedShared(db, 'unlinkedTransferCredits', () => {
    const pairs = db
      .select({
        paymentId: expectedPayment.id,
        dueDate: expectedOccurrence.dueDate,
        bookingId: booking.id,
        date: booking.date,
      })
      .from(expectedOccurrence)
      .innerJoin(expectedPayment, eq(expectedPayment.id, expectedOccurrence.expectedPaymentId))
      .innerJoin(account, eq(account.id, expectedPayment.targetAccountId))
      .innerJoin(
        booking,
        and(
          eq(booking.accountId, account.id),
          sql`${booking.amountCents} = -${expectedOccurrence.expectedAmountCents}`,
          isNull(booking.deletedAt),
          isNull(booking.transferId),
          sql`${booking.date} >= ${account.openingDate}`,
          sql`${booking.date} BETWEEN
            date(${expectedOccurrence.dueDate}, '-' || ${expectedPayment.dateWindowDays} || ' days') AND
            date(${expectedOccurrence.dueDate}, '+' || ${expectedPayment.dateWindowDays} || ' days')`,
        ),
      )
      .where(
        and(
          isNull(expectedOccurrence.deletedAt),
          isNull(expectedPayment.deletedAt),
          sql`NOT EXISTS (SELECT 1 FROM booking_split s WHERE s.booking_id = ${booking.id}
            AND (s.category_id IS NOT NULL OR s.income_type_id IS NOT NULL
              OR s.contact_id IS NOT NULL OR s.transfer_id IS NOT NULL))`,
          sql`NOT EXISTS (SELECT 1 FROM expected_occurrence o
            WHERE o.booking_id = ${booking.id} AND o.deleted_at IS NULL)`,
        ),
      )
      .all();
    const key = (p: (typeof pairs)[number]) => `${p.paymentId}|${p.dueDate}`;
    const single = (same: (p: (typeof pairs)[number]) => string, value: string) =>
      pairs.filter((p) => same(p) === value).length === 1;
    return new Map(
      pairs
        .filter((p) => single(key, key(p)) && single((q) => q.bookingId, p.bookingId))
        .map((p) => [key(p), { bookingId: p.bookingId, date: p.date }]),
    );
  });
}
