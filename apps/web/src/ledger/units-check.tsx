import { Button, TextInput, useAmountPrivacy } from '@budget/ui';
import { parseUnits } from '@budget/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, TriangleAlert, X } from 'lucide-react';
import { useState } from 'react';
import { portfolioPositionsQuery } from '../wealth/portfolio-api';
import { unitsText } from '../wealth/portfolio-format';
import { reconcileUnits } from './api';
import { depotHoldings } from './depot-model';
import { nativeCurrency } from './format';
import { errorText } from './labels';
import { useLedgerWrites } from './mutations';
import { LEDGER_KEY } from './queries';
import { ErrorNote, LoadingNote } from './states';
import type { AccountRow } from './types';
import './units-check.css';

/** Provider minus app, signed; nothing before a number is entered. */
function Difference({ text, appUnitsE8 }: { text: string; appUnitsE8: number }) {
  if (text.trim() === '') return <span className="units-diff" />;
  const units = parseUnits(text);
  if (units === null) return <span className="units-diff is-bad">Keine gültige Stückzahl</span>;
  const difference = units - appUnitsE8;
  return difference === 0 ? (
    <span className="units-diff is-ok">
      <CircleCheck size={16} strokeWidth={1.75} aria-hidden="true" />
      <span className="sr-only">stimmt überein</span>
    </span>
  ) : (
    <span className="units-diff is-bad">
      <span className="sr-only">Differenz </span>
      {difference > 0 ? '+' : ''}
      {unitsText(difference)}
    </span>
  );
}

/**
 * Check of a depot with a settlement account: the owner reads the quantities off the provider and
 * types them in next to the app quantities. Nothing is prefilled as confirmed, nothing is booked;
 * the server compares again by itself.
 */
export function UnitsCheck({ account, onDone }: { account: AccountRow; onDone: () => void }) {
  useAmountPrivacy();
  const qc = useQueryClient();
  const writes = useLedgerWrites();
  const positions = useQuery(portfolioPositionsQuery());
  const [entered, setEntered] = useState<Record<string, string>>({});
  const [extras, setExtras] = useState<{ key: string; name: string; text: string }[]>([]);
  const rows = positions.data ? depotHoldings(positions.data, account.id).rows : [];
  const lines = rows.map((row) => ({ ...row, checked: parseUnits(entered[row.securityId] ?? '') }));
  const equal = extras.length === 0 && lines.every((line) => line.checked === line.unitsE8);
  const different = [
    ...lines
      .filter((line) => line.checked !== null && line.checked !== line.unitsE8)
      .map((line) => line.securityName),
    ...extras.map((extra) => extra.name.trim() || 'Weiterer Wert'),
  ];
  const confirm = useMutation({
    mutationFn: () =>
      reconcileUnits(account.id, {
        date: positions.data!.asOf,
        units: lines.map((line) => ({ securityId: line.securityId, unitsE8: line.checked! })),
      }),
    onSuccess: ({ result }) => {
      writes.offerUndo(
        `Bestände geprüft: ${result.reconciledCount} Buchungen festgeschrieben.`,
        result.groupId,
      );
      onDone();
    },
    // Also after a refusal: the app quantities on screen were outdated.
    onSettled: () => void qc.invalidateQueries({ queryKey: LEDGER_KEY }),
  });
  const changeExtra = (key: string, patch: { name?: string; text?: string }) =>
    setExtras(extras.map((extra) => (extra.key === key ? { ...extra, ...patch } : extra)));

  if (positions.isPending) return <LoadingNote what="Bestände" />;
  if (positions.isError)
    return (
      <ErrorNote what="Bestände" error={positions.error} onRetry={() => void positions.refetch()} />
    );
  return (
    <div className="kform kreconcile units-check">
      <div>
        <div className="units-row units-head" aria-hidden="true">
          <span>Wert</span>
          <span>App</span>
          <span>Anbieter</span>
          <span>Differenz</span>
        </div>
        <ul>
          {lines.map((line) => {
            const text = entered[line.securityId] ?? '';
            return (
              <li className="units-row" key={line.securityId}>
                <strong title={line.securityName}>{line.securityName}</strong>
                <span className="units-app">
                  <span className="sr-only">Stück in der App: </span>
                  {unitsText(line.unitsE8)}
                </span>
                <TextInput
                  aria-label={`Stück beim Anbieter: ${line.securityName}`}
                  aria-invalid={text.trim() !== '' && line.checked === null}
                  inputMode="decimal"
                  autoComplete="off"
                  value={text}
                  onChange={(event) =>
                    setEntered({ ...entered, [line.securityId]: event.target.value })
                  }
                />
                <Difference text={text} appUnitsE8={line.unitsE8} />
              </li>
            );
          })}
          {extras.map((extra) => (
            <li className="units-row units-extra" key={extra.key}>
              <TextInput
                aria-label="Name des weiteren Werts"
                placeholder="Name"
                maxLength={80}
                value={extra.name}
                onChange={(event) => changeExtra(extra.key, { name: event.target.value })}
              />
              <span className="units-app">
                <span className="sr-only">Stück in der App: </span>
                {unitsText(0)}
              </span>
              <TextInput
                aria-label={`Stück beim Anbieter: ${extra.name.trim() || 'Weiterer Wert'}`}
                aria-invalid={extra.text.trim() !== '' && parseUnits(extra.text) === null}
                inputMode="decimal"
                autoComplete="off"
                value={extra.text}
                onChange={(event) => changeExtra(extra.key, { text: event.target.value })}
              />
              <span className="units-extra-end">
                <Difference text={extra.text} appUnitsE8={0} />
                <Button
                  variant="ghost"
                  aria-label={`${extra.name.trim() || 'Weiteren Wert'} entfernen`}
                  onClick={() => setExtras(extras.filter((row) => row.key !== extra.key))}
                >
                  <X size={16} strokeWidth={1.75} aria-hidden="true" />
                </Button>
              </span>
            </li>
          ))}
        </ul>
      </div>
      {lines.length === 0 && extras.length === 0 && <p>Die App führt hier keine Bestände.</p>}
      <div>
        <Button
          variant="ghost"
          onClick={() => setExtras([...extras, { key: crypto.randomUUID(), name: '', text: '' }])}
        >
          Weiterer Wert beim Anbieter
        </Button>
      </div>
      {account.balanceCents !== 0 && (
        <p>
          Bargeld im Depotkonto: {nativeCurrency(account.balanceCents, account.currency)}
          {account.balanceCents > 0 && ', noch nicht investiert'}
        </p>
      )}
      <div aria-live="polite">
        {equal && (
          <p className="kdiff is-ok">
            <CircleCheck className="icon icon-sm" size={16} strokeWidth={1.75} aria-hidden="true" />
            Alle Stückzahlen stimmen überein
          </p>
        )}
        {different.length > 0 && (
          <p className="kdiff is-bad">
            <TriangleAlert
              className="icon icon-sm"
              size={16}
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span>Weicht ab: {different.join(', ')}</span>
          </p>
        )}
      </div>
      {confirm.isError && (
        <p className="field-error" role="alert">
          {errorText(confirm.error)}
        </p>
      )}
      <div className="panel-actions">
        <Button
          variant="primary"
          disabled={!equal || confirm.isPending || positions.isFetching}
          onClick={() => confirm.mutate()}
        >
          Bestände stimmen
        </Button>
      </div>
    </div>
  );
}
