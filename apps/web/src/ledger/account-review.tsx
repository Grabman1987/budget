import { Button, useIsPhone } from '@budget/ui';
import { isSettledDepot, lastDayOfMonth, monthOf } from '@budget/domain';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { CircleCheck } from 'lucide-react';
import { useState } from 'react';
import { AccountFormDialog } from './account-form-dialog';
import { canReconcile } from './labels';
import { ManualValue } from './manual-value';
import { ReconcilePanel } from './reconcile-panel';
import { useRegisterToday } from './upcoming-register';
import type { AccountRow } from './types';
import { shortDay } from './format';
import { AccountCheckMark, accountCheckPresentation } from './account-check-mark';

/** Shared owner-check actions and dialogs for cash, manual-value and depot headers. */
export function AccountReview({
  account,
  compact = false,
  badgeOnPhone = false,
}: {
  account: AccountRow;
  compact?: boolean;
  badgeOnPhone?: boolean;
}) {
  const phone = useIsPhone();
  const search = useSearch({ strict: false }) as { pruefen?: 'reconcile' | 'value' };
  const navigate = useNavigate();
  const month = monthOf(useRegisterToday());
  const manual = account.type === 'p2p' || account.type === 'other_asset';
  const [checking, setChecking] = useState(false);
  const [updatingValue, setUpdatingValue] = useState(false);
  const badgeLabel = account.lastReconciledOn
    ? `Geprüft ${shortDay(account.lastReconciledOn)}`
    : 'Nie geprüft – jetzt prüfen';
  const state = accountCheckPresentation(account);
  const checkLabel = isSettledDepot(account) ? 'Bestände prüfen' : 'Kontostand prüfen';
  const closeCheck = () => {
    setChecking(false);
    setUpdatingValue(false);
    if (search.pruefen)
      void navigate({ to: '.', search: { ...search, pruefen: undefined }, replace: true } as never);
  };
  return (
    <>
      {canReconcile(account) && (
        <Button
          variant="ghost"
          className={
            badgeOnPhone ? 'account-review-reference' : compact ? 'kacct-review-badge' : undefined
          }
          aria-label={
            badgeOnPhone && phone
              ? `${state.label}${state.age} · ${checkLabel}`
              : compact
                ? `${badgeLabel} · ${checkLabel}`
                : undefined
          }
          data-testid={compact || badgeOnPhone ? 'account-review-badge' : undefined}
          onClick={() => setChecking(true)}
        >
          <CircleCheck size={16} strokeWidth={1.75} aria-hidden="true" />
          {badgeOnPhone ? (
            <>
              <span className="account-review-button-label">{checkLabel}</span>
              <span className="account-review-button-state">
                <AccountCheckMark account={account} />
              </span>
            </>
          ) : compact ? (
            badgeLabel
          ) : (
            checkLabel
          )}
        </Button>
      )}
      {manual && !account.closedAt && (
        <Button variant="ghost" onClick={() => setUpdatingValue(true)}>
          Wert aktualisieren
        </Button>
      )}
      <ReconcilePanel
        account={account}
        open={!account.closedAt && !manual && (checking || search.pruefen === 'reconcile')}
        onClose={closeCheck}
      />
      {manual && (
        <AccountFormDialog
          open={!account.closedAt && (updatingValue || search.pruefen === 'value')}
          onClose={closeCheck}
          title={`Wert aktualisieren · ${account.name}`}
        >
          <ManualValue
            accountId={account.id}
            end={lastDayOfMonth(month)}
            openingDate={account.openingDate}
            lastReconciledOn={account.lastReconciledOn}
            valueCents={account.manualValueCents ?? account.balanceCents}
            currency={account.currency}
            blockedReason={
              account.hasHoldings
                ? 'Dieses Konto wird über seine Produkte bewertet.'
                : account.closedAt
                  ? 'Dieses Konto ist geschlossen.'
                  : undefined
            }
            onDone={closeCheck}
          />
        </AccountFormDialog>
      )}
    </>
  );
}
