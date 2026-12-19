import type { AccountRow } from './types';
import type { PortfolioPositionsView } from '@budget/db';
import { portfolioPositionsQuery } from '../wealth/portfolio-api';
import { depotHoldings } from './depot-model';
import { accountValueEur } from './labels';

/** What the account tree and Konten › Übersicht show for one account, and what it adds to sums. */
export interface TreeValue {
  /** Shown figure in EUR cents; `null` while unknown (positions not loaded, no price, missing rate). */
  cents: number | null;
  /** True when the figure is incomplete: a depot position has no price, shown as "≈". */
  approx: boolean;
  /** What the row adds to group sums; the same as `cents` unless the depot's cash is counted there. */
  sumCents: number | null;
  /** Always `null` since the sync findings of 2026-12-19: no account shows another one's cash. */
  includedCashCents: number | null;
  /** Depot: its own cash, shown as a line under the row. */
  cashCents: number | null;
}

/** Depots and crypto accounts open the depot page; their figure there is the Depotwert. */
export const isDepotAccount = (account: Pick<AccountRow, 'type'>): boolean =>
  account.type === 'brokerage' || account.type === 'crypto';

/**
 * The positions as the tree and the overview read them: the same cached answer as the depot page,
 * but kept for 5 minutes without a refetch on window focus (the sidebar asks on every page), and
 * not requested at all while no open depot exists. Writes still invalidate the ledger family.
 */
export const treePositionsQuery = (accounts: ReadonlyArray<AccountRow> | undefined) => ({
  ...portfolioPositionsQuery(),
  staleTime: 300_000,
  refetchOnWindowFocus: false as const,
  enabled: Boolean(accounts?.some((a) => isDepotAccount(a) && !a.closedAt)),
});

const plain = (cents: number | null): TreeValue => ({
  cents,
  approx: false,
  sumCents: cents,
  includedCashCents: null,
  cashCents: null,
});

/**
 * The figure per account for the tree and the overview, one regrouping of existing numbers:
 * - A depot shows its Depotwert, exactly the number of its depot page (the same `depotHoldings`
 *   slice of the positions view).
 * - The depot's own cash (shared EUR value minus Depotwert) stays with the depot: shown as a line
 *   under its row and counted in its sums, with or without a Verrechnungskonto.
 * - Every other account keeps the shared EUR value, so its row always equals the balance on its
 *   own page. (Until 2026-12-19 the depot's cash was added to the Verrechnungskonto; the same
 *   account then read differently in the tree and on its page.)
 * Sums over all open accounts stay equal to the net worth. While the positions are not loaded (or
 * unusable), a depot is unknown, never cash plus positions.
 */
export function treeValues(
  accounts: ReadonlyArray<AccountRow>,
  positions: PortfolioPositionsView | undefined,
): Map<string, TreeValue> {
  const values = new Map<string, TreeValue>(accounts.map((a) => [a.id, plain(accountValueEur(a))]));
  for (const depot of accounts) {
    if (!isDepotAccount(depot) || depot.closedAt) continue;
    const total = accountValueEur(depot);
    const held = Array.isArray(positions?.positions)
      ? depotHoldings(positions!, depot.id)
      : undefined;
    const shown = held?.valueCents ?? null;
    if (!held || total === null) {
      // Positions not loaded, or a rate is missing: the split of the depot's cash is unknown.
      values.set(depot.id, {
        ...plain(shown),
        approx: shown !== null && (held?.incomplete ?? false),
        sumCents: null,
      });
      continue;
    }
    // No valued position at all (`shown` null): the cash is the whole known value of the depot.
    const cash = total - (shown ?? 0);
    const approx = held.incomplete;
    values.set(depot.id, {
      cents: shown,
      approx,
      sumCents: shown === null ? null : total,
      includedCashCents: null,
      cashCents: cash === 0 ? null : cash,
    });
  }
  return values;
}

/** Sum of what the accounts add; unknown as soon as one is unknown, "≈" when any part is. */
export function sumTreeValues(
  accounts: ReadonlyArray<Pick<AccountRow, 'id'>>,
  values: ReadonlyMap<string, TreeValue>,
): { cents: number | null; approx: boolean } {
  let cents = 0;
  let approx = false;
  for (const a of accounts) {
    const v = values.get(a.id);
    if (!v || v.sumCents === null) return { cents: null, approx: false };
    cents += v.sumCents;
    approx ||= v.approx;
  }
  return { cents, approx };
}
