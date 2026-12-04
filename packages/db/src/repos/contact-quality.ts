import { CONTACT_QUALITY_SINCE, contactDuplicateSplitIds } from '@budget/domain';
import { and, eq, gte, isNull, ne, sql } from 'drizzle-orm';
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
  /** Same contact, date, amount and payee on another booking; a hint, nothing is blocked. */
  duplicate: boolean;
}

/**
 * Real-money contact movements of the current settlement that lack a payee or any note, or look
 * booked twice. Internal zero bookings (earmark, gift, write-off) are exempt by design. Read-only,
 * no guessing.
 */
export function contactQualityGaps(db: Executor): ContactQualityGap[] {
  const noteMissing = and(
    sql`trim(coalesce(${bookingSplit.memo}, '')) = ''`,
    sql`trim(coalesce(${booking.memo}, '')) = ''`,
  );
  const rows = db
    .select({
      bookingId: booking.id,
      splitId: bookingSplit.id,
      contactId: contact.id,
      date: booking.date,
      contactName: contact.name,
      amountCents: bookingSplit.amountCents,
      bookingAmountCents: booking.amountCents,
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
      ),
    )
    .orderBy(sql`${booking.date} desc`, booking.id, bookingSplit.sortOrder)
    .all();
  const duplicates = contactDuplicateSplitIds(rows);
  return rows.flatMap((r) => {
    const missingPayee = !r.payeeName?.trim();
    const missingNote = !!r.missingNote;
    const duplicate = duplicates.has(r.splitId);
    return missingPayee || missingNote || duplicate
      ? [
          {
            bookingId: r.bookingId,
            splitId: r.splitId,
            date: r.date,
            contactName: r.contactName,
            amountCents: r.amountCents,
            missingPayee,
            missingNote,
            duplicate,
          },
        ]
      : [];
  });
}
