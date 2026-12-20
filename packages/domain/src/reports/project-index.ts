import { sumValuationCents } from '../invest/invest';
import { divRound, toNumber } from '../salary/math';

type Source = { bookingId: string; date: string };
type Entry = Source & { amountCents: number };
export interface ProjectAccount {
  flows: Entry[];
  internal: Entry[];
  unassigned: Entry[];
  fees: Entry[];
  bookings: Source[];
  valueCents: number | null;
  /** Manual balances have no securities. Only booked earnings are realized. */
  openCents: number | 'manual' | null;
  bookedEarnings: Entry[];
  basisKnown: boolean;
}
type Fact = Source & { kind: 'income' | 'cost'; amountCents: number };
type Part = {
  sources: Source[];
  cents: number;
  term?: 'value' | 'capital' | 'income' | 'cost' | 'index';
};
const part = (rows: Source[], cents: number): Part => ({
  sources: rows.map(({ bookingId, date }) => ({ bookingId, date })),
  cents,
});
const metric = (parts: Part[]) => ({ parts, cents: sumValuationCents(parts.map((p) => p.cents)) });
const reverse = (p: Part) => ({ ...p, cents: -p.cents });

// Value the signed fractional units at the closing quote. Allocate rounded prefix
// differences so booking contributions reconcile even for sub-cent returns.
function indexGain(flows: Part[], quotes: ReadonlyMap<string, number>, end: number) {
  let numerator = 0n,
    denominator = 1n,
    previous = 0;
  const parts: Part[] = [];
  for (const flow of flows) {
    const price = quotes.get(flow.sources[0]!.date);
    if (!price || price < 0) return null;
    const divisor = BigInt(price);
    // Keep repeated prices from multiplying the denominator indefinitely.
    let common = divisor,
      remainder = denominator % divisor;
    while (remainder) {
      [common, remainder] = [remainder, common % remainder];
    }
    numerator =
      numerator * (divisor / common) +
      BigInt(flow.cents) * (BigInt(end) - divisor) * (denominator / common);
    denominator *= divisor / common;
    const rounded = toNumber(divRound(numerator, denominator));
    parts.push({ ...flow, cents: rounded - previous });
    previous = rounded;
  }
  return metric(parts);
}

const entry = (f: Entry) => part([f], f.amountCents);
type Gap = 'basis' | 'value' | 'quotes' | 'benchmark' | 'assignment';

/** Lifetime account return. The account value already reflects settlement fees.
 * Only operating facts outside these accounts adjust the investment result. */
export function projectIndex(
  accounts: ProjectAccount[],
  facts: Fact[],
  quotes: ReadonlyMap<string, number>,
  end: number | null,
  benchmarkSelected = true,
) {
  const gaps = new Set<Gap>();
  const flows = accounts
    .flatMap((a) => a.flows)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(entry);
  const paid = metric(flows.filter((f) => f.cents > 0));
  if (!paid.cents) gaps.add('basis');
  const withdrawn = metric(flows.filter((f) => f.cents < 0).map(reverse));
  const unassigned = accounts.flatMap((a) => a.unassigned).map(entry);
  if (unassigned.length) gaps.add('assignment');
  const costs = facts.filter((f) => f.kind === 'cost').map((f) => reverse(entry(f)));
  const income = facts.filter((f) => f.kind === 'income').map(entry);
  const fees = accounts.flatMap((a) => a.fees).map(entry);
  const current: Part[] = [],
    open: Part[] = [],
    realized: Part[] = [];
  for (const account of accounts) {
    const { bookings, valueCents, openCents } = account;
    if (
      !account.basisKnown ||
      openCents === null ||
      ![...account.flows, ...account.internal].some((f) => f.amountCents > 0)
    )
      gaps.add('basis');
    if (valueCents === null) {
      gaps.add('value');
      continue;
    }
    current.push(part(bookings, valueCents));
    if (openCents === null) continue;
    const gain = sumValuationCents([
      valueCents,
      ...[...account.flows, ...account.internal].map((f) => -f.amountCents),
    ]);
    const unrealized =
      openCents === 'manual' ? gain - metric(account.bookedEarnings.map(entry)).cents : openCents;
    open.push(part(bookings, unrealized));
    realized.push(part(bookings, gain - unrealized));
  }
  const result = gaps.size
    ? null
    : metric([
        ...current.map((p) => ({ ...p, term: 'value' as const })),
        ...flows.map((p) => ({ ...reverse(p), term: 'capital' as const })),
        ...income.map((p) => ({ ...p, term: 'income' as const })),
        ...costs.map((p) => ({ ...reverse(p), term: 'cost' as const })),
      ]);
  const missingQuote =
    !end || end < 0 || flows.some((flow) => (quotes.get(flow.sources[0]!.date) ?? 0) <= 0);
  const index =
    result && benchmarkSelected && end && !missingQuote ? indexGain(flows, quotes, end) : null;
  if (!benchmarkSelected) gaps.add('benchmark');
  else if (missingQuote) gaps.add('quotes');
  return {
    paid,
    withdrawn,
    unassigned,
    income: metric(income),
    expenses: unassigned.length ? null : metric([...costs, ...fees]),
    current: gaps.has('value') || gaps.has('assignment') ? null : metric(current),
    realized: result ? metric(realized) : null,
    open: result ? metric(open) : null,
    result,
    index,
    difference:
      result && index
        ? metric([
            ...result.parts,
            ...index.parts.map((p) => ({ ...reverse(p), term: 'index' as const })),
          ])
        : null,
    gaps: [...gaps],
  };
}
