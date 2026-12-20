import { addMonths, monthOf, monthsBetween } from '../date';
import { householdIncomeCents, type OverviewSplit } from '../overview/figures';
import { mulDivRound, roundDivCents } from '../wealth/int';
import type { SpendCategory } from './analysis';

function checked(n: number) {
  if (!Number.isSafeInteger(n)) throw new RangeError('Change exceeds safe integer cents');
  return n;
}

function change(splits: OverviewSplit[], start: string, recent: boolean) {
  let before = 0;
  let after = 0;
  for (const s of splits) {
    if (monthOf(s.date) < start) before = checked(before + s.amountCents);
    else after = checked(after + s.amountCents);
  }
  const annualChange = checked(checked(after * (recent ? 4 : 1)) - before);
  return {
    before,
    after,
    annualChange,
    changeCents: recent ? roundDivCents(annualChange, 12) : annualChange,
    changeBp: before > 0 ? checked(mulDivRound(annualChange, 10000, before)) : null,
    isNew: before === 0 && after > 0,
  };
}

// Round the cumulative difference once at each boundary. Adjacent differences telescope,
// so the payees and the signed split contributions reconcile even for fractional twelfths.
function details(splits: OverviewSplit[], start: string, recent: boolean) {
  const groups = new Map<string | null, OverviewSplit[]>();
  for (const s of splits) {
    const group = groups.get(s.payeeId) ?? [];
    group.push(s);
    groups.set(s.payeeId, group);
  }
  let numerator = 0;
  let total = 0;
  return Array.from(groups.values(), (items) => ({ items, ...change(items, start, recent) }))
    .sort((a, b) => b.annualChange - a.annualChange)
    .map(({ items, before, after }) => {
      const previous = total;
      const bookings = items.map(({ bookingId, date, amountCents }) => {
        const prior = monthOf(date) < start;
        numerator = checked(numerator + checked(amountCents * (prior ? -1 : recent ? 4 : 1)));
        const rounded = recent ? roundDivCents(numerator, 12) : numerator;
        const contribution = checked(rounded - total);
        total = rounded;
        return { bookingId, date, amountCents, contribution, prior };
      });
      return {
        name: items[0]!.payeeName,
        before,
        after,
        changeCents: checked(total - previous),
        bookings,
      };
    });
}

/** Category merges repoint historical splits. Use the resulting IDs, never the labels. */
export function creepingCosts(
  currentMonth: string,
  categories: readonly SpendCategory[],
  splits: readonly OverviewSplit[],
  linkedPeriodic: (bookingId: string, categoryId: string | null) => boolean,
) {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const end = addMonths(currentMonth, -1);
  const earliest = addMonths(currentMonth, -24);
  const closed = splits
    .filter((s) => monthOf(s.date) >= earliest && monthOf(s.date) <= end)
    .sort((a, b) => a.date.localeCompare(b.date) || a.bookingId.localeCompare(b.bookingId));
  const covered = new Set(closed.map((s) => monthOf(s.date)));
  function compare(recent: boolean) {
    const start = addMonths(currentMonth, recent ? -3 : -12);
    const from = addMonths(start, -12);
    const missing = monthsBetween(from, end).filter((m) => !covered.has(m));
    const base = { from, start, end, missing };
    if (missing.length) return { ...base, income: null, rows: [], notes: [] };
    const earnings: OverviewSplit[] = [];
    const unclear = {
      uncategorized: [] as OverviewSplit[],
      unclassified: [] as OverviewSplit[],
      refund: [] as OverviewSplit[],
    };
    const spending = new Map<string, OverviewSplit[]>();
    for (const s of closed) {
      if (monthOf(s.date) < from) continue;
      if (s.kind === 'income') {
        if (householdIncomeCents(s.amountCents, s.incomeTypeId, s.incomeGroup)) earnings.push(s);
        else if (s.incomeGroup === 'unclassified' || s.incomeGroup === 'refund')
          unclear[s.incomeGroup].push(s);
        continue;
      }
      const category = s.categoryId === null ? undefined : byId.get(s.categoryId);
      if (category?.class === 'future') continue;
      if (recent && (category?.kind === 'periodic' || linkedPeriodic(s.bookingId, s.categoryId)))
        continue;
      if (!category) {
        unclear.uncategorized.push(s);
        continue;
      }
      const id = category.id;
      const items = spending.get(id) ?? [];
      items.push(s);
      spending.set(id, items);
    }
    const figure = (items: OverviewSplit[]) => ({
      ...change(items, start, recent),
      payees: details(items, start, recent),
    });
    const income = figure(earnings);
    const notes = (['uncategorized', 'unclassified', 'refund'] as const).flatMap((kind) =>
      unclear[kind].length ? [{ kind, ...figure(unclear[kind]) }] : [],
    );
    const rows = Array.from(spending)
      .flatMap(([id, items]) => {
        const cost = change(items, start, recent);
        if (cost.annualChange < 12000) return [];
        const faster =
          cost.before > 0 &&
          income.before > 0 &&
          BigInt(cost.annualChange) * BigInt(income.before) >
            BigInt(income.annualChange) * BigInt(cost.before);
        return [
          {
            id,
            name: byId.get(id)!.name,
            ...cost,
            faster,
            payees: details(items, start, recent),
          },
        ];
      })
      .sort((a, b) => b.annualChange - a.annualChange);
    return { ...base, income, rows, notes };
  }
  return { currentMonth, year: compare(false), recent: compare(true) };
}

export type CreepingCosts = ReturnType<typeof creepingCosts>;
