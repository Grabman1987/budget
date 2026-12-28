import { maskMoneyText, useAmountPrivacy } from '@budget/ui';
import { useQuery } from '@tanstack/react-query';
import { request } from '../api/http';
import { LEDGER_KEY } from './queries';
import type { AccountRow } from './types';

/** Why the latest check of this account no longer agrees (F16); `null` while it does. */
export function useReconciliationWarning(
  account: Pick<AccountRow, 'id' | 'lastReconciledOn'>,
): string | null {
  const query = useQuery({
    queryKey: [...LEDGER_KEY, 'reconciliation-warning', account.id],
    queryFn: () =>
      request<{ warning: string | null }>(
        'GET',
        `/api/accounts/${encodeURIComponent(account.id)}/reconciliation-warning`,
      ),
    enabled: Boolean(account.lastReconciledOn),
  });
  return query.data?.warning ?? null;
}

/** The Prüfen warning of this account's latest check, word for word; nothing while it agrees. */
export function ReconciliationWarning({
  account,
}: {
  account: Pick<AccountRow, 'id' | 'lastReconciledOn'>;
}) {
  useAmountPrivacy();
  const warning = useReconciliationWarning(account);
  if (!warning) return null;
  return (
    <p className="field-error" role="status" data-testid="reconciliation-warning">
      {maskMoneyText(warning)}
    </p>
  );
}
