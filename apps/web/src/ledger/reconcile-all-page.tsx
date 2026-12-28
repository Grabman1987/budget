import { Button, TextInput, maskMoneyText, useAmountPrivacy, useIsPhone } from '@budget/ui';
import { formatDecimal, parseAmount } from '@budget/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { KONTEN_ABGLEICHEN_META } from '../nav/pages';
import { AppLink } from '../shell/app-link';
import { AccountFormDialog } from './account-form-dialog';
import { fetchReconcileOverview, reconcileAccounts } from './api';
import { longDay, nativeCurrency, pluralBookings, shortDay } from './format';
import { KontenFrame } from './konten-frame';
import { errorText } from './labels';
import { useLedgerWrites } from './mutations';
import { accountsQuery, LEDGER_KEY } from './queries';
import { isReady, reconcileAllGroups, type ReconcileAllRow } from './reconcile-all-model';
import { ReconcilePanel } from './reconcile-panel';
import { EmptyNote, ErrorNote, LoadingNote } from './states';
import type { AccountRow } from './types';
import { ValueTableDialog } from './value-table';
import './reconcile-all.css';

const pluralAccounts = (count: number) => (count === 1 ? '1 Konto' : `${count} Konten`);
const HEADING = 'reconcile-all-title';
const nameId = (accountId: string) => `reconcile-all-${accountId}`;

