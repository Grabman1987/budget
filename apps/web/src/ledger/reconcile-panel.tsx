import { useAmountPrivacy, AmountInput, Button, Field, TextInput, maskMoneyText } from '@budget/ui';
import { cents, formatDecimal, isSettledDepot, parseAmount, todayInVienna } from '@budget/domain';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TriangleAlert, CircleCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ApiError } from '../api/http';
import {
  patchBooking,
  previewReconciliation,
  reconcileAccount,
  type ReconcileRequest,
} from './api';
import { nativeCurrency, pluralBookings, valuedCurrency, longDay, shortDay } from './format';
import { errorText } from './labels';
import { useLedgerWrites } from './mutations';
import { LEDGER_KEY, lookupsQuery } from './queries';
import { candidatesOf, findingOf } from './reconcile-model';
import { ErrorNote, LoadingNote } from './states';
import type { AccountRow, ReconcileResult } from './types';
import { AccountFormDialog } from './account-form-dialog';
import { CategoryCombobox } from './category-picker';
import { pickableCategories } from './capture-model';
import { defaultCorrectionCategoryLabel } from './reconcile-category';
import { lockKnownBankBalance } from './bank-balance';
import { UnitsCheck } from './units-check';
import './reconcile-panel.css';

/** Value that follows `value` after a pause (the preview is asked for when typing stops). */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** Owner-triggered reconciliation in a form dialog. */
export function ReconcilePanel({
  account,
  open,
  onClose,
}: {
  account: AccountRow;
  open: boolean;
  onClose: () => void;
}) {
  useAmountPrivacy();
  if (isSettledDepot(account))
    return (
      <AccountFormDialog open={open} onClose={onClose} title={`Bestände prüfen · ${account.name}`}>
        <UnitsCheck account={account} onDone={onClose} />
      </AccountFormDialog>
    );
  return (
    <AccountFormDialog open={open} onClose={onClose} title={`Kontostand prüfen · ${account.name}`}>
      <ReconcileFlow account={account} onDone={onClose} />
    </AccountFormDialog>
  );
}

