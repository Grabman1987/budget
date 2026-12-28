import { Button, Field, TextInput, maskMoneyText, useAmountPrivacy } from '@budget/ui';
import {
  cashValuation,
  cents,
  formatDecimal,
  isLargeDifference,
  isSettledDepot,
  parseAmount,
  todayInVienna,
} from '@budget/domain';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/http';
import { useBookingEditor } from '../heute/booking-editor';
import { previewReconciliation, reconcileAccount, type ReconcileRequest } from './api';
import { longDay, nativeCurrency, pluralBookings, shortDay, valuedCurrencyParts } from './format';
import { errorText } from './labels';
import { useLedgerWrites } from './mutations';
import { LEDGER_KEY, lookupsQuery } from './queries';
import {
  explainDifference,
  reconcileDifference,
  reconcileRowName,
  type Explanation,
} from './reconcile-model';
import { useReconciliationWarning } from './reconciliation-warning';
import { ErrorNote, LoadingNote } from './states';
import type { AccountRow, ReconcileResult } from './types';
import { AccountFormDialog } from './account-form-dialog';
import { CategoryCombobox } from './category-picker';
import { pickableCategories } from './capture-model';
import { defaultCorrectionCategoryLabel } from './reconcile-category';
import { UnitsCheck } from './units-check';
import './reconcile-panel.css';

/** Owner-triggered reconciliation in a form dialog. */
export function ReconcilePanel({
  account,
  open,
  onClose,
  initialBalance,
}: {
  account: AccountRow;
  open: boolean;
  onClose: () => void;
  /** What the owner already typed on "Alle Konten abgleichen"; never a retrieved balance. */
  initialBalance?: string | undefined;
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
      <ReconcileFlow account={account} onDone={onClose} initialBalance={initialBalance} />
    </AccountFormDialog>
  );
}

/** Why the single status change refuses a row; the owner releases it in the booking itself. */
const BLOCKED = 'In Prüfen bestätigt, zuerst freigeben';
const DEFAULT_NOTE = 'Differenz zum Bank-Saldo';

