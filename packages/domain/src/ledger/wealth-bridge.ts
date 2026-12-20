import { sumValuationCents } from '../invest/invest';
import { householdIncomeCents, type OverviewData } from '../overview/figures';

export interface BridgeAccount {
  id: string;
  type: string;
  investment?: boolean;
  start: number;
  end: number;
}
export interface BridgeSource {
  accountId?: string;
  bookingId?: string;
  transferId?: string;
  date?: string;
  cents: number;
  kind:
    | 'opening'
    | 'trade'
    | 'saved'
    | 'capital'
    | 'contact'
    | 'otherIncome'
    | 'consumption'
    | 'future'
    | 'manual'
    | 'reconciliation'
    | 'transfer'
    | 'booking'
    | 'valuation'
    | 'start'
    | 'end'
    | 'difference'
    | 'flow';
}

const row = (sources: BridgeSource[]) => ({
  sources,
  count: sources.length,
  cents: sumValuationCents(sources.map((s) => s.cents)),
});
const reverse = (s: BridgeSource) => ({ ...s, cents: -s.cents });

export function bridgeSavings(data: OverviewData, from: string, to: string) {
  const consumption = new Set(
    data.categories.filter((c) => c.class === 'need' || c.class === 'want').map((c) => c.id),
  );
  const saved = new Set<string>();
  for (const s of data.splits) {
    if (s.debtTransfer || s.date <= from || s.date > to) continue;
    const amount =
      s.kind === 'income'
        ? householdIncomeCents(s.amountCents, s.incomeTypeId, s.incomeGroup)
        : consumption.has(s.categoryId ?? '')
          ? -s.amountCents
          : 0;
    if (amount && s.splitId) saved.add(s.splitId);
  }
  return saved;
}

/** Signed contributions on (from, to]. Split crossings at zero, never classify a whole
 * period by the closing sign. Only the unexplained row may absorb unmatched cents. */