export function ReconcileFlow({
  account,
  onDone,
  initialDate,
  monthClose,
}: {
  account: AccountRow;
  onDone: () => void;
  initialDate?: string | undefined;
  monthClose?: {
    asOf: string;
    confirm: (input: ReconcileRequest & { note?: string }) => Promise<{ result: ReconcileResult }>;
    onReload: () => void;
    onBusy: (busy: boolean) => void;
  };
}) {
  const hidden = useAmountPrivacy();
  const qc = useQueryClient();
  const writes = useLedgerWrites();
  const [confirming, setConfirming] = useState(false);
  const [confirmedNote, setConfirmedNote] = useState('');
  const today = todayInVienna();
  // A dirty form retains the close revision captured when it was opened, never a silent refresh.
  const [closeContext] = useState(monthClose);
  const [reason, setReason] = useState('');
  const [staleClose, setStaleClose] = useState(false);
  useEffect(
    () => () => {
      closeContext?.onBusy(false);
    },
    [closeContext],
  );
  const [date, setDate] = useState(closeContext ? (initialDate ?? closeContext.asOf) : today);
  // Only the normal today check may suggest the already loaded booked balance. A historical
  // check or month close needs its own statement value; pending money is never suggested.
  const [suggestedBalance] = useState(() =>
    !closeContext && initialDate === undefined && Number.isSafeInteger(account.clearedCents)
      ? account.clearedCents
      : null,
  );
  const [text, setText] = useState(() => {
    const bank = account.bankBalance;
    return bank?.effectiveDate === date &&
      bank.amountCents !== null &&
      (!bank.currency || bank.currency === account.currency)
      ? formatDecimal(cents(bank.amountCents))
      : '';
  });
  const [categoryId, setCategoryId] = useState('');
  const lookups = useQuery({ ...lookupsQuery(), enabled: !closeContext });
  const categories = pickableCategories(
    undefined,
    lookups.data && {
      ...lookups.data,
      categories: lookups.data.categories.filter((category) => category.hiddenAt == null),
    },
  );
  const [adjustDate, setAdjustDate] = useState<string | null>(null);
  const [unlock, setUnlock] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bank = account.bankBalance;
  const bankDate = bank?.effectiveDate ?? null;
  const adjustmentDay = adjustDate ?? date;
  const adjustmentValid =
    /^\d{4}-\d{2}-\d{2}$/.test(adjustmentDay) &&
    Number.isFinite(Date.parse(`${adjustmentDay}T00:00:00Z`)) &&
    new Date(`${adjustmentDay}T00:00:00Z`).toISOString().startsWith(adjustmentDay) &&
    adjustmentDay >= account.openingDate &&
    adjustmentDay <= date;
  // An explicitly back-dated Ausgleich on or before the last check changes a period the bank
  // already confirmed. The default (the check day itself) is never asked, as on the server.
  const locked =
    adjustDate !== null &&
    adjustmentValid &&
    account.lastReconciledOn != null &&
    adjustmentDay <= account.lastReconciledOn;

  const parsed = parseAmount(text);
  const statement = parsed.ok && text.trim() !== '' ? parsed.cents : null;
  const useBankLock =
    !closeContext && bank?.canLock && bankDate === date && statement === bank.amountCents;
  const asked = useDebounced({ date, statement }, 300);
  // The bank balance of a day that has not happened yet does not exist: check up to today.
  const future = date > today;
  const ready =
    asked.statement !== null && /^\d{4}-\d{2}-\d{2}$/.test(asked.date) && asked.date <= today;

  const preview = useQuery({
    queryKey: [...LEDGER_KEY, 'reconcile', account.id, asked.date, asked.statement],
    queryFn: () =>
      previewReconciliation(account.id, {
        date: asked.date,
        statementBalanceCents: asked.statement as number,
      }),
    enabled: ready,
    placeholderData: keepPreviousData,
  });
  const data = preview.data;
  const candidates = data ? candidatesOf(data) : [];
  const candidateScope = JSON.stringify([account.id, date, statement, data]);
  const [review, setReview] = useState<{ scope: string; ignored: string[] }>({
    scope: '',
    ignored: [],
  });
  if (review.scope !== candidateScope) setReview({ scope: candidateScope, ignored: [] });
  const ignored = review.scope === candidateScope ? review.ignored : [];
  const candidateBusy = writes.remove.isPending || writes.bulk.isPending;
  const unresolvedCandidates = candidates.some((row) => !ignored.includes(row.key));
  // Like a bank statement check elsewhere: everything the bank shows up to the day is confirmed in
  // one step; what then remains is the one real difference.
  const openPending = candidates.filter(
    (row) => row.kind === 'pending' && !ignored.includes(row.key),
  );
  const openPendingIds = openPending.flatMap((row) => row.bookingIds);
  // Only what the button confirms counts: an ignored pending booking stays part of the difference.
  const withPendingDifference = data
    ? data.statementBalanceCents -
      data.bookedBalanceCents -
      openPending.reduce((sum, row) => sum + row.amountCents, 0)
    : 0;
  const canCorrect = !unresolvedCandidates && !candidateBusy;
  const money = (amount: number, sign = false) => nativeCurrency(amount, account.currency, sign);
  const finding = data ? findingOf(data) : null;
  const defaultCategoryLabel = defaultCorrectionCategoryLabel(account);
  const categoryLabel =
    categories.find((category) => category.id === categoryId)?.name ?? defaultCategoryLabel;
  // The panel shows the answer for what is typed now, not for the previous input.
  const current =
    ready &&
    asked.statement === statement &&
    asked.date === date &&
    data?.date === date &&
    data.statementBalanceCents === statement &&
    !preview.isPlaceholderData &&
    !preview.isFetching &&
    !preview.isError;

  const confirm = useMutation({
    onMutate: () => {
      closeContext?.onBusy(true);
    },
    mutationFn: (extra: Partial<ReconcileRequest>) => {
      const input = {
        date: asked.date,
        statementBalanceCents: asked.statement as number,
        ...extra,
        ...(extra.adjust && reason.trim() ? { note: reason.trim() } : {}),
      };
      if (closeContext) return closeContext.confirm(input);
      if (useBankLock && Object.keys(extra).length === 0)
        return lockKnownBankBalance(account.id).then((result) => ({ result }));
      return reconcileAccount(account.id, input);
    },
    onSettled: () => {
      closeContext?.onBusy(false);
    },
    onSuccess: ({ result }) => {
      void qc.invalidateQueries({ queryKey: LEDGER_KEY });
      writes.offerUndo(
        result.adjustmentBookingId
          ? `Kontostand geprüft, Ausgleich ${money(result.differenceCents, true)} gebucht.`
          : `Kontostand geprüft: ${result.reconciledCount} Buchungen festgeschrieben.`,
        result.groupId,
      );
      onDone();
    },
    onError: (e) => {
      if (
        closeContext &&
        e instanceof ApiError &&
        (e.code === 'stale_close' || e.code === 'close_account_unavailable')
      )
        setStaleClose(true);
      setError(errorText(e));
    },
  });
  const run = (extra: Partial<ReconcileRequest>) => {
    if (closeContext && (confirm.isPending || staleClose)) return;
    if (!current || confirm.isPending) return;
    if (!closeContext && date !== todayInVienna()) {
      setDate(todayInVienna());
      setError('Der Tag hat gewechselt. Bitte den aktualisierten Vergleich erneut bestätigen.');
      return;
    }
    setError(null);
    confirm.mutate(extra);
  };
  const dropDuplicate = (id: string) => {
    if (closeContext) {
      run({ removeBookingIds: [id] });
      return;
    }
    setError(null);
    writes.remove.mutate(
      { id },
      {
        onError: (e) => setError(errorText(e)),
        onSettled: () => void qc.invalidateQueries({ queryKey: LEDGER_KEY }),
      },
    );
  };
  // #1204: confirm row by row through the same single-booking write as the register's status
  // change. The bulk route applies a stricter ownership policy (bank-linked, scheduled or
  // transfer rows are skipped), which made "Bestätigen" fail on exactly the suggested bookings.
  const confirmPending = async (ids: string[]) => {
    if (confirming) return;
    setError(null);
    setConfirmedNote('');
    setConfirming(true);
    closeContext?.onBusy(true);
    const changed: string[] = [];
    const failures: string[] = [];
    let lastGroup = '';
    for (const id of ids) {
      try {
        lastGroup = (await patchBooking(id, { status: 'confirmed' })).groupId;
        changed.push(id);
      } catch (e) {
        failures.push(`Buchung ${id.slice(0, 8)}: ${errorText(e, '')}`.trim());
      }
    }
    if (changed.length) {
      const text = `${pluralBookings(changed.length)} bestätigt.`;
      if (changed.length === 1) writes.offerUndo(text, lastGroup);
      else setConfirmedNote(text);
      // The month-close token is intentionally immutable after a separate canonical write.
      if (closeContext) setStaleClose(true);
    }
    if (failures.length)
      setError(
        `${changed.length} von ${ids.length} Buchungen bestätigt. Nicht geändert: ${failures.join('; ')}`,
      );
    closeContext?.onBusy(false);
    setConfirming(false);
    void qc.invalidateQueries({ queryKey: LEDGER_KEY });
  };

  return (
    <div className="kform kreconcile">
      <p className="text-muted">
        Vergleicht den gebuchten App-Saldo mit dem Saldo laut Bank. Stimmt beides überein, werden
        die bestätigten Buchungen als geprüft festgeschrieben. Vorgemerkte Buchungen zählen erst,
        wenn du sie bestätigst – einzeln oder alle bis zum Stichtag in einem Schritt.
      </p>
      {!closeContext && <p className="kmeta">Stichtag: heute, {longDay(date)}.</p>}
      {bank && bank.amountCents !== null && bankDate === date && (
        <p className="kmeta">Bankstand vom {longDay(bankDate)}.</p>
      )}
      {bank && bank.amountCents !== null && bankDate && (
        <Button
          variant="ghost"
          disabled={confirm.isPending || Boolean(closeContext && bankDate !== closeContext.asOf)}
          onClick={() => {
            if (closeContext) setDate(bankDate);
            setText(formatDecimal(cents(bank.amountCents!)));
          }}
        >
          Bankstand übernehmen ({money(bank.amountCents)} vom {longDay(bankDate)})
        </Button>
      )}
      {closeContext && (
        <Field label="Stichtag">
          {({ id }) => (
            <TextInput
              id={id}
              type="date"
              disabled={Boolean(closeContext)}
              min={account.openingDate}
              max={today}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          )}
        </Field>
      )}
      {confirmedNote && (
        <p className="kmeta" role="status">
          {confirmedNote}
        </p>
      )}
      {future && (
        <p className="field-error" role="alert">
          Der Stichtag liegt in der Zukunft. Geprüft wird höchstens bis heute.
        </p>
      )}
      <p className="kmeta">
        Prüfung und Ausgleich in {account.currency}; EUR ist eine Bewertung zum Stichtag.
      </p>
      {closeContext ? (
        <AmountInput
          label={`${account.type === 'brokerage' || account.type === 'crypto' ? 'Bargeld-Saldo (ohne Wertpapiere)' : 'Saldo laut Bank'}${account.currency === 'EUR' ? '' : ` · ${account.currency}`}`}
          currency={account.currency}
          showOperators={false}
          value={text}
          onChange={setText}
        />
      ) : (
        <Field
          label={`${account.type === 'brokerage' || account.type === 'crypto' ? 'Bargeld-Saldo (ohne Wertpapiere)' : 'Saldo laut Bank'}${account.currency === 'EUR' ? '' : ` · ${account.currency}`}`}
          error={
            text.trim() !== '' && !parsed.ok ? 'Bitte einen gültigen Betrag eingeben.' : undefined
          }
        >
          {({ id, describedBy, invalid }) => (
            <div className="reconcile-balance">
              <TextInput
                id={id}
                money
                inputMode="decimal"
                aria-describedby={describedBy}
                aria-invalid={invalid}
                placeholder={
                  hidden || suggestedBalance === null
                    ? undefined
                    : formatDecimal(cents(suggestedBalance))
                }
                value={text}
                onChange={(event) => setText(event.target.value)}
                onBlur={() => {
                  if (statement !== null) setText(formatDecimal(statement));
                }}
              />
              <span className="amount-cur" aria-hidden="true">
                {account.currency === 'EUR' ? '€' : account.currency}
              </span>
            </div>
          )}
        </Field>
      )}
      {(account.type === 'credit_card' || account.type === 'loan') && (
        <p className="amount-hint">Schuld als Minus eingeben</p>
      )}
      {data && current && (
        <dl className="kv-list">
          <div>
            <dt>App-Saldo gebucht</dt>
            <dd>
              {valuedCurrency(data.bookedBalanceCents, account.currency, data.valuations?.booked)}
            </dd>
          </div>
          <div>
            <dt>vorgemerkt, nicht gezählt</dt>
            <dd>
              {valuedCurrency(data.pendingCents, account.currency, data.valuations?.pending, true)}
            </dd>
          </div>
          {data.pendingCents !== 0 && (
            <div>
              <dt>App-Saldo mit Vorgemerkten</dt>
              <dd>{money(data.bookedBalanceCents + data.pendingCents)}</dd>
            </div>
          )}
          <div>
            <dt>Saldo laut Bank</dt>
            <dd>
              {valuedCurrency(
                data.statementBalanceCents,
                account.currency,
                data.valuations?.statement,
              )}
            </dd>
          </div>
          <div>
            <dt>Differenz</dt>
            <dd>
              {valuedCurrency(
                data.differenceCents,
                account.currency,
                data.valuations?.difference,
                true,
              )}
            </dd>
          </div>
        </dl>
      )}
      <div aria-live="polite">
        {ready && preview.isPending && <LoadingNote what="Vergleich" />}
        {preview.isError && (
          <ErrorNote
            what="Vergleich"
            error={preview.error}
            onRetry={() => void preview.refetch()}
          />
        )}
        {data && current && finding?.kind === 'ok' && (
          <>
            <p className="kdiff is-ok">
              <CircleCheck
                className="icon icon-sm"
                size={16}
                strokeWidth={1.75}
                aria-hidden="true"
              />
              Differenz {money(0)} · stimmt überein
            </p>
            <div className="panel-actions">
              <Button
                variant="primary"
                disabled={confirm.isPending || candidateBusy || staleClose}
                onClick={() => run({})}
              >
                {useBankLock ? 'Abgleich sperren bis heute' : 'Kontostand stimmt'}
              </Button>
            </div>
          </>
        )}
        {data && current && finding && finding.kind !== 'ok' && (
          <>
            <p className="kdiff is-bad">
              <TriangleAlert
                className="icon icon-sm"
                size={16}
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>
                {finding.kind === 'duplicate' && (
                  <>
                    <strong>Doppelt:</strong> {finding.candidate.payeeName ?? 'Buchung'}{' '}
                    {valuedCurrency(
                      finding.candidate.amountCents,
                      account.currency,
                      finding.candidate.valuation,
                    )}{' '}
                    am {shortDay(finding.candidate.date)} steht zweimal in der App, die Bank kennt
                    sie einmal. Differenz {money(data.differenceCents, true)}.
                  </>
                )}
                {finding.kind === 'pending' && (
                  <>
                    <strong>Fehlt:</strong>{' '}
                    {finding.bookingIds.length === 1
                      ? 'Eine vorgemerkte Buchung'
                      : `${finding.bookingIds.length} vorgemerkte Buchungen`}{' '}
                    ({money(finding.sumCents, true)}) hat die Bank schon gebucht. Bestätige sie,
                    dann geht die Rechnung auf.
                  </>
                )}
                {finding.kind === 'missing' && canCorrect && (
                  <>
                    <strong>
                      Es fehlt {finding.type === 'expense' ? 'eine Ausgabe' : 'eine Einnahme'}
                    </strong>{' '}
                    über {money(finding.amountCents)}: Die Bank meldet{' '}
                    {money(Math.abs(data.differenceCents))}{' '}
                    {data.differenceCents < 0 ? 'weniger' : 'mehr'} als die App. Keine doppelte
                    Buchung passt zu diesem Betrag.
                  </>
                )}
                {finding.kind === 'other' && canCorrect && (
                  <>
                    <strong>Differenz {money(data.differenceCents, true)}.</strong> Keine Buchung
                    erklärt sie.
                  </>
                )}
                {!canCorrect && (finding.kind === 'missing' || finding.kind === 'other') && (
                  <strong>
                    Differenz {money(data.differenceCents, true)}. Zuerst Kandidaten prüfen.
                  </strong>
                )}
              </span>
            </p>
            {candidates.length > 0 && (
              <section className="kform" aria-label="Kandidaten zuerst prüfen">
                <h3>Kandidaten zuerst prüfen</h3>
                <p>
                  Prüfe unbestätigte und möglicherweise doppelte Buchungen. Erst nach deiner Auswahl
                  wird ein verbleibender Unterschied als Ausgleich angeboten.
                </p>
                {openPending.length > 1 && (
                  <div className="panel-actions reconcile-confirm-all">
                    <Button
                      variant="primary"
                      disabled={
                        !current || candidateBusy || confirm.isPending || confirming || staleClose
                      }
                      onClick={() => void confirmPending(openPendingIds)}
                    >
                      Alle {openPendingIds.length} vorgemerkten bis {longDay(date)} bestätigen
                    </Button>
                    <span>
                      {withPendingDifference === 0
                        ? 'Danach stimmt der Saldo überein.'
                        : `Danach bleibt eine Differenz von ${money(withPendingDifference, true)}.`}
                    </span>
                  </div>
                )}
                {candidates.map((row, index) => (
                  <section
                    className="kform"
                    key={row.key}
                    data-testid={`candidate-${row.key}`}
                    aria-label={`Kandidat ${index + 1}`}
                  >
                    <p>
                      <strong>
                        {row.kind === 'duplicate'
                          ? 'Mögliche doppelte Buchung'
                          : 'Vorgemerkte Buchung'}
                      </strong>{' '}
                      · {maskMoneyText(row.payeeName ?? 'Ohne Empfänger')}
                      {row.date && <> · {shortDay(row.date)}</>} ·{' '}
                      {valuedCurrency(row.amountCents, account.currency, row.valuation, true)}
                    </p>
                    <div className="panel-actions">
                      {ignored.includes(row.key) ? (
                        <Button
                          variant="ghost"
                          disabled={candidateBusy || confirm.isPending}
                          onClick={() =>
                            setReview({
                              scope: candidateScope,
                              ignored: ignored.filter((key) => key !== row.key),
                            })
                          }
                        >
                          Ignorieren rückgängig
                        </Button>
                      ) : (
                        <>
                          <Button
                            variant="primary"
                            disabled={
                              candidateBusy || confirm.isPending || confirming || staleClose
                            }
                            onClick={() =>
                              row.kind === 'duplicate'
                                ? dropDuplicate(row.bookingIds[0]!)
                                : void confirmPending(row.bookingIds)
                            }
                          >
                            {row.kind === 'duplicate'
                              ? closeContext
                                ? 'Doppelte Buchung entfernen und festschreiben'
                                : 'Doppelte Buchung entfernen'
                              : 'Bestätigen'}
                          </Button>
                          <Button
                            variant="ghost"
                            disabled={candidateBusy || confirm.isPending}
                            onClick={() =>
                              setReview({ scope: candidateScope, ignored: [...ignored, row.key] })
                            }
                          >
                            Ignorieren
                          </Button>
                        </>
                      )}
                    </div>
                  </section>
                ))}
              </section>
            )}
            {canCorrect && (
              <>
                <div className="kform">
                  <details className="reconcile-adjustment-date">
                    <summary>Mehr</summary>
                    <Field label="Grund für den Ausgleich">
                      {({ id }) => (
                        <TextInput
                          id={id}
                          value={reason}
                          maxLength={500}
                          disabled={confirm.isPending}
                          onChange={(event) => setReason(event.target.value)}
                        />
                      )}
                    </Field>
                    <p className="kmeta">Der Grund ist optional.</p>
                    <Field label="Ausgleichsdatum">
                      {({ id }) => (
                        <TextInput
                          id={id}
                          type="date"
                          min={account.openingDate}
                          max={date}
                          value={adjustmentDay}
                          onChange={(e) => setAdjustDate(e.target.value)}
                        />
                      )}
                    </Field>
                  </details>
                  {!adjustmentValid && (
                    <p className="field-error" role="alert">
                      Das Ausgleichsdatum muss zwischen Kontoeröffnung und Stichtag liegen.
                    </p>
                  )}
                  {locked && (
                    <>
                      <p className="field-error" role="alert">
                        Dieses Datum liegt in einem bereits geprüften Zeitraum (bis{' '}
                        {longDay(account.lastReconciledOn!)}). Der Ausgleich ändert diesen Zeitraum.
                      </p>
                      <label className="assignment-check">
                        <input
                          type="checkbox"
                          checked={unlock}
                          onChange={(e) => setUnlock(e.target.checked)}
                        />{' '}
                        Geprüften Zeitraum trotzdem ändern
                      </label>
                    </>
                  )}
                  {!closeContext && (
                    <CategoryCombobox
                      label="Kategorie für den Ausgleich"
                      categories={categories}
                      leading={[{ id: '__none', label: defaultCategoryLabel, group: 'Einnahmen' }]}
                      selectedName={categoryLabel}
                      onSelect={(id) => setCategoryId(id === '__none' ? '' : id)}
                    />
                  )}
                  <p className="text-muted">
                    Eine echte Buchung über {money(data.differenceCents, true)} wird am{' '}
                    {longDay(adjustmentDay)} mit {categoryLabel} erstellt und festgeschrieben.
                  </p>
                </div>
                <div className="panel-actions reconcile-adjustment-actions">
                  <span>Differenz {money(data.differenceCents, true)}</span>
                  <Button
                    variant="primary"
                    disabled={
                      confirm.isPending || staleClose || !adjustmentValid || (locked && !unlock)
                    }
                    onClick={() =>
                      run({
                        adjust: true,
                        ...(!closeContext && categoryId ? { categoryId } : {}),
                        ...(adjustDate === null ? {} : { adjustDate }),
                        ...(locked ? { unlockReconciled: true } : {}),
                      })
                    }
                  >
                    Ausgleich buchen und abschließen
                  </Button>
                </div>
              </>
            )}
          </>
        )}
      </div>
      {staleClose && closeContext && (
        <Button variant="ghost" disabled={confirm.isPending} onClick={closeContext.onReload}>
          Prüfung schließen und Abschluss neu laden
        </Button>
      )}
      {error && (
        <p className="field-error" role="alert">
          {maskMoneyText(error)}
        </p>
      )}
      <p className="text-muted">
        {account.lastReconciledOn
          ? `Zuletzt geprüft am ${longDay(account.lastReconciledOn)}.`
          : 'Dieses Konto wurde noch nie geprüft.'}
      </p>
    </div>
  );
}
