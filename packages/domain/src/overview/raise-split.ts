import { addMonths, monthOf } from '../date';
import type { SavingsBooking } from '../report-tables/savings-principal';
import { comparePlan } from './compare';
import type { OverviewCategory } from './figures';

export interface RaiseBooking {
  bookingId: string;
  date: string;
  amountCents: number;
  householdCents: number;
  categoryId: string | null;
  transfer: 'investment' | 'debt' | null;
  installment?: Pick<SavingsBooking, 'principalCents' | 'costCents'> | undefined;
}
type Category = Pick<OverviewCategory, 'id' | 'name' | 'class'> & { kind: string };
type Source = Pick<RaiseBooking, 'bookingId' | 'date' | 'amountCents'> & { previous: boolean };
function line(id: string, name: string) {
  return { id, name, deltaCents: 0, sources: [] as Source[] };
}
export type RaiseLine = ReturnType<typeof line>;

export function raiseMonths(ref: string, bookings: RaiseBooking[]) {
  const known = new Set(bookings.map((b) => monthOf(b.date)));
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
  for (const b of bookings) {
    const month = monthOf(b.date);
    const prior = previous.includes(month);
    if (!prior && !current.includes(month)) continue;
    const add = (row: RaiseLine, amount: number) => {
      if (!amount) return;
      const amountCents = prior ? -amount : amount;
      row.deltaCents += amountCents;
      row.sources.push({ bookingId: b.bookingId, date: b.date, previous: prior, amountCents });
    };
    add(balance, b.amountCents);
    if (b.householdCents) {
      add(income, b.householdCents);
      continue;
    }
    const category = b.categoryId === null ? undefined : byId.get(b.categoryId);
    const out = -b.amountCents;
    if (b.transfer === 'investment' || (!b.transfer && category?.kind === 'invest')) {
      add(investment, out);
      continue;
    }
    let spent = out;
    if (b.transfer === 'debt' || category?.kind === 'debt') {
      const { principalCents, costCents } = b.installment ?? {};
      if (out <= 0 || principalCents == null || costCents == null) {
        if (out > 0) residual.name = 'nicht zugeordnet (Kreditrate nicht aufteilbar)';
        add(residual, out);
        continue;
      }
      add(principal, principalCents);
      // Refinancing can offset some of the scheduled principal.
      add(residual, out - principalCents - costCents);
      spent = costCents;
    } else if (!category || category.class === 'future') {
      add(residual, out);
      continue;
    }
    add(consumption, spent);
    if (category && spent) {
      const row = changes.get(category.id) ?? line(category.id, category.name);
      add(row, spent);
      changes.set(category.id, row);
    }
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
