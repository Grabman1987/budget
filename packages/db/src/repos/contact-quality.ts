import { CONTACT_QUALITY_SINCE } from '@budget/domain';
import { and, eq, gte, isNull, ne, or, sql } from 'drizzle-orm';
import { booking, bookingSplit, contact, payee } from '../schema';
import type { Executor } from './types';

export interface ContactQualityGap {
  bookingId: string;
  splitId: string;
  date: string;
  contactName: string;
  amountCents: number;
  missingPayee: boolean;
  missingNote: boolean;
}

/**
 * Real-money contact movements of the current settlement that lack a payee or any note. Internal
 * zero bookings (earmark, gift, write-off) are exempt by design. Read-only, no guessing.
 */
export function contactQualityGaps(db: Executor): ContactQualityGap[] {
  const noteMissing = and(
    sql`trim(coalesce(${bookingSplit.memo}, '')) = ''`,
    sql`trim(coalesce(${booking.memo}, '')) = ''`,
  );
  return db
    .select({
      bookingId: booking.id,
      splitId: bookingSplit.id,
      date: booking.date,
      contactName: contact.name,
      amountCents: bookingSplit.amountCents,
      payeeName: payee.name,
      missingNote: sql<number>`${noteMissing}`,
    })
    .from(bookingSplit)
    .innerJoin(booking, eq(booking.id, bookingSplit.bookingId))
    .innerJoin(contact, eq(contact.id, bookingSplit.contactId))
    .leftJoin(payee, eq(payee.id, booking.payeeId))
    .where(
      and(
        isNull(booking.deletedAt),
        gte(booking.date, CONTACT_QUALITY_SINCE),
        ne(booking.amountCents, 0),
        or(isNull(booking.payeeId), noteMissing),
      ),
    )
    .orderBy(sql`${booking.date} desc`, booking.id, bookingSplit.sortOrder)
    .all()
    .map((r) => ({
      bookingId: r.bookingId,
      splitId: r.splitId,
      date: r.date,
      contactName: r.contactName,
      amountCents: r.amountCents,
      missingPayee: !r.payeeName?.trim(),
      missingNote: !!r.missingNote,
    }));
}
