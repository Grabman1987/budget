import { bankAssignmentText, cleanBankPayee, matchesAssignment } from '@budget/domain';
import {
  account,
  booking as bookingTable,
  category,
  contact,
  expectedOccurrence,
  expectedPayment,
  getBooking,
  incomeType,
  listAssignmentRules,
  payee,
  queryBookings,
  readPayeeCleanup,
  type Db,
} from '@budget/db';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { ApiError } from './http';

/** Read-only context, including locked bookings. Never runs assignment or schedule writers. */
export function readBookingInspector(db: Db, id: string, today: string) {
  const booking = getBooking(db, id);
  if (!booking) throw new ApiError(404, 'not_found', 'Booking not found');
  const recipient = booking.payeeId
    ? db.select().from(payee).where(eq(payee.id, booking.payeeId)).get()
    : undefined;
  const usualCategory = recipient?.defaultCategoryId
    ? (db
        .select({ id: category.id, name: category.name })
        .from(category)
        .where(and(eq(category.id, recipient.defaultCategoryId), isNull(category.deletedAt)))
        .get() ?? null)
    : null;
  const history = booking.payeeId
    ? queryBookings(
        db,
        { payeeId: booking.payeeId, to: today, limit: 6, sort: 'date', direction: 'desc' },
        today,
      )
        .items.filter((row) => row.id !== id)
        .slice(0, 5)
        .map(({ id, date, amountCents, currency, accountName }) => ({
          id,
          date,
          amountCents,
          currency,
          accountName,
        }))
    : [];
  const nameOf = (
    table: typeof category | typeof contact | typeof incomeType,
    key: string | null,
  ): string | null =>
    key
      ? (db.select({ name: table.name }).from(table).where(eq(table.id, key)).get()?.name ?? null)
      : null;
  const transferAccount = (transferId: string): string | null =>
    db
      .select({ name: account.name })
      .from(bookingTable)
      .innerJoin(account, eq(account.id, bookingTable.accountId))
      .where(
        and(
          eq(bookingTable.transferId, transferId),
          ne(bookingTable.id, id),
          isNull(bookingTable.deletedAt),
        ),
      )
      .get()?.name ?? null;
  // Every part of a split booking by name; `names` stays empty for a part nobody assigned yet.
  const splits =
    booking.splits.length < 2
      ? []
      : booking.splits.map((split) => ({
          id: split.id,
          names: [
            nameOf(category, split.categoryId),
            split.transferId
              ? `Umbuchung ${split.amountCents < 0 ? 'auf' : 'von'} ${
                  transferAccount(split.transferId) ?? 'anderes Konto'
                }`
              : null,
            nameOf(contact, split.contactId),
            nameOf(incomeType, split.incomeTypeId),
          ].filter((name): name is string => name !== null),
          amountCents: split.amountCents,
          memo: split.memo,
        }));
  // The bank's own words, unless the note above already is exactly that text.
  const bankText = [booking.bankRawPayee, booking.bankRawText]
    .map((text) => text?.trim() ?? '')
    .filter((text, i, all) => text && text !== booking.memo?.trim() && all.indexOf(text) === i);
  const matchRow = {
    ...booking,
    rawText: bankAssignmentText(booking.bankRawPayee, booking.bankRawText ?? booking.memo ?? ''),
    counterparty:
      booking.source === 'bank'
        ? cleanBankPayee(
            booking.bankRawPayee,
            booking.bankRawText ?? booking.memo ?? '',
            readPayeeCleanup(db, booking.bankSourceId ?? ''),
          )
        : (recipient?.name ?? ''),
  };
  const rules = listAssignmentRules(db).flatMap((rule) => {
    const matches = matchesAssignment(rule.match, matchRow);
    const referencesPayee =
      (!!booking.payeeId && rule.actions.payeeId === booking.payeeId) ||
      rule.match.conditions.some(
        (condition) =>
          (condition.type === 'payee' || condition.type === 'counterparty') &&
          matchesAssignment({ mode: 'all', conditions: [condition] }, matchRow),
      );
    return matches || referencesPayee
      ? [{ id: rule.id, name: rule.name, enabled: rule.enabled, matches }]
      : [];
  });
  const repetition =
    db
      .select({
        id: expectedPayment.id,
        name: expectedPayment.name,
        dueDate: expectedOccurrence.dueDate,
      })
      .from(expectedOccurrence)
      .innerJoin(expectedPayment, eq(expectedPayment.id, expectedOccurrence.expectedPaymentId))
      .where(
        and(
          eq(expectedOccurrence.bookingId, id),
          isNull(expectedOccurrence.deletedAt),
          isNull(expectedPayment.deletedAt),
        ),
      )
      .get() ?? null;
  return { splits, bankText, usualCategory, history, rules, repetition };
}