export function wealthBridge(
  accounts: readonly BridgeAccount[],
  movements: readonly BridgeSource[],
  flows: readonly { date: string; cents: number }[],
) {
  const start: BridgeSource[] = [],
    end: BridgeSource[] = [],
    loans: BridgeSource[] = [],
    short: BridgeSource[] = [],
    assets: BridgeSource[] = [];
  const market: BridgeSource[] = [],
    difference: BridgeSource[] = [];
  const savedSources: BridgeSource[] = [];
  const refinancing: BridgeSource[] = [],
    contacts: BridgeSource[] = [],
    otherIncome: BridgeSource[] = [],
    consumption: BridgeSource[] = [],
    future: BridgeSource[] = [],
    corrections: BridgeSource[] = [],
    manual: BridgeSource[] = [],
    capital: BridgeSource[] = [];
  const transfers = new Map<string, BridgeSource[]>();
  // Preserve booking provenance while using the shared depot boundary. What remains
  // after cash legs are removed includes deliveries without a cash booking.
  const unbooked = new Map<string, number>();
  function adjustFlow(date: string, cents: number) {
    unbooked.set(date, sumValuationCents([unbooked.get(date) ?? 0, cents]));
  }
  for (const f of flows) adjustFlow(f.date, f.cents);
  const byAccount = new Map<string, BridgeSource[]>();
  for (const s of movements) {
    if (!s.accountId) throw new Error('Missing movement account');
    const list = byAccount.get(s.accountId) ?? [];
    list.push(s);
    byAccount.set(s.accountId, list);
  }
  for (const a of accounts) {
    if (a.start) start.push({ accountId: a.id, kind: 'start', cents: a.start });
    if (a.end) end.push({ accountId: a.id, kind: 'end', cents: a.end });
    const changes = byAccount.get(a.id) ?? [];
    byAccount.delete(a.id);
    const valuation = sumValuationCents([a.end, -a.start, -row(changes).cents]);
    if (valuation) changes.push({ accountId: a.id, kind: 'valuation', cents: valuation });
    let balance = a.start;
    for (const s of changes) {
      const next = sumValuationCents([balance, s.cents]);
      const debt = Math.min(next, 0) - Math.min(balance, 0);
      if (debt) (a.type === 'loan' ? loans : short).push({ ...s, cents: debt });
      if (s.cents !== debt) assets.push({ ...s, cents: s.cents - debt });
      balance = next;
      if (a.investment && (s.kind === 'valuation' || s.kind === 'trade')) {
        market.push(s);
        continue;
      }
      if (a.investment && s.date && s.kind !== 'capital' && s.kind !== 'opening')
        adjustFlow(s.date, -s.cents);
      if (!s.cents) continue;
      if (
        a.type === 'loan' &&
        (s.kind === 'booking' || s.kind === 'reconciliation' || s.kind === 'opening')
      )
        refinancing.push(s);
      else if (s.kind === 'saved') savedSources.push(s);
      else if (s.kind === 'contact') contacts.push(s);
      else if (s.kind === 'otherIncome') otherIncome.push(s);
      else if (s.kind === 'consumption') consumption.push(s);
      else if (s.kind === 'future') future.push(s);
      else if (s.kind === 'capital') capital.push(s);
      else if (s.kind === 'reconciliation') corrections.push(s);
      else if (s.kind === 'manual') manual.push(s);
      else if (s.kind === 'transfer' && s.transferId) {
        const legs = transfers.get(s.transferId) ?? [];
        legs.push(s);
        transfers.set(s.transferId, legs);
      } else difference.push(s);
    }
  }
  for (const [date, cents] of unbooked) {
    if (!cents) continue;
    const flow: BridgeSource = { date, cents, kind: 'flow' };
    market.push(reverse(flow));
    difference.push(flow);
  }
  const loanRow = row(loans),
    shortRow = row(short);
  const delta = row([...loans, ...short, ...assets]);
  // A leg can fall outside the date window or already count as overview
  // consumption. Only the remaining net movement affects this view.
  const boundary = [...transfers.values()].flatMap((legs) => (row(legs).cents ? legs : []));
  for (const outside of byAccount.values()) {
    for (const s of outside) {
      if (s.kind === 'manual' || s.kind === 'capital') {
        (s.kind === 'manual' ? manual : capital).push(s);
        difference.push(reverse(s));
      }
    }
  }
  const contributions = {
    saved: row(savedSources),
    market: row(market),
    capital: row(capital),
    refinancing: row(refinancing),
    contacts: row(contacts),
    otherIncome: row(otherIncome),
    consumption: row(consumption),
    future: row(future),
    transfers: row(boundary),
    corrections: row(corrections),
    manual: row(manual),
  };
  const remainder = sumValuationCents([
    delta.cents,
    ...Object.values(contributions).map((r) => -r.cents),
    -row(difference).cents,
  ]);
  if (remainder) difference.push({ kind: 'difference', cents: remainder });
  const differenceRow = row(difference);
  return {
    start: row(start),
    end: row(end),
    delta,
    ...contributions,
    difference: differenceRow,
    hasDifference: differenceRow.cents !== 0,
    loans: loanRow,
    short: shortRow,
    assets: row(assets),
    warning: loanRow.cents > 0 && shortRow.cents < 0,
  };
}

type Rows = ReturnType<typeof wealthBridge>;
export type BridgeKey = Exclude<keyof Rows, 'warning' | 'hasDifference'>;
export const bridgeKeys = [
  'start',
  'saved',
  'market',
  'capital',
  'refinancing',
  'contacts',
  'otherIncome',
  'consumption',
  'future',
  'transfers',
  'corrections',
  'manual',
  'difference',
  'end',
  'loans',
  'short',
  'assets',
  'delta',
] as const satisfies readonly BridgeKey[];

export function bridgeSummary(rows: Rows) {
  const sums = {} as Record<BridgeKey, { cents: number; count: number }>;
  for (const key of bridgeKeys) {
    const { cents, count } = rows[key];
    sums[key] = { cents, count };
  }
  return { ...sums, warning: rows.warning };
}
