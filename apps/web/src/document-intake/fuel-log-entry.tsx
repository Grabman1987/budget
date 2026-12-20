import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Field, Select, maskMoneyText, useAmountPrivacy } from '@budget/ui';
import type { FuelPreview } from '@budget/domain/fuel-log';
import { ApiError, request } from '../api/http';
import { useBudgetWrite } from '../budget/use-category-writes';
import { accountsQuery } from '../ledger/queries';
import { longDay, nativeCurrency } from '../ledger/format';

const path = '/api/sources/spritmonitor/csv/';
const verdicts = { new: 'Neu', booked: 'Bereits gebucht', ambiguous: 'Mehrdeutig' };
type Review = FuelPreview & { accountId: string; csv: string };

export function FuelLogEntry({
  file,
  onBusy,
  onRemove,
  onFinish,
}: {
  file: File;
  onBusy: (busy: boolean) => void;
  onRemove: () => void;
  onFinish: () => void;
}) {
  useAmountPrivacy();
  const accounts = useQuery(accountsQuery());
  const write = useBudgetWrite();
  const [chosen, setChosen] = useState<string>();
  const [review, setReview] = useState<Review>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const eligible = accounts.data?.accounts.filter((a) => !a.closedAt && a.currency === 'EUR') ?? [];
  const marked = eligible.filter((a) =>
    /(?:tank|sprit|treibstoff|kraftstoff)[ -]?karte|fuel[ _-]?card/i.test(a.name + ' ' + a.role),
  );
  const accountId = chosen ?? (marked.length === 1 ? marked[0]!.id : '');
  const preview = review?.accountId === accountId ? review : undefined;
  const hasNew = preview?.rows.some((row) => row.verdict === 'new' && !row.removed);
  async function submit() {
    setBusy(true);
    onBusy(true);
    setError('');
    try {
      if (!preview) {
        if (!file.size || file.size > 500000) {
          setError('Bitte wähle eine CSV-Datei bis 500 KB.');
          return;
        }
        const csv = await file.text();
        const result = await request<FuelPreview>('POST', path + 'preview', { accountId, csv });
        setReview({ ...result, accountId, csv });
      } else {
        const result = await write(
          () =>
            request<{ groupId: string }>('POST', path + 'confirm', {
              accountId,
              csv: preview.csv,
              token: preview.token,
            }),
          () => 'Neue Tankungen vorgemerkt.',
        );
        if (result) {
          onFinish();
          return;
        }
        setReview(undefined);
        setError('Bitte prüfe die Vorschau erneut.');
      }
    } catch (e) {
      setError(
        e instanceof ApiError && e.detail ? e.detail : 'Die Vorschau konnte nicht geladen werden.',
      );
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }
  return (
    <section
      className="document-upload-entry"
      aria-label="Tankungen aus Spritmonitor"
      aria-busy={busy}
    >
      <strong className="document-upload-next">{maskMoneyText(file.name)}</strong>
      <Field label="Konto für Tankungen">
        {({ id }) => (
          <Select
            id={id}
            value={accountId}
            disabled={busy || accounts.isPending}
            onChange={(e) => {
              setChosen(e.target.value);
              setReview(undefined);
              setError('');
            }}
          >
            <option value="">Konto wählen</option>
            {eligible.map((a) => (
              <option key={a.id} value={a.id}>
                {maskMoneyText(a.name)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {accounts.isError && <p role="alert">Konten konnten nicht geladen werden.</p>}
      {error && <p role="alert">{error}</p>}
      {preview && (
        <>
          <p className="document-upload-next">
            Mehrdeutige Tankungen bleiben offen. Empfänger und Kategorie werden aus der letzten
            Buchung übernommen, sofern eindeutig.
          </p>
          <ul className="document-outcome-lines">
            {preview.rows.map((row, i) => (
              <li key={i}>
                {longDay(row.date)} · {row.litres} l · {nativeCurrency(row.amountCents, 'EUR')} ·{' '}
                <strong>{row.removed ? 'Früher entfernt' : verdicts[row.verdict]}</strong>
                {row.matches.map((b) => (
                  <a
                    key={b.id}
                    className="document-outcome-link"
                    href={`/konten/buchungen?konto=${encodeURIComponent(accountId)}&buchung=${encodeURIComponent(b.id)}`}
                  >
                    Buchung vom {longDay(b.date)} · {nativeCurrency(b.amountCents, 'EUR')}
                  </a>
                ))}
              </li>
            ))}
          </ul>
          {!hasNew && <p role="status">Keine neuen Tankungen.</p>}
        </>
      )}
      <div className="document-upload-actions">
        {(!preview || hasNew) && (
          <Button disabled={busy || !accountId} onClick={() => void submit()}>
            {preview ? 'Neue Tankungen vormerken' : 'Vorschau anzeigen'}
          </Button>
        )}
        <Button variant="ghost" disabled={busy} onClick={onRemove}>
          Entfernen
        </Button>
      </div>
    </section>
  );
}
