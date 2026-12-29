import { Button, Select, TextInput, useAmountPrivacy } from '@budget/ui';
import { parseUnits, UNITS_REASON_LABEL, unitsReasonsFor, type UnitsReason } from '@budget/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, TriangleAlert, X } from 'lucide-react';
import { useState } from 'react';
import { portfolioPositionsQuery } from '../wealth/portfolio-api';
import { unitsText } from '../wealth/portfolio-format';
import { plainUnits, TRADE_LABELS, type TradeDraft } from '../wealth/trade-draft';
import { TradePanel } from '../wealth/trade-panel';
import { reconcileUnits } from './api';
import { depotHoldings } from './depot-model';
import { longDay, nativeCurrency } from './format';
import { errorText } from './labels';
import { useLedgerWrites } from './mutations';
import { LEDGER_KEY } from './queries';
import { ErrorNote, LoadingNote } from './states';
import type { AccountRow } from './types';
import './units-check.css';

const differenceCount = (count: number) => (count === 1 ? '1 Differenz' : `${count} Differenzen`);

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
 * types them in next to the app quantities. Nothing is prefilled as confirmed. A difference needs a
 * reason: a fee, a reward or something else is booked as a delivery over the difference together
 * with the check; a missing trade is entered in the trade form. The server compares again by itself.
 */
