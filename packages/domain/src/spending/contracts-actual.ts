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
  boundMonthly?: number,
) {
  const planned =
    items.length && items.every((i) => i.monthlyCents !== null)
      ? (boundMonthly ?? items.reduce((sum, i) => sum + i.monthlyCents!, 0))
      : null;
  const paid = bookings.reduce((sum, b) => sum + b.amountCents, 0);
  const actual = complete ? roundDivCents(paid, 3) : null;
  return {
    ids: items.map((i) => i.id),
    bookings,
    paid,
    planned,
    actual,
    difference: planned === null || actual === null ? null : actual - planned,
  };
}

/** Cash dates and positive expense splits from the EUR report ledger. A month without
 * any ledger activity is unknown. A covered month can have no debit (e.g. annual billing). */
export function contractActuals(
  overview: ContractsOverview,
  sources: readonly ContractSource[],
  splits: readonly Payment[],
  eligible: ReadonlySet<string>,
) {
  const months = [-3, -2, -1].map((n) => addMonths(monthOf(overview.asOf), n));
  const window = splits.filter((s) => months.includes(monthOf(s.date)));
  const covered = new Set(window.map((s) => monthOf(s.date)));
  const missing = months.filter((m) => !covered.has(m));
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
    if (s.kind !== 'spend' || s.amountCents <= 0) continue;
    if (!s.categoryId || !s.payeeId) {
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
    const bookings = linked ? (byPayee.get(id) ?? []).filter((s) => cats.has(s.categoryId)) : [];
    return {
      name: items.map((i) => i.name).join(' + '),
      linked,
      ...amounts(items, bookings, linked && !missing.length),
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
    candidates.push({ id, name: list[0]!.payeeName, ...amounts([], list, true) });
  }
  const total = amounts(
    overview.items,
    rows.flatMap((r) => r.bookings),
    rows.length > 0 && rows.every((r) => r.actual !== null),
    overview.boundMonthlyCents,
  );
  return {
    months,
    missing,
    rows,
    total,
    candidates,
    unclear: amounts([], unclear, !missing.length),
  };
}
