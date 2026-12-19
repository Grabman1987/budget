import { and, eq, gte, gt, isNull, lte } from 'drizzle-orm';
import { addDays } from '@budget/domain';
import { booking, bookingSplit, contact, payee } from '../schema';
import { withGroup, type AuditContext } from './audit';
import { getBooking, updateBooking } from './bookings';
import { ensureAdvanceCategory } from './categories';
import { contactIdentityIds, listContactAliases, resolveContactForWrite } from './contact-label';
import { waiveContactOutlay } from './contact-waiver';
import { BookingInvariantError } from './errors';
import { runInTransaction, type Executor } from './types';

/** How far back a payment of the contact is still offered for assignment. */
const LOOKBACK_DAYS = 92;
const words = (text: string) =>
  text
    .toLocaleLowerCase('de-AT')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

export interface UnassignedContactReceipt {
  bookingId: string;
  date: string;
  amountCents: number;
  /** Payee, else the bank's payer name, else the memo. */
  label: string;
}

/**
 * Incoming payments that look like the contact's but are not booked as a repayment: a plain,
 * uncategorised receipt whose payee (or the bank's payer name) carries every word of the contact's
 * name or of one of its second names. Read only; nothing is assigned without the owner.
 */
export function unassignedContactReceipts(
  db: Executor,
  contactId: string,
  asOf: string,
): UnassignedContactReceipt[] {
  const ids = contactIdentityIds(db, contactId);
  const names = [
    ...ids.flatMap((id) => {
      const row = db.select({ name: contact.name }).from(contact).where(eq(contact.id, id)).get();
      return row ? [row.name] : [];
    }),
    ...ids.flatMap((id) => listContactAliases(db, id).map((a) => a.alias)),
  ]
    .map(words)
    .filter((w) => w.length > 0);
  if (names.length === 0) return [];
  const rows = db
    .select({
      id: booking.id,
      date: booking.date,
      amountCents: booking.amountCents,
      memo: booking.memo,
      rawPayee: booking.bankRawPayee,
      payeeName: payee.name,
    })
    .from(booking)
    .leftJoin(payee, eq(payee.id, booking.payeeId))
    .where(
      and(
        isNull(booking.deletedAt),
        isNull(booking.transferId),
        gt(booking.amountCents, 0),
        gte(booking.date, addDays(asOf, -LOOKBACK_DAYS)),
        lte(booking.date, asOf),
      ),
    )
    .all();
  return rows
    .filter((r) => {
      const from = [r.payeeName, r.rawPayee].filter((t): t is string => !!t).map(words);
      if (!from.some((have) => names.some((name) => name.every((w) => have.includes(w)))))
        return false;
      const splits = db.select().from(bookingSplit).where(eq(bookingSplit.bookingId, r.id)).all();
      return (
        splits.length === 1 &&
        !splits[0]!.contactId &&
        !splits[0]!.categoryId &&
        !splits[0]!.incomeTypeId &&
        !splits[0]!.transferId
      );
    })
    .map((r) => ({
      bookingId: r.id,
      date: r.date,
      amountCents: r.amountCents,
      label: r.payeeName ?? r.rawPayee ?? r.memo ?? '',
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.bookingId.localeCompare(b.bookingId));
}

/**
 * Book an offered payment as the contact's repayment: its one split moves to the advance category
 * with the contact. Bank amount, date and account stay; the statement then settles outlays in its
 * automatic order.
 */
export function assignContactReceipt(
  db: Executor,
  contactId: string,
  bookingId: string,
  ctx: AuditContext,
  today: string,
) {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    contactId = resolveContactForWrite(tx, contactId);
    if (!unassignedContactReceipts(tx, contactId, today).some((r) => r.bookingId === bookingId))
      throw new BookingInvariantError('Diese Zahlung lässt sich dem Kontakt nicht zuordnen.');
    const current = getBooking(tx, bookingId)!;
    updateBooking(
      tx,
      bookingId,
      {
        splits: [
          {
            categoryId: ensureAdvanceCategory(tx, grouped),
            contactId,
            amountCents: current.amountCents,
            memo: current.splits[0]?.memo ?? null,
          },
        ],
      },
      grouped,
    );
    return { bookingId, groupId: grouped.groupId };
  });
}

/** Take the open rest of several outlays over as a gift, in one change the owner can undo. */
export function giftContactOutlays(
  db: Executor,
  contactId: string,
  input: { items: { outlaySplitId: string; amountCents: number }[]; categoryId?: string },
  ctx: AuditContext,
  today: string,
) {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    if (new Set(input.items.map((i) => i.outlaySplitId)).size !== input.items.length)
      throw new BookingInvariantError('Jede Auslage nur einmal.');
    const bookingIds = input.items.map(
      (item) =>
        waiveContactOutlay(
          tx,
          contactId,
          item.outlaySplitId,
          {
            amountCents: item.amountCents,
            ...(input.categoryId ? { categoryId: input.categoryId } : {}),
          },
          grouped,
          today,
        ).bookingId,
    );
    return { bookingIds, groupId: grouped.groupId };
  });
}
