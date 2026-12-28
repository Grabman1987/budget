import { cents, isSettledDepot, parseAmount } from '@budget/domain';
import { groupAccounts } from './account-groups';
import type { ReconcileOverview } from './api';
import { canReconcile, type AccountGroup } from './labels';
import type { AccountRow } from './types';
import { isManuallyValued } from './value-table';

/** One account on "Alle Konten abgleichen". Amounts are native cents; `null` is never a zero. */
export interface ReconcileAllRow {
  account: AccountRow;
  /** `balance` is compared here; `units` and `value` have their own check; `none` has no check. */
  kind: 'balance' | 'units' | 'value' | 'none';
  /** App balance with the pending bookings up to the day, as in the dialog. */
  appCents: number | null;
  /** Retrieved today, or typed now. Only this counts as the bank balance. */
  bankCents: number | null;
  /** The bank balance of today came from the bank, so there is nothing to type. */
  retrieved: boolean;
  /** An older retrieved balance: shown with its day, never compared. */
  stale: { cents: number; day: string } | null;
  /** App minus bank, the same sign as in the dialog. */
  differenceCents: number | null;
  pendingIds: string[];
  /** Checked today, no difference and nothing new since. */
  done: boolean;
}

export function reconcileAllRow(
  account: AccountRow,
  overview: ReconcileOverview,
  text: string,
): ReconcileAllRow {
  const base = {
    account,
    bankCents: null,
    retrieved: false,
    stale: null,
    differenceCents: null,
    pendingIds: [],
    done: false,
  };
  if (isSettledDepot(account)) return { ...base, kind: 'units', appCents: null };
  if (!canReconcile(account))
    return isManuallyValued(account, overview.date)
      ? { ...base, kind: 'value', appCents: account.manualValueCents ?? null }
      : { ...base, kind: 'none', appCents: account.balanceCents };
  const app = overview.accounts.find((row) => row.accountId === account.id);
  const bank = account.bankBalance;
  const known =
    bank && bank.amountCents !== null && bank.effectiveDate !== null
      ? !bank.currency || bank.currency === account.currency
        ? { cents: bank.amountCents, day: bank.effectiveDate }
        : null
      : null;
  const retrieved = known?.day === overview.date;
  const typed = parseAmount(text);
  const bankCents = retrieved
    ? known.cents
    : typed.ok && text.trim() !== ''
      ? Number(typed.cents)
      : null;
  const appCents = app ? app.bookedBalanceCents + app.pendingCents : null;
  const differenceCents =
    appCents === null || bankCents === null ? null : cents(appCents - bankCents);
  return {
    account,
    kind: 'balance',
    appCents,
    bankCents,
    retrieved,
    stale: known && !retrieved ? known : null,
    differenceCents,
    pendingIds: app?.pendingIds ?? [],
    done:
      differenceCents === 0 && app?.openCount === 0 && account.lastReconciledOn === overview.date,
  };
}

/** Open accounts in the shared group order. `entered` holds the typed balances by account id. */
export function reconcileAllGroups(
  accounts: readonly AccountRow[],
  overview: ReconcileOverview,
  entered: Readonly<Record<string, string>>,
): { group: AccountGroup; rows: ReconcileAllRow[] }[] {
  return groupAccounts(
    accounts.filter((account) => !account.closedAt && account.openingDate <= overview.date),
  ).map(({ group, accounts: members }) => ({
    group,
    rows: members.map((account) => reconcileAllRow(account, overview, entered[account.id] ?? '')),
  }));
}

/** What "Alle ohne Differenz abgleichen" takes: a zero difference that is not checked yet. */
export const isReady = (row: ReconcileAllRow): boolean => row.differenceCents === 0 && !row.done;
