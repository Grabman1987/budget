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
  cents: sumValuationCents(sources.map((s) => s.cents)),
});
const reverse = (s: BridgeSource) => ({ ...s, cents: -s.cents });

export function bridgeSavings(data: OverviewData, from: string, to: string) {
  const consumption = new Set(
    data.categories.filter((c) => c.class === 'need' || c.class === 'want').map((c) => c.id),
  );
  const saved = new Map<string, number>();
  for (const s of data.splits) {
    if (s.debtTransfer || s.date <= from || s.date > to) continue;
    const amount =
      s.kind === 'income'
        ? householdIncomeCents(s.amountCents, s.incomeTypeId, s.incomeGroup)
        : consumption.has(s.categoryId ?? '')
          ? -s.amountCents
          : 0;
    if (amount) saved.set(s.bookingId, (saved.get(s.bookingId) ?? 0) + amount);
  }
  return saved;
}

/** Signed contributions on (from, to]. Split crossings at zero, never classify a whole
 * period by the closing sign. Only the unexplained row may absorb unmatched cents. */
export function wealthBridge(
  accounts: readonly BridgeAccount[],
  movements: readonly BridgeSource[],
  flows: readonly { date: string; cents: number }[],
  savings: ReadonlyMap<string, number> = new Map(),
) {
  const start: BridgeSource[] = [],
    end: BridgeSource[] = [],
    loans: BridgeSource[] = [],
    short: BridgeSource[] = [],
    assets: BridgeSource[] = [];
  const market: BridgeSource[] = [],
    difference: BridgeSource[] = [];
  const savedSources: BridgeSource[] = [];
  const remaining = new Map(savings);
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
      const saved = s.bookingId ? remaining.get(s.bookingId) : undefined;
      if (saved && s.bookingId) {
        const source: BridgeSource = {
          accountId: a.id,
          bookingId: s.bookingId,
          ...(s.date ? { date: s.date } : {}),
          kind: 'saved',
          cents: saved,
        };
        savedSources.push(source);
        difference.push(reverse(source));
        remaining.delete(s.bookingId);
      }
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
      if (s.kind !== 'capital' && s.kind !== 'reconciliation' && s.kind !== 'manual')
        difference.push(s);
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
  const saved = row(savedSources);
  const capital = row(movements.filter((s) => s.kind === 'capital'));
  const corrections = row(
    movements.filter((s) => s.kind === 'manual' || s.kind === 'reconciliation'),
  );
  // Capital and corrections include all movements. Reverse any outside the
  // account balances in the difference, retaining the original booking link.
  for (const source of [...capital.sources, ...corrections.sources]) {
    if (source.accountId && byAccount.has(source.accountId)) difference.push(reverse(source));
  }
  // Cancel classified parts of each booking, leaving only its unexplained splits.
  // Keep matched repayment/refinancing pairs out of unrelated residual drill-downs.
  const transfers = new Map<string, number>();
  for (const s of difference) {
    if (s.transferId && s.kind === 'transfer')
      transfers.set(s.transferId, sumValuationCents([transfers.get(s.transferId) ?? 0, s.cents]));
  }
  const unmatched = new Map<string, BridgeSource>();
  const other: BridgeSource[] = [];
  for (const s of difference) {
    if (s.transferId && s.kind === 'transfer' && transfers.get(s.transferId) === 0) continue;
    if (!s.bookingId) {
      other.push(s);
      continue;
    }
    const cents = sumValuationCents([unmatched.get(s.bookingId)?.cents ?? 0, s.cents]);
    unmatched.set(s.bookingId, { ...s, cents });
  }
  const residualSources = [...other, ...unmatched.values()].filter((s) => s.cents);
  const startRow = row(start);
  const endRow = row(end);
  const marketRow = row(market);
  const remainder = sumValuationCents([
    endRow.cents,
    -startRow.cents,
    -saved.cents,
    -capital.cents,
    -corrections.cents,
    -marketRow.cents,
    -row(residualSources).cents,
  ]);
  if (remainder) residualSources.push({ kind: 'difference', cents: remainder });
  const differenceRow = row(residualSources);
  return {
    start: startRow,
    end: endRow,
    delta,
    saved,
    capital,
    corrections,
    market: marketRow,
    difference: differenceRow,
    hasDifference: differenceRow.cents !== 0,
    loans: loanRow,
    short: shortRow,
    assets: row(assets),
    warning: loanRow.cents > 0 && shortRow.cents < 0,
  };
}
