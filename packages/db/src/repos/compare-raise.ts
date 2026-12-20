import {
  addMonths,
  lastDayOfMonth,
  toEurCents,
  householdIncomeCents,
  overviewRefMonth,
  raiseSplit,
  raiseMonths,
  monthOf,
  type RaiseBooking,
} from '@budget/domain';
import { and, eq, gte, lte, isNotNull, isNull } from 'drizzle-orm';
import { INCOME_TYPES, account, payee, booking, bookingSplit, trade } from '../schema';
import { cashlessContactBookingIds } from './contact-invariants';
import { BANK_FEE_GROUP } from './bank-costs-report';
import { MissingFxRateError } from './errors';
import { fxRateOnOrBefore } from './prices';
import { budgetLedger } from './queries';
import { overviewData } from './report-ledger';
import type { Executor } from './types';

/** Join the overview classification to the budget-side cash leg by split, never by booking.
 * Include depot settlement accounts as in yearDepotTransfers. A settlement account inside
 * the budget remains household cash until money actually crosses the budget boundary. */
export function compareRaise(db: Executor, today: string) {
  const ref = overviewRefMonth(today);
  const from = addMonths(ref, -23) + '-01';
  const data = overviewData(db);
  const classified = new Map(data.splits.map((s) => [s.splitId, s]));
  const ledger = budgetLedger(db);
  const kinds = new Map(ledger.categories.map((c) => [c.id, c.kind]));
  const accounts = db
    .select({
      id: account.id,
      role: account.role,
      type: account.type,
      reference: account.referenceAccountId,
      onBudget: account.onBudget,
      opening: account.openingDate,
    })
    .from(account)
    .where(isNull(account.deletedAt))
    .all();
  const investments = new Set(
    accounts
      .filter((a) => a.role === 'investment' && a.opening.slice(0, 7) <= ref)
      .flatMap((a) => [a.id, a.reference]),
  );
  const debts = new Set(
    accounts
      .filter((a) => a.role === 'debt' || a.type === 'loan' || a.type === 'other_liability')
      .map((a) => a.id),
  );
  const cash = new Map(accounts.filter((a) => a.onBudget).map((a) => [a.id, a.opening]));
  const system = new Set(
    db
      .select({ id: payee.id })
      .from(payee)
      .where(isNotNull(payee.systemKind))
      .all()
      .map((p) => p.id),
  );
  const cashless = cashlessContactBookingIds(db);
  const bookings: RaiseBooking[] = [];
  for (const s of ledger.splits) {
    const opening = cash.get(s.accountId);
    if (
      !opening ||
      s.date < opening ||
      s.date < from ||
      s.date.slice(0, 7) > ref ||
      !s.bookingId ||
      cashless.has(s.bookingId) ||
      (s.payeeId && system.has(s.payeeId))
    )
      continue;
    const target = s.transferAccountId;
    if (target && cash.has(target)) continue;
    const fact = classified.get(s.splitId);
    bookings.push({
      bookingId: s.bookingId,
      date: s.date,
      amountCents: s.amountCents,
      householdCents:
        fact?.kind === 'income' && fact.incomeTypeId !== INCOME_TYPES.contribution.id
          ? householdIncomeCents(fact.amountCents, fact.incomeTypeId, fact.incomeGroup)
          : 0,
      categoryId: fact?.categoryId ?? null,
      ...(target && debts.has(target) ? { debtId: target } : {}),
      transfer:
        target && investments.has(target)
          ? 'investment'
          : target && debts.has(target)
            ? 'debt'
            : null,
    });
  }
  // Bank-cost report predicate, limited to explicit charges on tracking loans.
  const feeIds = new Set(
    data.categories
      .filter(
        (c) =>
          c.groupName === BANK_FEE_GROUP && !['debt', 'invest'].includes(kinds.get(c.id) ?? ''),
      )
      .map((c) => c.id),
  );
  const charges = db
    .select({
      bookingId: booking.id,
      date: booking.date,
      amountCents: bookingSplit.amountCents,
      categoryId: bookingSplit.categoryId,
      debtId: account.id,
      currency: booking.currency,
    })
    .from(bookingSplit)
    .innerJoin(booking, eq(booking.id, bookingSplit.bookingId))
    .innerJoin(account, eq(account.id, booking.accountId))
    .leftJoin(payee, eq(payee.id, booking.payeeId))
    .leftJoin(trade, and(eq(trade.bookingId, booking.id), isNull(trade.deletedAt)))
    .where(
      and(
        eq(account.type, 'loan'),
        eq(account.onBudget, false),
        isNull(account.deletedAt),
        isNull(booking.deletedAt),
        gte(booking.date, account.openingDate),
        gte(booking.date, from),
        lte(booking.date, lastDayOfMonth(ref)),
        isNull(booking.transferId),
        isNull(bookingSplit.transferId),
        isNull(bookingSplit.contactId),
        isNull(payee.systemKind),
        isNull(trade.id),
      ),
    )
    .all();
  const { current, previous } = raiseMonths(ref, bookings);
  const included = new Set([...current, ...previous]);
  for (const charge of charges) {
    if (!included.has(monthOf(charge.date))) continue;
    if (!charge.categoryId || !feeIds.has(charge.categoryId)) continue;
    let amountCents = charge.amountCents;
    if (charge.currency !== 'EUR') {
      const rate = fxRateOnOrBefore(db, charge.currency, charge.date);
      if (!rate) throw new MissingFxRateError(charge.currency, charge.date);
      amountCents = toEurCents(amountCents, rate.rateMicro);
    }
    bookings.push({
      ...charge,
      amountCents,
      householdCents: 0,
      loanInterest: true,
      transfer: null,
    });
  }
  return raiseSplit(
    ref,
    bookings,
    data.categories.map((c) => ({ ...c, kind: kinds.get(c.id) ?? '' })),
  );
}