/** Konten › Alle Konten abgleichen (F23): app and bank of every open account on one page. */
export function ReconcileAllPage() {
  useAmountPrivacy();
  const phone = useIsPhone();
  const qc = useQueryClient();
  const writes = useLedgerWrites();
  const accounts = useQuery(accountsQuery());
  const overview = useQuery({
    queryKey: [...LEDGER_KEY, 'reconcile-overview'],
    queryFn: fetchReconcileOverview,
  });
  const date = overview.data?.date ?? '';
  // Typed balances count for their day only; after midnight the fields are empty again.
  const [entered, setEntered] = useState<Record<string, Record<string, string>>>({});
  const texts = entered[date] ?? {};
  const type = (accountId: string, text: string) =>
    setEntered({ [date]: { ...texts, [accountId]: text } });
  const [checking, setChecking] = useState<AccountRow | null>(null);
  /** The list the owner is asked to confirm; the server refuses it when anything changed. */
  const [bulk, setBulk] = useState<ReconcileAllRow[] | null>(null);
  /** "Werte aktualisieren", with the account whose row was used. */
  const [valuing, setValuing] = useState<{ focusId?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // After a dialog the focus returns to its button; a finished row loses that button, then the
  // focus goes to the fallback (the account's name) instead of nowhere. A pointer ends this.
  const returnTo = useRef<{ opener: HTMLElement; fallbackId: string } | null>(null);
  useEffect(() => {
    // Not inside the event: during a blur the focus is nowhere for a moment.
    const timer = setTimeout(() => {
      const target = returnTo.current;
      if (!target || document.querySelector('dialog[open]')) return;
      const active = document.activeElement;
      const usable = target.opener.isConnected && !target.opener.matches(':disabled');
      // A focused button that was just disabled still reports the focus until the next frame.
      if (active === target.opener && usable) return;
      if (active && active !== document.body && active !== target.opener) {
        returnTo.current = null;
      } else if (usable) {
        target.opener.focus();
      } else {
        document.getElementById(target.fallbackId)?.focus();
        returnTo.current = null;
      }
    });
    return () => clearTimeout(timer);
  });

  const confirm = useMutation({
    mutationFn: (rows: readonly ReconcileAllRow[]) =>
      reconcileAccounts({
        date,
        accounts: rows.map((row) => ({
          accountId: row.account.id,
          statementBalanceCents: row.bankCents!,
          confirmBookingIds: row.pendingIds,
        })),
      }),
    onSuccess: (result) =>
      writes.offerUndo(
        `${pluralAccounts(result.accountCount)} abgeglichen: ${pluralBookings(result.reconciledCount)} festgeschrieben.`,
        result.groupId,
      ),
    onError: (e) => setError(errorText(e)),
    onSettled: () => {
      setBulk(null);
      // Also after a refusal: the numbers on screen were outdated.
      void qc.invalidateQueries({ queryKey: LEDGER_KEY });
    },
  });
  // A background refresh does not lock the page: the server refuses anything outdated.
  const busy = confirm.isPending;
  const run = (rows: readonly ReconcileAllRow[]) => {
    if (busy || rows.length === 0) return;
    setError(null);
    confirm.mutate(rows);
  };

  const failed = accounts.isError ? accounts : overview.isError ? overview : null;
  const groups =
    accounts.data && overview.data && !failed
      ? reconcileAllGroups(accounts.data.accounts, overview.data, texts)
      : null;
  const ready = groups?.flatMap((group) => group.rows).filter(isReady) ?? [];

  // One account alone keeps its own dialog on the account page.
  const valued = groups?.flatMap((group) => group.rows).filter((row) => row.kind === 'value') ?? [];

  const action = (row: ReconcileAllRow) => {
    const { account } = row;
    if (row.kind === 'none') return null;
    if (row.kind === 'value' && valued.length > 1)
      return (
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Wert aktualisieren: ${maskMoneyText(account.name)}`}
          onClick={(event) => {
            returnTo.current = { opener: event.currentTarget, fallbackId: nameId(account.id) };
            setValuing({ focusId: account.id });
          }}
        >
          Wert
        </Button>
      );
    if (row.kind === 'value')
      return (
        <AppLink
          className="btn btn-ghost btn-sm"
          to={`/konten/${encodeURIComponent(account.id)}`}
          search={{ pruefen: 'value' }}
          aria-label={`Wert aktualisieren: ${maskMoneyText(account.name)}`}
        >
          Wert
        </AppLink>
      );
    if (row.done) return <span className="reconcile-all-done">Abgeglichen</span>;
    const label =
      row.kind === 'units' ? 'Bestände' : row.differenceCents === 0 ? 'Abgleichen' : 'Ansehen';
    return (
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        aria-label={`${label}: ${maskMoneyText(account.name)}`}
        onClick={(event) => {
          returnTo.current = { opener: event.currentTarget, fallbackId: nameId(account.id) };
          if (label === 'Abgleichen') run([row]);
          else setChecking(account);
        }}
      >
        {label}
      </Button>
    );
  };

  return (
    <KontenFrame
      meta={KONTEN_ABGLEICHEN_META}
      view="overview"
      phoneTitle="Konten abgleichen"
      sourceDay={date || undefined}
    >
      <section
        className="reconcile-all"
        aria-labelledby={HEADING}
        onPointerDown={() => {
          returnTo.current = null;
        }}
      >
        <div className="reconcile-all-head">
          <h2 id={HEADING} tabIndex={-1} className={phone ? 'sr-only' : undefined}>
            Alle Konten abgleichen
          </h2>
          {valued.length > 1 && (
            <Button
              variant="ghost"
              onClick={(event) => {
                returnTo.current = { opener: event.currentTarget, fallbackId: HEADING };
                setValuing({});
              }}
            >
              Werte aktualisieren
            </Button>
          )}
          <Button
            variant="primary"
            disabled={busy || ready.length === 0}
            onClick={(event) => {
              returnTo.current = { opener: event.currentTarget, fallbackId: HEADING };
              setError(null);
              setBulk(ready);
            }}
          >
            Alle ohne Differenz abgleichen
          </Button>
        </div>
        {error && (
          <p className="field-error" role="alert">
            {maskMoneyText(error)}
          </p>
        )}
        {!groups && !failed && <LoadingNote what="Konten" />}
        {failed && (
          <ErrorNote what="Konten" error={failed.error} onRetry={() => void failed.refetch()} />
        )}
        {groups?.length === 0 && <EmptyNote>Keine offenen Konten.</EmptyNote>}
        {groups && groups.length > 0 && (
          <table className="reconcile-all-table">
            <caption className="sr-only">Offene Konten: App, Bank und Differenz</caption>
            <thead>
              <tr>
                {['Konto', 'App', 'Bank', 'Differenz', 'Geprüft'].map((title) => (
                  <th key={title} scope="col">
                    {title}
                  </th>
                ))}
                <th scope="col">
                  <span className="sr-only">Aktion</span>
                </th>
              </tr>
            </thead>
            {groups.map(({ group, rows }) => (
              <tbody key={group.id}>
                <tr className="reconcile-all-group">
                  <th scope="rowgroup" colSpan={6}>
                    {group.title}
                  </th>
                </tr>
                {rows.map((row) => {
                  const { account } = row;
                  const name = maskMoneyText(account.name);
                  const checkedOn =
                    row.kind === 'value' ? account.lastValuedOn : account.lastReconciledOn;
                  const money = (amount: number | null, sign = false) =>
                    amount === null ? '–' : nativeCurrency(amount, account.currency, sign);
                  const cash = account.type === 'brokerage' || account.type === 'crypto';
                  const text = texts[account.id] ?? '';
                  const parsed = parseAmount(text);
                  const invalid = text.trim() !== '' && !parsed.ok;
                  return (
                    <tr key={account.id} data-testid={`reconcile-all-${account.id}`}>
                      <th scope="row" title={name}>
                        <AppLink
                          id={nameId(account.id)}
                          to={`/konten/${encodeURIComponent(account.id)}`}
                        >
                          {name}
                        </AppLink>
                      </th>
                      <td data-label="App">{money(row.appCents)}</td>
                      <td data-label="Bank">
                        {row.kind === 'balance' &&
                          (row.retrieved ? (
                            <span>
                              <small>{shortDay(date)}</small> {money(row.bankCents)}
                            </span>
                          ) : (
                            <span className="reconcile-all-entry">
                              {row.stale && (
                                <small>
                                  {shortDay(row.stale.day)} {money(row.stale.cents)}
                                </small>
                              )}
                              <TextInput
                                money
                                inputMode="decimal"
                                autoComplete="off"
                                aria-label={`${cash ? 'Bargeld-Saldo ohne Wertpapiere' : 'Saldo laut Bank'}: ${name}${account.currency === 'EUR' ? '' : ` in ${account.currency}`}${account.type === 'credit_card' || account.type === 'loan' ? ', Schuld als Minus' : ''}`}
                                aria-invalid={invalid}
                                value={text}
                                onChange={(event) => type(account.id, event.target.value)}
                                onBlur={() => {
                                  if (parsed.ok && text.trim() !== '')
                                    type(account.id, formatDecimal(parsed.cents));
                                }}
                              />
                            </span>
                          ))}
                      </td>
                      <td
                        data-label="Differenz"
                        className={
                          row.differenceCents === null
                            ? undefined
                            : row.differenceCents === 0
                              ? 'is-ok'
                              : 'is-bad'
                        }
                      >
                        {row.kind === 'balance' && (
                          <output>
                            {invalid
                              ? 'Ungültig'
                              : money(row.differenceCents, row.differenceCents !== 0)}
                          </output>
                        )}
                      </td>
                      <td data-label="Geprüft">{checkedOn ? longDay(checkedOn) : '–'}</td>
                      <td>{action(row)}</td>
                    </tr>
                  );
                })}
              </tbody>
            ))}
          </table>
        )}
      </section>
      {checking && (
        <ReconcilePanel
          key={checking.id}
          account={checking}
          open
          initialBalance={texts[checking.id]}
          onClose={() => setChecking(null)}
        />
      )}
      {valuing && accounts.data && (
        <ValueTableDialog
          accounts={accounts.data.accounts}
          today={date}
          focusId={valuing.focusId}
          onClose={() => setValuing(null)}
        />
      )}
      <AccountFormDialog
        open={bulk !== null}
        onClose={() => setBulk(null)}
        title="Alle ohne Differenz abgleichen"
      >
        {bulk && (
          <div className="kform">
            <ul className="reconcile-all-list">
              {bulk.map((row) => (
                <li key={row.account.id}>
                  <span>{maskMoneyText(row.account.name)}</span>
                  <span>
                    {row.pendingIds.length > 0 &&
                      `${row.pendingIds.length} vorgemerkte bestätigen · `}
                    {nativeCurrency(row.bankCents!, row.account.currency)}
                  </span>
                </li>
              ))}
            </ul>
            <div className="panel-actions">
              <Button variant="primary" disabled={busy} onClick={() => run(bulk)}>
                {pluralAccounts(bulk.length)} abgleichen
              </Button>
              <Button variant="ghost" disabled={confirm.isPending} onClick={() => setBulk(null)}>
                Abbrechen
              </Button>
            </div>
          </div>
        )}
      </AccountFormDialog>
    </KontenFrame>
  );
}
