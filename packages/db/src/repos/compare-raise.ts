import {
  addMonths,
  savingsBookingDetails,
  householdIncomeCents,
  overviewRefMonth,
  raiseSplit,
  type RaiseBooking,
} from '@budget/domain';
import { isNotNull, isNull } from 'drizzle-orm';
import { INCOME_TYPES, account, payee } from '../schema';
import { cashlessContactBookingIds } from './contact-invariants';
import { savingsLoans } from './report-tables';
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
  const accounts = db.select().from(account).where(isNull(account.deletedAt)).all();
  const categories = data.categories.map((c) => ({ ...c, kind: kinds.get(c.id) ?? '' }));
  const { installments } = savingsBookingDetails(
    data.splits.filter((s) => s.date <= today),
    categories,
    ledger.splits.filter((s) => s.date <= today),
    savingsLoans(db, today, accounts),
  );
  const investments = new Set(
    accounts
      .filter((a) => a.role === 'investment' && a.openingDate.slice(0, 7) <= ref)
      .flatMap((a) => (a.referenceAccountId === null ? [a.id] : [a.id, a.referenceAccountId])),
  );
  const debts = new Set(
    accounts
      .filter((a) => a.role === 'debt' || a.type === 'loan' || a.type === 'other_liability')
      .map((a) => a.id),
  );
  const cash = new Map(accounts.filter((a) => a.onBudget).map((a) => [a.id, a.openingDate]));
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
      installment: s.splitId ? installments.get(s.splitId) : undefined,
      transfer:
        target && investments.has(target)
          ? 'investment'
          : target && debts.has(target)
            ? 'debt'
            : null,
    });
  }
  return raiseSplit(ref, bookings, categories);
}
