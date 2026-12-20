import { simulateLoan, type LoanRatePoint } from '../debt/loan-plan';
import { ratioBp } from '../kpi/ratios';
import type { LedgerSplit } from '../ledger/budget';
import { householdIncomeCents, type OverviewSplit } from '../overview/figures';
import type { TableCategory, savingsRateOf } from './tables';

interface SavingsLoan {
  id: string;
  openingDate: string;
  openingBalanceCents: number;
  currency: string;
  interestRateBp: number | null;
  monthlyFeeCents: number | null;
  installmentCents: number | null;
  rateChanges: LoanRatePoint[];
}

export interface SavingsBooking {
  bookingId: string;
  date: string;
  kind: 'income' | 'consumption' | 'borrowing';
  amountCents: number;
  /** Null only for an unresolved instalment. */
  principalCents: number | null;
  costCents: number | null;
}

// Reconstruct the opening balance from posted movements, never from a projected closing balance.
function installment(loan: SavingsLoan, month: string, movements: LedgerSplit[], amount: number) {
  const { interestRateBp, monthlyFeeCents, installmentCents } = loan;
  if (
    loan.currency !== 'EUR' ||
    interestRateBp === null ||
    monthlyFeeCents === null ||
    !installmentCents ||
    loan.openingDate.slice(0, 7) > month
  )
    return null;
  let balance = loan.openingBalanceCents;
  for (const movement of movements)
    if (movement.date.slice(0, 7) < month) balance += movement.amountCents;
  if (balance >= 0) return null;
  try {
    const row = simulateLoan({
      balanceCents: -balance,
      startMonth: month,
      rateBp: interestRateBp,
      monthlyFeeCents,
      installmentCents,
      rateChanges: loan.rateChanges,
    }).rows[0];
    return row?.paymentCents === amount ? row : null;
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

export function savingsBookings(
  ...args: Parameters<typeof savingsBookingDetails>
): SavingsBooking[] {
  return savingsBookingDetails(...args).rows;
}

/** Only classified household splits can contribute. A matching amount alone never identifies a loan. */
export function savingsBookingDetails(
  sources: readonly OverviewSplit[],
  categories: readonly TableCategory[],
  ledger: readonly LedgerSplit[],
  loans: readonly SavingsLoan[],
) {
  const installments = new Map<string, SavingsBooking>();
  const cats = new Map(categories.map((c) => [c.id, c]));
  const byId = new Map(loans.map((l) => [l.id, l]));
  const movements = new Map<string, LedgerSplit[]>();
  const transfers = new Map<string, LedgerSplit[]>();
  const rows: SavingsBooking[] = [];
  for (const s of ledger) {
    const loan = byId.get(s.accountId);
    if (loan && s.date >= loan.openingDate) {
      const list = movements.get(loan.id) ?? [];
      list.push(s);
      movements.set(loan.id, list);
      // Direct loan-to-loan transfers never entered household consumption.
      if (
        s.bookingId &&
        s.transferAccountId &&
        !byId.has(s.transferAccountId) &&
        s.amountCents < 0 &&
        loan.currency === 'EUR'
      )
        rows.push({
          bookingId: s.bookingId,
          date: s.date,
          kind: 'borrowing',
          amountCents: -s.amountCents,
          principalCents: 0,
          costCents: 0,
        });
    }
    if (s.bookingId && s.transferAccountId && byId.has(s.transferAccountId)) {
      const list = transfers.get(s.bookingId) ?? [];
      list.push(s);
      transfers.set(s.bookingId, list);
    }
  }
  const payments = new Map<string, { loan: SavingsLoan; month: string; rows: SavingsBooking[] }>();
  // A replacement may start with a negative opening balance instead of a draw transfer.
  const openings = new Map<string, number>();
  for (const loan of loans) {
    if (loan.currency !== 'EUR' || loan.openingBalanceCents >= 0) continue;
    const month = loan.openingDate.slice(0, 7);
    openings.set(month, (openings.get(month) ?? 0) - loan.openingBalanceCents);
  }
  for (const s of sources) {
    const { bookingId, date, amountCents } = s;
    const base = { bookingId, date, amountCents, principalCents: 0, costCents: 0 };
    if (s.kind === 'income') {
      if (householdIncomeCents(amountCents, s.incomeTypeId, s.incomeGroup))
        rows.push({ ...base, kind: 'income' });
      continue;
    }
    const cat = cats.get(s.categoryId ?? '');
    if (!cat || cat.class === 'future') continue;
    const row: SavingsBooking = { ...base, kind: 'consumption' };
    rows.push(row);
    const candidates =
      transfers
        .get(bookingId)
        ?.filter((t) => t.categoryId === s.categoryId && t.amountCents === -amountCents) ?? [];
    if (cat.kind !== 'debt' && !candidates.length) continue;
    // The cash leg of a loan disbursement can itself carry a category.
    if (amountCents < 0 && candidates.length === 1) continue;
    if (s.splitId) installments.set(s.splitId, row);
    row.principalCents = null;
    row.costCents = null;
    const id = candidates.length === 1 ? candidates[0]?.transferAccountId : null;
    if (!id || amountCents <= 0) continue;
    const month = date.slice(0, 7);
    const key = JSON.stringify([id, month]);
    const group = payments.get(key) ?? { loan: byId.get(id)!, month, rows: [] };
    group.rows.push(row);
    payments.set(key, group);
  }
  for (const { loan, month, rows: matches } of payments.values()) {
    // Two possible payments for the same month cannot both claim its scheduled principal.
    if (matches.length !== 1) continue;
    const row = matches[0]!;
    const planned = installment(loan, month, movements.get(loan.id) ?? [], row.amountCents);
    if (!planned) continue;
    row.principalCents = planned.principalCents;
    row.costCents = planned.interestCents + planned.feeCents;
    if (planned.closingCents === 0 && loan.openingDate.slice(0, 7) < month) {
      const opened = openings.get(month) ?? 0;
      const offset = Math.min(opened, planned.principalCents);
      row.principalCents -= offset;
      openings.set(month, opened - offset);
    }
  }
  return { rows, installments };
}

export function savingsWithPrincipal(
  base: ReturnType<typeof savingsRateOf>,
  rows: readonly SavingsBooking[],
) {
  const income = rows.filter((r) => r.kind === 'income');
  const consumption = rows.filter((r) => r.kind === 'consumption');
  const costs = consumption
    .filter((r) => r.costCents)
    .map((r) => ({ ...r, amountCents: r.costCents! }));
  const unresolved = consumption.filter((r) => r.principalCents === null);
  const principal = consumption
    .filter((r) => r.principalCents)
    .map((r) => ({ ...r, amountCents: r.principalCents! }));
  const sum = (items: readonly SavingsBooking[]) => items.reduce((n, r) => n + r.amountCents, 0);
  // Offset new borrowing once, capped at the proven principal. Keep the signed evidence.
  let remaining = sum(principal);
  for (const r of rows) {
    if (r.kind !== 'borrowing' || !remaining) continue;
    const offset = Math.min(remaining, r.amountCents);
    principal.push({ ...r, amountCents: -offset });
    remaining -= offset;
  }
  const known =
    !unresolved.length &&
    sum(income) === base.incomeCents &&
    sum(consumption) === base.consumptionCents;
  const savedCents = known ? base.incomeCents - base.consumptionCents + remaining : null;
  return {
    income,
    consumption,
    costs,
    principal,
    unresolved,
    unresolvedCents: sum(unresolved),
    principalCents: known ? remaining : null,
    costCents: known ? sum(costs) : null,
    savedCents,
    rateBp: savedCents === null ? null : ratioBp(savedCents, base.incomeCents),
  };
}
