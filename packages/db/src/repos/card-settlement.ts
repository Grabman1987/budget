import { addDays, daysBetween } from '@budget/domain';
import { and, eq, gte, inArray, isNotNull, isNull, lte } from 'drizzle-orm';
import { booking, expectedOccurrence, type expectedPayment } from '../schema';
import { balanceSeries } from './ledger-queries';
import { statementSettlementRead } from './statement-settlement-read';
import type { Executor } from './types';

/** A statement settles the date of the plan that is at most this many days away. */
const STATEMENT_REACH_DAYS = 15;

type Payment = typeof expectedPayment.$inferSelect;
export interface CardSettlement {
  /** The planned date that gets the amount, by the rule (not by a chosen day). */
  ruleDate: string;
  /** Positive cents, never below zero. */
  cents: number;
  /** The debit day of the statement; the card balance keeps the planned day. */
  dueDate: string;
  /** Debit booking of a settlement that is already booked. */
  bookingId?: string;
}

/** Latest confirmed statement of the card that this payment settles. */
export function latestCardStatement(db: Executor, payment: Payment) {
  return statementSettlementRead(db)
    .settlements.filter(
      (s) =>
        s.cardAccountId === payment.targetAccountId &&
        s.fundingAccountId === payment.accountId &&
        ['open', 'represented', 'zero'].includes(s.state),
    )
    .sort((a, b) => b.debitDate.localeCompare(a.debitDate) || b.id.localeCompare(a.id))[0];
}

/**
 * Amount of the next date of a planned transfer to a credit card (#1499).
 *
 * `card_balance`: what the card owes on that day by its bookings: opening balance plus every
 * booking dated up to then, also those entered ahead. Planned card spending does not count: it is
 * no debt yet. A transfer already booked for this very date does not lower it, so the date still
 * matches it. Only the next open date takes the balance; later ones keep the fixed amount as the
 * estimate, so no debt is planned twice.
 *
 * `statement`: amount and debit day of the latest confirmed statement of the card; without one the
 * fixed amount stays (`null`).
 */
export function cardSettlement(
  db: Executor,
  payment: Payment,
  ruleDates: readonly string[],
  today: string,
): CardSettlement | null {
  if (payment.amountSource === 'fixed' || !payment.targetAccountId || !payment.accountId)
    return null;
  const stored = db
    .select()
    .from(expectedOccurrence)
    .where(eq(expectedOccurrence.expectedPaymentId, payment.id))
    .all();
  const rows = new Map(
    stored
      .filter((row) => row.deletedAt === null)
      .map((row) => [row.plannedDueDate ?? row.dueDate, row]),
  );
  const open = ruleDates.filter((day) => {
    const row = rows.get(day);
    return !row || (row.status === 'expected' && row.bookingId === null);
  });
  if (payment.amountSource === 'statement') {
    const statement = latestCardStatement(db, payment);
    if (!statement) return null;
    const { debitDate } = statement;
    const ruleDate = open
      .filter((day) => Math.abs(daysBetween(day, debitDate)) <= STATEMENT_REACH_DAYS)
      .sort((a, b) => Math.abs(daysBetween(a, debitDate)) - Math.abs(daysBetween(b, debitDate)))[0];
    if (!ruleDate) return null;
    const taken = stored.some(
      (row) => (row.plannedDueDate ?? row.dueDate) !== ruleDate && row.dueDate === debitDate,
    );
    const { fromBookingId } = statement;
    const linked =
      fromBookingId !== null &&
      db
        .select({ id: expectedOccurrence.id })
        .from(expectedOccurrence)
        .where(
          and(
            eq(expectedOccurrence.bookingId, fromBookingId),
            isNull(expectedOccurrence.deletedAt),
          ),
        )
        .get();
    // Another date already carries this statement's debit.
    if (linked) return null;
    return {
      ruleDate,
      cents: statement.payableCents,
      dueDate: taken ? ruleDate : debitDate,
      ...(fromBookingId ? { bookingId: fromBookingId } : {}),
    };
  }
  const window = payment.dateWindowDays;
  const ruleDate = open.find((day) => (rows.get(day)?.dueDate ?? day) >= addDays(today, -window));
  if (!ruleDate) return null;
  const dueDate = rows.get(ruleDate)?.dueDate ?? ruleDate;
  const balance = balanceSeries(db, payment.targetAccountId, { from: dueDate, to: dueDate })[0];
  const debits = db
    .select({ id: booking.transferId })
    .from(booking)
    .where(
      and(
        eq(booking.accountId, payment.accountId),
        isNull(booking.deletedAt),
        isNotNull(booking.transferId),
        gte(booking.date, addDays(dueDate, -window)),
        lte(booking.date, addDays(dueDate, window)),
      ),
    )
    .all()
    .map((row) => row.id!);
  const settled =
    debits.length === 0
      ? 0
      : db
          .select({ cents: booking.amountCents })
          .from(booking)
          .where(
            and(
              eq(booking.accountId, payment.targetAccountId),
              isNull(booking.deletedAt),
              inArray(booking.transferId, debits),
              lte(booking.date, dueDate),
            ),
          )
          .all()
          .reduce((sum, row) => sum + Math.max(0, row.cents), 0);
  return { ruleDate, dueDate, cents: Math.max(0, settled - (balance?.balanceCents ?? 0)) };
}
