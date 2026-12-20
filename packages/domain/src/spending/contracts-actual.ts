import { addMonths, monthOf } from '../date';
import type { OverviewSplit } from '../overview/figures';
import { roundDivCents } from '../wealth/int';
import type { ContractsOverview, ContractSource, ContractItem } from './contracts';

type Payment = Pick<
  OverviewSplit,
  'bookingId' | 'date' | 'kind' | 'amountCents' | 'categoryId' | 'payeeId' | 'payeeName'
>;

function amounts(
  items: ContractItem[],
  bookings: Payment[],
  complete: boolean,
  months: 3 | 12,
  boundMonthly?: number,
  threeMonthPortion = 0,
) {
  const planned =
    items.length && items.every((i) => i.monthlyCents !== null)
      ? (boundMonthly ?? items.reduce((sum, i) => sum + i.monthlyCents!, 0))
      : null;
  const paid = bookings.reduce((sum, b) => sum + b.amountCents, 0);
  // For a mixed total, scale the three-month portion to a year before rounding once.
  const actual = complete ? roundDivCents(paid + 3 * threeMonthPortion, months) : null;
  return {
    months,
    ids: items.map((i) => i.id),
    bookings,
    paid,
    planned,
    actual,
    difference: planned === null || actual === null ? null : actual - planned,
  };
}

/** Cash dates and signed expense splits from the EUR report ledger. A month without
 * any ledger activity is unknown. A covered month can have no debit (e.g. annual billing). */
export function contractActuals(
  overview: ContractsOverview,
  sources: readonly ContractSource[],
  splits: readonly Payment[],
  eligible: ReadonlySet<string>,
) {
  const year = Array.from({ length: 12 }, (_, i) => addMonths(monthOf(overview.asOf), i - 12));
  const months = year.slice(-3);
  const window = splits.filter((s) => year.includes(monthOf(s.date)));
  const covered = new Set(window.map((s) => monthOf(s.date)));
  const recent = (s: Payment) => months.includes(monthOf(s.date));
  const payees = new Map(sources.map((s) => [s.id, s.payeeId]));
  const groups = new Map<string | ContractItem, ContractItem[]>();
  const uncertainCats = new Set<string | null>();
  const byPayee = new Map<string, Payment[]>();
  const unclear: Payment[] = [];
  for (const item of overview.items) {
    const key = payees.get(item.id) ?? item;
    if (typeof key !== 'string') uncertainCats.add(item.categoryId);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  const categories = new Set(overview.items.map((i) => i.categoryId));
  for (const s of window) {
    if (s.kind !== 'spend' || !s.amountCents) continue;
    const contracted = s.payeeId && groups.has(s.payeeId);
    if (!contracted && (!recent(s) || s.amountCents < 0)) continue;
    if ((!s.categoryId && !contracted) || !s.payeeId) {
      if (!s.categoryId || categories.has(s.categoryId) || eligible.has(s.categoryId))
        unclear.push(s);
      continue;
    }
    const list = byPayee.get(s.payeeId) ?? [];
    list.push(s);
    byPayee.set(s.payeeId, list);
  }
  const rows = Array.from(groups, ([id, items]) => {
    const cats = new Set(items.map((i) => i.categoryId));
    const linked = typeof id === 'string' && !cats.has(null);
    // Shared payees need one window for the union of their categories.
    const months = items.some((i) => i.rhythm !== 'monthly' && i.rhythm !== 'weekly') ? 12 : 3;
    const list = typeof id === 'string' ? (byPayee.get(id) ?? []) : [];
    const bookings: Payment[] = [];
    const unmatched: Payment[] = [];
    for (const s of list) {
      if (months === 3 && !recent(s)) continue;
      if (linked && cats.has(s.categoryId)) bookings.push(s);
      else unmatched.push(s);
    }
    return {
      unclear: amounts([], unmatched, false, months),
      name: items.map((i) => i.name).join(' + '),
      linked,
      ...amounts(
        items,
        bookings,
        linked && year.slice(-months).every((m) => covered.has(m)),
        months,
      ),
    };
  }).sort(
    (a, b) =>
      (b.difference === null ? -1 : Math.abs(b.difference)) -
      (a.difference === null ? -1 : Math.abs(a.difference)),
  );
  const candidates = [];
  for (const [id, list] of byPayee) {
    if (groups.has(id)) continue;
    const category = list[0]!.categoryId;
    if (uncertainCats.size) unclear.push(...list.filter((s) => uncertainCats.has(s.categoryId)));
    if (
      !category ||
      !eligible.has(category) ||
      uncertainCats.has(category) ||
      list.some((s) => s.categoryId !== category)
    )
      continue;
    if (
      new Set(list.map((s) => s.bookingId)).size !== 3 ||
      new Set(list.map((s) => monthOf(s.date))).size !== 3
    )
      continue;
    candidates.push({ id, name: list[0]!.payeeName, ...amounts([], list, true, 3) });
  }
  const totalMonths = rows.some((r) => r.months === 12) ? 12 : 3;
  const threeMonthPaid = rows.reduce((sum, r) => sum + (r.months === 3 ? r.paid : 0), 0);
  const missing = year.slice(-totalMonths).filter((m) => !covered.has(m));
  const total = amounts(
    overview.items,
    rows.flatMap((r) => r.bookings),
    rows.length > 0 && rows.every((r) => r.actual !== null),
    totalMonths,
    overview.boundMonthlyCents,
    totalMonths === 12 ? threeMonthPaid : 0,
  );
  return {
    months,
    year,
    threeMonthPaid,
    missing,
    rows,
    total,
    candidates,
    unclear: amounts([], unclear, false, 3),
  };
}