export function UnitsCheck({ account, onDone }: { account: AccountRow; onDone: () => void }) {
  useAmountPrivacy();
  const qc = useQueryClient();
  const writes = useLedgerWrites();
  const positions = useQuery(portfolioPositionsQuery());
  const [entered, setEntered] = useState<Record<string, string>>({});
  const [extras, setExtras] = useState<{ key: string; name: string; text: string }[]>([]);
  const [reasons, setReasons] = useState<Record<string, UnitsReason | 'trade' | ''>>({});
  /** The trade form over the check; `extraKey` is the line of an asset the app did not hold. */
  const [trading, setTrading] = useState<{ draft: Partial<TradeDraft>; extraKey?: string }>();
  const rows = positions.data ? depotHoldings(positions.data, account.id).rows : [];
  const lines = rows.map((row) => {
    const checked = parseUnits(entered[row.securityId] ?? '');
    const difference = checked === null ? 0 : checked - row.unitsE8;
    const options = unitsReasonsFor(difference);
    const picked = reasons[row.securityId] ?? '';
    // A reason that no longer fits the difference counts as not chosen.
    const reason = picked === 'trade' || options.some((o) => o === picked) ? picked : '';
    return { ...row, checked, difference, options, reason: difference === 0 ? '' : reason };
  });
  const differing = lines.filter((line) => line.difference !== 0);
  const toBook = differing.flatMap((line) =>
    line.reason === '' || line.reason === 'trade' ? [] : [{ ...line, reason: line.reason }],
  );
  const bookable =
    extras.length === 0 &&
    differing.length > 0 &&
    toBook.length === differing.length &&
    lines.every((line) => line.checked !== null);
  const equal = extras.length === 0 && lines.every((line) => line.checked === line.unitsE8);
  const different = [
    ...lines
      .filter((line) => line.checked !== null && line.checked !== line.unitsE8)
      .map((line) => line.securityName),
    ...extras.map((extra) => extra.name.trim() || 'Weiterer Wert'),
  ];
  const confirm = useMutation({
    mutationFn: async (bookedCount: number) => ({
      ...(await reconcileUnits(account.id, {
        date: positions.data!.asOf,
        units: lines.map((line) => ({
          securityId: line.securityId,
          unitsE8: line.checked!,
          ...(line.reason !== '' && line.reason !== 'trade'
            ? { adjust: { reason: line.reason, appUnitsE8: line.unitsE8 } }
            : {}),
        })),
      })),
      bookedCount,
    }),
    onSuccess: ({ result, bookedCount }) => {
      writes.offerUndo(
        `${bookedCount === 0 ? '' : `${differenceCount(bookedCount)} gebucht. `}Bestände geprüft: ${result.reconciledCount} Buchungen festgeschrieben.`,
        result.groupId,
      );
      onDone();
    },
    // Also after a refusal: the app quantities on screen were outdated.
    onSettled: () => void qc.invalidateQueries({ queryKey: LEDGER_KEY }),
  });
  const changeExtra = (key: string, patch: { name?: string; text?: string }) =>
    setExtras(extras.map((extra) => (extra.key === key ? { ...extra, ...patch } : extra)));

  const missingTrade = (
    difference: number,
    name: string,
    target: { securityId?: string; extraKey?: string },
  ) => (
    <Button
      variant="ghost"
      size="sm"
      aria-label={`Handel erfassen: ${name}`}
      onClick={() =>
        setTrading({
          draft: {
            kind: difference > 0 ? 'buy' : 'sell',
            accountId: account.id,
            securityId: target.securityId ?? '',
            units: plainUnits(Math.abs(difference)),
          },
          ...(target.extraKey ? { extraKey: target.extraKey } : {}),
        })
      }
    >
      Handel erfassen
    </Button>
  );
  const traded = (securityId: string) => {
    const extra = extras.find((row) => row.key === trading?.extraKey);
    // The asset is a normal line from now on; what the owner typed moves with it.
    if (extra) {
      setExtras(extras.filter((row) => row !== extra));
      setEntered({ ...entered, [securityId]: extra.text });
    }
    setReasons({ ...reasons, [securityId]: '' });
    setTrading(undefined);
  };

  if (positions.isPending) return <LoadingNote what="Bestände" />;
  if (positions.isError)
    return (
      <ErrorNote what="Bestände" error={positions.error} onRetry={() => void positions.refetch()} />
    );
  return (
    <>
      <div className="kform kreconcile units-check">
        <div>
          <div className="units-row units-head" aria-hidden="true">
            <span>Wert</span>
            <span>App</span>
            <span>Anbieter</span>
            <span>Differenz</span>
            <span>Grund</span>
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
                  {line.difference !== 0 && (
                    <span className="units-reason">
                      <Select
                        aria-label={`Grund: ${line.securityName}`}
                        value={line.reason}
                        onChange={(event) =>
                          setReasons({
                            ...reasons,
                            [line.securityId]: event.target.value as UnitsReason | 'trade' | '',
                          })
                        }
                      >
                        <option value="">Grund wählen</option>
                        {line.options.map((reason) => (
                          <option key={reason} value={reason}>
                            {UNITS_REASON_LABEL[reason]}
                          </option>
                        ))}
                        <option value="trade">Fehlender Trade</option>
                      </Select>
                      {line.reason === 'trade' &&
                        missingTrade(line.difference, line.securityName, {
                          securityId: line.securityId,
                        })}
                    </span>
                  )}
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
                </span>
                <span className="units-reason">
                  {(parseUnits(extra.text) ?? 0) > 0 && (
                    <>
                      <span>Fehlender Trade</span>
                      {missingTrade(parseUnits(extra.text)!, extra.name.trim() || 'Weiterer Wert', {
                        extraKey: extra.key,
                      })}
                    </>
                  )}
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
              <CircleCheck
                className="icon icon-sm"
                size={16}
                strokeWidth={1.75}
                aria-hidden="true"
              />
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
        {toBook.length > 0 && (
          <section aria-label="Wird gebucht">
            <h3>Wird am {longDay(positions.data.asOf)} gebucht, Betrag 0</h3>
            <ul>
              {toBook.map((line) => (
                <li className="units-booking" key={line.securityId}>
                  <strong title={line.securityName}>{line.securityName}</strong>
                  <span>{TRADE_LABELS[line.difference < 0 ? 'delivery_out' : 'delivery_in']}</span>
                  <span className="units-app">{unitsText(Math.abs(line.difference))}</span>
                  <span>{UNITS_REASON_LABEL[line.reason]}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {confirm.isError && (
          <p className="field-error" role="alert">
            {errorText(confirm.error)}
          </p>
        )}
        <div className="panel-actions">
          <Button
            variant="primary"
            disabled={!(equal || bookable) || confirm.isPending || positions.isFetching}
            onClick={() => confirm.mutate(toBook.length)}
          >
            {toBook.length === 0
              ? 'Bestände stimmen'
              : `${differenceCount(toBook.length)} buchen und abgleichen`}
          </Button>
        </div>
      </div>
      {trading && (
        <TradePanel
          id="neu"
          initial={trading.draft}
          onClose={() => setTrading(undefined)}
          onSaved={traded}
        />
      )}
    </>
  );
}