export function ReconcileFlow({
  account,
  onDone,
  initialDate,
  initialBalance = '',
  monthClose,
}: {
  account: AccountRow;
  onDone: () => void;
  initialDate?: string | undefined;
  initialBalance?: string | undefined;
  monthClose?: {
    asOf: string;
    confirm: (input: ReconcileRequest & { note?: string }) => Promise<{ result: ReconcileResult }>;
    onReload: () => void;
    onBusy: (busy: boolean) => void;
  };
}) {
  useAmountPrivacy();
  const qc = useQueryClient();
  const writes = useLedgerWrites();
  const editor = useBookingEditor();
  const lastCheck = useReconciliationWarning(account);
  // A dirty form retains the close revision captured when it was opened, never a silent refresh.
  const [closeContext] = useState(monthClose);
  const [staleClose, setStaleClose] = useState(false);
  useEffect(
    () => () => {
      closeContext?.onBusy(false);
    },
    [closeContext],
  );
  const [date, setDate] = useState(
    closeContext ? (initialDate ?? closeContext.asOf) : todayInVienna(),
  );
  const [text, setText] = useState(initialBalance);
  /** Pending bookings the owner took out; everything else up to the day is selected. */
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [adjusting, setAdjusting] = useState(false);
  const [note, setNote] = useState(DEFAULT_NOTE);
  const [categoryId, setCategoryId] = useState('');
  const [adjustDate, setAdjustDate] = useState<string | null>(null);
  const [unlock, setUnlock] = useState(false);
  /** The large difference that was confirmed; another amount needs a new confirmation. */
  const [largeConfirmed, setLargeConfirmed] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const adjustSection = useRef<HTMLElement>(null);
  useEffect(() => {
    if (adjusting) adjustSection.current?.focus();
  }, [adjusting]);

  const lookups = useQuery({ ...lookupsQuery(), enabled: !closeContext });
  const categories = pickableCategories(
    undefined,
    lookups.data && {
      ...lookups.data,
      categories: lookups.data.categories.filter((category) => category.hiddenAt == null),
    },
  );
  const parsed = parseAmount(text);
  const statement = parsed.ok && text.trim() !== '' ? parsed.cents : null;
  const preview = useQuery({
    queryKey: [...LEDGER_KEY, 'reconcile', account.id, date],
    queryFn: () => previewReconciliation(account.id, { date }),
    placeholderData: keepPreviousData,
  });
  const data = preview.data;
  const current =
    data?.date === date && !preview.isPlaceholderData && !preview.isFetching && !preview.isError;

  const pending = data?.pendingBookings ?? [];
  const selectable = pending.filter((row) => !row.blocked);
  const selected = selectable.filter((row) => !left.has(row.id));
  const { selectedCents, differenceCents } = reconcileDifference(
    data?.bookedBalanceCents ?? 0,
    selected,
    data ? statement : null,
  );
  const explanation =
    data && differenceCents !== null
      ? explainDifference({
          differenceCents,
          selected,
          left: pending.filter((row) => !selected.includes(row)),
          confirmed: data.confirmedBookings,
          duplicates: data.duplicates,
          lastCheck,
        })
      : null;

  const money = (amount: number, sign = false) => nativeCurrency(amount, account.currency, sign);
  const rate = data?.valuations?.booked;
  /** Native amount plus its EUR valuation at the day's rate for a foreign currency account. */
  const valued = (amount: number, sign = false) =>
    valuedCurrencyParts(
      amount,
      account.currency,
      rate?.rateMicro && rate.rateDate
        ? cashValuation(amount, account.currency, date, {
            date: rate.rateDate,
            rateMicro: rate.rateMicro,
            source: rate.rateSource ?? 'Kurs',
          })
        : null,
      sign && amount !== 0,
    );
  const describe = (row: { name: string; date: string; amountCents: number }) =>
    `${row.name} am ${shortDay(row.date)}, ${money(row.amountCents, true)}`;

  const bank = account.bankBalance;
  const bankDay = bank?.effectiveDate ?? null;
  const bankUsable =
    bank != null &&
    bank.amountCents !== null &&
    bankDay !== null &&
    (!bank.currency || bank.currency === account.currency);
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
  const large =
    differenceCents !== null && statement !== null && isLargeDifference(differenceCents, statement);
  const defaultCategoryLabel = defaultCorrectionCategoryLabel(account);
  const categoryLabel =
    categories.find((category) => category.id === categoryId)?.name ?? defaultCategoryLabel;

  const confirm = useMutation({
    onMutate: () => {
      closeContext?.onBusy(true);
    },
    mutationFn: (input: ReconcileRequest) =>
      closeContext ? closeContext.confirm(input) : reconcileAccount(account.id, input),
    onSettled: () => {
      closeContext?.onBusy(false);
      // Also after a refusal: the numbers on screen were outdated.
      void qc.invalidateQueries({ queryKey: LEDGER_KEY });
    },
    onSuccess: ({ result }) => {
      writes.offerUndo(
        result.adjustmentBookingId
          ? `Kontostand geprüft, Ausgleich ${money(result.differenceCents, true)} gebucht.`
          : `Kontostand geprüft: ${pluralBookings(result.reconciledCount)} festgeschrieben.`,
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
  const busy = confirm.isPending || writes.remove.isPending || staleClose || !current;
  const run = (extra: Partial<ReconcileRequest>) => {
    if (busy || statement === null) return;
    if (!closeContext && date !== todayInVienna()) {
      setDate(todayInVienna());
      setError('Der Tag hat gewechselt. Bitte den aktualisierten Vergleich erneut bestätigen.');
      return;
    }
    setError(null);
    confirm.mutate({
      date,
      statementBalanceCents: statement,
      ...(selected.length ? { confirmBookingIds: selected.map((row) => row.id) } : {}),
      ...extra,
    });
  };
  const bookOff = () => {
    const memo = note.trim();
    run({
      adjust: true,
      expectedAdjustmentCents: -differenceCents!,
      ...(large ? { confirmLargeDifference: true } : {}),
      ...(!closeContext && categoryId ? { categoryId } : {}),
      ...(adjustDate === null ? {} : { adjustDate }),
      ...(locked ? { unlockReconciled: true } : {}),
      ...(memo && memo !== DEFAULT_NOTE ? { note: memo } : {}),
    });
  };
  const removeDuplicate = (id: string) => {
    // The month close has one immutable revision: removing and locking are one step there.
    if (closeContext) return run({ removeBookingIds: [id] });
    setError(null);
    writes.remove.mutate(
      { id },
      {
        onError: (e) => setError(errorText(e)),
        onSettled: () => void qc.invalidateQueries({ queryKey: LEDGER_KEY }),
      },
    );
  };
  const toggle = (ids: readonly string[], on: boolean) => {
    const next = new Set(left);
    for (const id of ids)
      if (on) next.delete(id);
      else next.add(id);
    setLeft(next);
  };

  return (
    <div className="kform kreconcile">
      {closeContext ? (
        <Field label="Stichtag">
          {({ id }) => <TextInput id={id} type="date" disabled value={date} onChange={() => {}} />}
        </Field>
      ) : (
        <p className="kmeta">Stichtag: heute, {longDay(date)}</p>
      )}
      {account.currency !== 'EUR' && (
        <p className="kmeta">
          Prüfung und Ausgleich in {account.currency}; EUR ist eine Bewertung zum Stichtag.
        </p>
      )}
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
              autoComplete="off"
              aria-describedby={describedBy}
              aria-invalid={invalid}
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
      {(account.type === 'credit_card' || account.type === 'loan') && (
        <p className="amount-hint">Schuld als Minus eingeben</p>
      )}
      {bankUsable && (
        <Button
          variant="ghost"
          disabled={confirm.isPending || Boolean(closeContext && bankDay !== closeContext.asOf)}
          onClick={() => setText(formatDecimal(cents(bank.amountCents!)))}
        >
          Bankstand vom {longDay(bankDay)} übernehmen: {money(bank.amountCents!)}
        </Button>
      )}
      {preview.isPending && <LoadingNote what="Vergleich" />}
      {preview.isError && (
        <ErrorNote what="Vergleich" error={preview.error} onRetry={() => void preview.refetch()} />
      )}
      {data && !preview.isError && (
        <>
          <div aria-live="polite" data-testid="reconcile-difference">
            <p
              className={`reconcile-difference${differenceCents === null ? '' : differenceCents === 0 ? ' is-ok' : ' is-bad'}`}
            >
              <span>Differenz</span>
              <strong>
                {differenceCents === null
                  ? '–'
                  : differenceCents === 0
                    ? `${valued(0).amount} · stimmt überein`
                    : valued(differenceCents, true).amount}
              </strong>
            </p>
            <p className="kmeta">
              App bestätigt {valued(data.bookedBalanceCents).amount} · ausgewählt{' '}
              {valued(selectedCents, true).amount}
              {statement !== null && ` · Bank ${valued(statement).amount}`}
              {valued(0).rate && ` · ${valued(0).rate}`}
            </p>
          </div>
          {pending.length + data.duplicates.length > 0 && (
            <table className="reconcile-rows">
              <caption className="sr-only">Vorgemerkte und mögliche doppelte Buchungen</caption>
              <thead>
                <tr>
                  <th scope="col">
                    {selectable.length > 0 && (
                      <label className="reconcile-check">
                        <input
                          type="checkbox"
                          aria-label="Alle vorgemerkten auswählen"
                          checked={selected.length === selectable.length}
                          ref={(box) => {
                            if (box)
                              box.indeterminate =
                                selected.length > 0 && selected.length < selectable.length;
                          }}
                          onChange={(event) =>
                            toggle(
                              selectable.map((row) => row.id),
                              event.target.checked,
                            )
                          }
                        />
                      </label>
                    )}
                  </th>
                  <th scope="col">Datum</th>
                  <th scope="col">Name</th>
                  <th scope="col">Status</th>
                  <th scope="col">Betrag</th>
                  <th scope="col">
                    <span className="sr-only">Aktion</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {pending.map((row) => {
                  const name = maskMoneyText(reconcileRowName(row));
                  return (
                    <tr key={row.id} data-testid={`reconcile-row-${row.id}`}>
                      <td>
                        <label className="reconcile-check">
                          <input
                            type="checkbox"
                            aria-label={`${name} am ${shortDay(row.date)}, ${money(row.amountCents, true)}`}
                            disabled={Boolean(row.blocked) || confirm.isPending}
                            checked={!row.blocked && !left.has(row.id)}
                            onChange={(event) => toggle([row.id], event.target.checked)}
                          />
                        </label>
                      </td>
                      <td>{shortDay(row.date)}</td>
                      <td title={name}>
                        <span className="reconcile-name">{name}</span>
                        {row.blocked && <small>{BLOCKED}</small>}
                      </td>
                      <td>{row.blocked ? BLOCKED : 'Vorgemerkt'}</td>
                      <td>{money(row.amountCents)}</td>
                      <td>
                        {!closeContext && (
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`Bearbeiten: ${name}`}
                            title="Bearbeiten"
                            onClick={() => editor.open(row.id)}
                          >
                            <Pencil size={16} strokeWidth={1.75} aria-hidden="true" />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {data.duplicates.map((row) => {
                  const name = maskMoneyText(row.payeeName ?? 'Ohne Empfänger');
                  const label = closeContext
                    ? 'Doppelte Buchung entfernen und festschreiben'
                    : 'Doppelte Buchung entfernen';
                  return (
                    <tr key={row.removeId} data-testid={`reconcile-duplicate-${row.removeId}`}>
                      <td />
                      <td>{shortDay(row.date)}</td>
                      <td title={name}>
                        <span className="reconcile-name">{name}</span>
                        <small>Doppelt?</small>
                      </td>
                      <td>Doppelt?</td>
                      <td>{money(row.amountCents)}</td>
                      <td>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`${label}: ${name}`}
                          title={label}
                          disabled={
                            busy || (Boolean(closeContext) && differenceCents !== row.amountCents)
                          }
                          onClick={() => removeDuplicate(row.removeId)}
                        >
                          <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {editor.panel}
          <div aria-live="polite">
            {explanation && (
              <p className="kdiff is-bad" data-testid="reconcile-explanation">
                <TriangleAlert
                  className="icon icon-sm"
                  size={16}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>{explanationText(explanation, describe)}</span>
              </p>
            )}
          </div>
          <div className="panel-actions">
            <Button
              variant="primary"
              disabled={busy || differenceCents !== 0}
              onClick={() => run({})}
            >
              Abgleichen
            </Button>
            {differenceCents !== null && differenceCents !== 0 && !adjusting && (
              <Button variant="ghost" disabled={busy} onClick={() => setAdjusting(true)}>
                Differenz ausbuchen …
              </Button>
            )}
          </div>
          {adjusting && differenceCents !== null && differenceCents !== 0 && (
            <section
              ref={adjustSection}
              tabIndex={-1}
              className="kform reconcile-adjust"
              aria-label="Differenz ausbuchen"
            >
              {!closeContext && (
                <CategoryCombobox
                  label="Kategorie für den Ausgleich"
                  categories={categories}
                  leading={[{ id: '__none', label: defaultCategoryLabel, group: 'Einnahmen' }]}
                  selectedName={categoryLabel}
                  onSelect={(id) => setCategoryId(id === '__none' ? '' : id)}
                />
              )}
              <Field label="Notiz">
                {({ id }) => (
                  <TextInput
                    id={id}
                    value={note}
                    maxLength={500}
                    disabled={confirm.isPending}
                    onChange={(event) => setNote(event.target.value)}
                  />
                )}
              </Field>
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
              <p data-testid="reconcile-adjustment">
                Neue Buchung:{' '}
                {adjustmentValid && (
                  <>
                    {longDay(adjustmentDay)} · Korrektur Kontoprüfung · {categoryLabel} ·{' '}
                    <strong>{money(-differenceCents, true)}</strong>
                  </>
                )}
              </p>
              {large && (
                <>
                  <p className="field-error" role="alert">
                    Große Differenz: Prüfe zuerst, ob eine Buchung fehlt oder falsch ist.
                  </p>
                  <label className="assignment-check">
                    <input
                      type="checkbox"
                      checked={largeConfirmed === differenceCents}
                      onChange={(e) => setLargeConfirmed(e.target.checked ? differenceCents : null)}
                    />{' '}
                    {money(-differenceCents, true)} trotzdem ausbuchen
                  </label>
                </>
              )}
              <div className="panel-actions">
                <Button
                  variant="primary"
                  disabled={
                    busy ||
                    !adjustmentValid ||
                    (locked && !unlock) ||
                    (large && largeConfirmed !== differenceCents)
                  }
                  onClick={bookOff}
                >
                  Ausbuchen und abgleichen
                </Button>
                <Button
                  variant="ghost"
                  disabled={confirm.isPending}
                  onClick={() => setAdjusting(false)}
                >
                  Nicht ausbuchen
                </Button>
              </div>
            </section>
          )}
        </>
      )}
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

/** One line that names what could explain the difference; the owner decides what to do with it. */
function explanationText(
  explanation: Explanation,
  describe: (row: { name: string; date: string; amountCents: number }) => string,
): string {
  if (explanation.kind === 'none') return 'Keine einzelne Buchung erklärt diese Differenz.';
  if (explanation.kind === 'last-check') return maskMoneyText(explanation.text);
  const named =
    explanation.kind === 'duplicate'
      ? explanation.rows.map((row) => ({ ...row, name: row.payeeName ?? 'Ohne Empfänger' }))
      : explanation.rows.map((row) => ({ ...row, name: reconcileRowName(row) }));
  const rows = named
    .slice(0, 3)
    .map((row) => describe({ ...row, name: maskMoneyText(row.name) }))
    .join('; ');
  const several = named.length > 1 ? `Mehrere Buchungen passen: ` : '';
  const list = `${several}${rows}${named.length > 3 ? ' …' : ''}`;
  switch (explanation.kind) {
    case 'selected':
      return `${list}. Ausgewählt, bei der Bank vielleicht noch nicht gebucht.`;
    case 'left':
      return `${list}. Nicht ausgewählt, bei der Bank vielleicht schon gebucht.`;
    case 'duplicate':
      return `Vielleicht doppelt erfasst: ${list}.`;
    case 'confirmed':
      return `${list}. In der App bestätigt, bei der Bank vielleicht nicht gebucht.`;
    case 'sign':
      return `Vielleicht mit falschem Vorzeichen erfasst: ${list}.`;
  }
}
