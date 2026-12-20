import { addMonths, monthOf } from '../date';
import { comparePlan } from './compare';
import type { OverviewCategory } from './figures';

export interface RaiseBooking {
  bookingId: string;
  date: string;
  amountCents: number;
  householdCents: number;
  categoryId: string | null;
  transfer: 'investment' | 'debt' | null;
  debtId?: string;
  loanInterest?: boolean;
}
type Category = Pick<OverviewCategory, 'id' | 'name' | 'class'> & { kind: string };
type Source = Pick<RaiseBooking, 'bookingId' | 'date' | 'amountCents'> & { previous: boolean };
function line(id: string, name: string) {
  return { id, name, deltaCents: 0, sources: [] as Source[] };
}
export type RaiseLine = ReturnType<typeof line>;

export function raiseMonths(ref: string, bookings: RaiseBooking[]) {
  const known = new Set(bookings.filter((b) => !b.loanInterest).map((b) => monthOf(b.date)));
  const plan = comparePlan('r12', ref);
  const previous: string[] = [],
    current: string[] = [],
    missing: string[] = [];
  for (const m of plan.months) {
    const prior = addMonths(m, -plan.shift);
    if (!known.has(m)) missing.push(m);
    if (!known.has(prior)) missing.push(prior);
    if (known.has(m) && known.has(prior)) {
      current.push(m);
      previous.push(prior);
    }
  }
  return { current, previous, missing: missing.sort() };
}

/** Compare actual cash movements. R11 uses normalized income and R19 uses assignments.
 * Neither is a cash booking. Keep ratios unrounded until display. */
export function raiseSplit(ref: string, bookings: RaiseBooking[], categories: Category[]) {
  const { current, previous, missing } = raiseMonths(ref, bookings);
  const income = line('income', 'Einkommen');
  const consumption = line('consumption', 'Konsum');
  const principal = line('principal', 'Tilgung');
  const investment = line('investment', 'Anlage');
  const balance = line('balance', 'Kontostand');
  const residual = line('residual', 'nicht zugeordnet');
  const byId = new Map(categories.map((c) => [c.id, c]));
  const changes = new Map<string, RaiseLine>();
  // Explicit charges posted on the loan reduce principal only against the same
  // loan's payments that month. They never move budget cash a second time.
  const paid = new Map<string, number>();
  const loanMonth = (b: RaiseBooking) => JSON.stringify([b.debtId, monthOf(b.date)]);
  for (const b of bookings)
    if (b.transfer === 'debt' && b.amountCents < 0) {
      const key = loanMonth(b);
      paid.set(key, (paid.get(key) ?? 0) - b.amountCents);
    }
  // Net refunds before capping interest at the paid amount, independent of SQL order.
  const refunds = (b: RaiseBooking) => b.loanInterest && b.amountCents > 0;
  for (const b of [...bookings.filter(refunds), ...bookings.filter((b) => !refunds(b))]) {
    const month = monthOf(b.date);
    const prior = previous.includes(month);
    if (!prior && !current.includes(month)) continue;
    const add = (row: RaiseLine, amount: number) => {
      if (!amount) return;
      const amountCents = prior ? -amount : amount;
      row.deltaCents += amountCents;
      row.sources.push({ bookingId: b.bookingId, date: b.date, previous: prior, amountCents });
    };
    if (b.loanInterest) {
      const key = loanMonth(b);
      const payment = paid.get(key) ?? 0;
      const offset = payment > 0 ? Math.min(payment, -b.amountCents) : 0;
      add(principal, -offset);
      add(residual, b.amountCents + offset);
      paid.set(key, payment - offset);
    } else add(balance, b.amountCents);
    if (b.householdCents) {
      add(income, b.householdCents);
      continue;
    }
    const category = b.categoryId === null ? undefined : byId.get(b.categoryId);
    const out = -b.amountCents;
    if (b.transfer === 'investment') add(investment, out);
    else if (b.transfer === 'debt') add(b.amountCents < 0 ? principal : residual, out);
    else if (category?.kind === 'invest') add(investment, out);
    else if (category?.kind === 'debt') add(principal, out);
    else if (category && (b.loanInterest || category.class !== 'future')) {
      add(consumption, out);
      const row = changes.get(category.id) ?? line(category.id, category.name);
      add(row, out);
      changes.set(category.id, row);
    } else add(residual, out);
  }
  const parts = [consumption, principal, investment, balance];
  if (residual.sources.length) parts.push(residual);
  const ranked = [...changes.values()].sort(
    (a, b) => Math.abs(b.deltaCents) - Math.abs(a.deltaCents) || a.name.localeCompare(b.name, 'de'),
  );
  return {
    previous,
    current,
    missing,
    income,
    parts: parts.map((row) => ({
      ...row,
      share: income.deltaCents > 0 ? row.deltaCents / income.deltaCents : null,
    })),
    increases: ranked.filter((r) => r.deltaCents > 0).slice(0, 5),
    decreases: ranked.filter((r) => r.deltaCents < 0).slice(0, 5),
  };
}
