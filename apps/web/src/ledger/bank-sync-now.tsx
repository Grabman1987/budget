import { Button } from '@budget/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request } from '../api/http';
import { errorText } from './labels';

type Connection = {
  id: string;
  running: boolean;
  manualBlockedReason: string | null;
  accounts: { accountId: string | null }[];
};

/**
 * The manual bank fetch where the missing rows are noticed: on the account (sync finding F7). Same
 * request and limits as Einstellungen › Datenquellen; nothing is shown for an account without a
 * bank connection.
 */
export function BankSyncNow({ accountId }: { accountId: string }) {
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: ['bank-sync'],
    queryFn: () =>
      request<{ workerEnabled?: boolean; connections: Connection[] }>('GET', '/api/bank-sync'),
    staleTime: 30_000,
  });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const connection = status.data?.connections.find((c) =>
    c.accounts.some((a) => a.accountId === accountId),
  );
  if (!connection) return null;
  const blocked = connection.running
    ? 'Der Abruf läuft bereits.'
    : status.data?.workerEnabled === false
      ? 'Bankabruf auf dem Server pausiert.'
      : connection.manualBlockedReason;
  return (
    <p className="bank-sync-now">
      <Button
        variant="ghost"
        size="sm"
        disabled={busy || Boolean(blocked)}
        onClick={() => {
          setBusy(true);
          setNote('');
          request('POST', `/api/bank-sync/${connection.id}/sync`, {})
            .then(() => setNote('Abruf gestartet. Neue Umsätze erscheinen gleich im Konto.'))
            .catch((e: unknown) => setNote(errorText(e)))
            .finally(() => {
              setBusy(false);
              void qc.invalidateQueries({ queryKey: ['bank-sync'] });
            });
        }}
      >
        Bank jetzt abrufen
      </Button>
      <span role="status">{note || blocked}</span>
    </p>
  );
}
