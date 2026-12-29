import {
  useAmountPrivacy,
  Button,
  FormDialog,
  Field,
  Select,
  TextInput,
  useToast,
  maskMoneyText,
} from '@budget/ui';
import {
  formatDecimal,
  parseAmount,
  type Cents,
  type TradeConfirmationIntake,
} from '@budget/domain';
import { confirmSavings, type SavingsExecutionProposal } from './savings-api';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useBlocker } from '@tanstack/react-router';
import { ApiError } from '../api/http';
import { undoGroup } from '../ledger/api';
import { longDay } from '../ledger/format';
import { errorText } from '../ledger/labels';
import { accountsQuery, LEDGER_KEY, lookupsQuery } from '../ledger/queries';
import { ErrorNote, LoadingNote } from '../ledger/states';
import type { AccountRow } from '../ledger/types';
import { instrumentsQuery, type SecurityRecord } from './portfolio-api';
import { removeTrade, saveTrade, sourceMoney, tradeQuery, type TradeRow } from './trade-api';
import {
  applyTradePrefill,
  depotCovers,
  hasUnits,
  hasDeductions,
  TRADE_LABELS,
  tradeDraft,
  validateTrade,
  type TradeDraft,
  type TradeErrors,
} from './trade-draft';

export function TradePanel({
  id,
  securityId,
  proposal,
  prefill,
  prefillNote,
  initial,
  onClose,
  onSaved,
}: {
  id: string;
  securityId?: string | undefined;
  proposal?: SavingsExecutionProposal | undefined;
  /** Values read from an uploaded broker trade confirmation; saved only on confirmation. */
  prefill?: TradeConfirmationIntake | undefined;
  /** Extra line under the prefill note, e.g. why no savings plan was linked. */
  prefillNote?: string | undefined;
  /** Values a new trade starts with, e.g. from the depot check or an expected distribution. */
  initial?: Partial<TradeDraft> | undefined;
  onClose: () => void;
  onSaved: (securityId: string) => void;
}) {
  const editing = !!id && id !== 'neu';
  const trade = useQuery(tradeQuery(editing ? id : ''));
  const accounts = useQuery({ ...accountsQuery(), retry: false, enabled: !!id });
  const securities = useQuery({ ...instrumentsQuery(), enabled: !!id });
  const lookups = useQuery({ ...lookupsQuery(), retry: false, enabled: !!id });
  const dirtyRef = useRef(false);
  const busyRef = useRef(false);
  const blockedDuringSaveRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const setDirtyNow = useCallback((value: boolean) => {
    dirtyRef.current = value;
  }, []);
  const setBusyNow = useCallback((value: boolean) => {
    busyRef.current = value;
    setBusy(value);
  }, []);
  const blocker = useBlocker({
    shouldBlockFn: () => {
      if (busyRef.current) blockedDuringSaveRef.current = true;
      return dirtyRef.current || busyRef.current;
    },
    withResolver: true,
    enableBeforeUnload: () => dirtyRef.current || busyRef.current,
  });
  const { status: blockerStatus, reset: resetBlockedNavigation } = blocker;
  useEffect(() => {
    if (blockerStatus !== 'blocked') return;
    if (blockedDuringSaveRef.current || busyRef.current) {
      blockedDuringSaveRef.current = false;
      setAsking(false);
      resetBlockedNavigation();
      return;
    }
    setAsking(true);
  }, [blockerStatus, resetBlockedNavigation, busy]);
  const close = () => {
    setDirtyNow(false);
    setAsking(false);
    onClose();
  };
  const eligible = accounts.data?.accounts.filter(
    (account) => account.role === 'investment' && !account.closedAt,
  );
  const ready = accounts.data && securities.data && (!editing || trade.data);
  const beforeClose = () => {
    if (busyRef.current || blocker.status === 'blocked') return false;
    if (!dirtyRef.current) return true;
    setAsking(true);
    return false;
  };

  const title = proposal
    ? 'Sparplanausführung bestätigen'
    : editing
      ? 'Handel bearbeiten'
      : 'Handel erfassen';
  return (
    <FormDialog open={!!id} title={title} onClose={close} beforeClose={beforeClose}>
      <div className="bk-head">
        <h2>{title}</h2>
        <Button
          variant="ghost"
          onClick={() => {
            if (beforeClose()) close();
          }}
        >
          Schließen
        </Button>
      </div>
      <div className="bk-body">
        {accounts.isPending && <LoadingNote what="Anlagekonten" />}
        {securities.isPending && <LoadingNote what="Instrumente" />}
        {editing && trade.isPending && <LoadingNote what="Handel" />}
        {accounts.isError && (
          <ErrorNote
            what="Anlagekonten"
            error={accounts.error}
            onRetry={() => void accounts.refetch()}
          />
        )}
        {securities.isError && (
          <ErrorNote
            what="Instrumente"
            error={securities.error}
            onRetry={() => void securities.refetch()}
          />
        )}
        {editing && trade.isError && (
          <ErrorNote what="Handel" error={trade.error} onRetry={() => void trade.refetch()} />
        )}
        {lookups.isError && (
          <ErrorNote
            what="Institutsnamen"
            error={lookups.error}
            onRetry={() => void lookups.refetch()}
          />
        )}
        {id && ready && (
          <TradeForm
            key={id}
            trade={editing ? trade.data?.trade : undefined}
            date={accounts.data!.asOf}
            securityId={securityId}
            proposal={proposal}
            prefill={prefill}
            prefillNote={prefillNote}
            initial={initial}
            accounts={accounts.data!.accounts}
            eligible={eligible ?? []}
            securities={securities.data!.securities}
            institutions={lookups.data?.institutions ?? []}
            onDirty={setDirtyNow}
            onBusy={setBusyNow}
            onSaved={(securityId) => {
              setDirtyNow(false);
              setBusyNow(false);
              setAsking(false);
              onSaved(securityId);
            }}
          />
        )}
        {asking && (
          <div className="instrument-discard" role="alert">
            <p>Ungespeicherte Handelsangaben verwerfen?</p>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setAsking(false);
                if (blocker.status === 'blocked') blocker.reset();
              }}
            >
              Weiter bearbeiten
            </Button>
            <Button
              disabled={busy}
              variant="ghost"
              onClick={() => {
                if (blocker.status === 'blocked') {
                  setDirtyNow(false);
                  setAsking(false);
                  blocker.proceed();
                } else close();
              }}
            >
              Verwerfen
            </Button>
          </div>
        )}
      </div>
    </FormDialog>
  );
}
function TradeForm({
  trade,
  date,
  securityId,
  proposal,
  prefill,
  prefillNote,
  initial,
  accounts,
  eligible,
  securities,
  institutions,
  onDirty,
  onBusy,
  onSaved,
}: {
  trade?: TradeRow | undefined;
  date: string;
  securityId?: string | undefined;
  proposal?: SavingsExecutionProposal | undefined;
  prefill?: TradeConfirmationIntake | undefined;
  prefillNote?: string | undefined;
  initial?: Partial<TradeDraft> | undefined;
  accounts: AccountRow[];
  eligible: AccountRow[];
  securities: SecurityRecord[];
  institutions: { id: string; name: string }[];
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
  onSaved: (securityId: string) => void;
}) {
  useAmountPrivacy();
  const [prefilled] = useState(() => {
    const base = {
      ...tradeDraft(date, securityId, eligible.length === 1 ? eligible[0]!.id : '', trade),
      ...(trade ? {} : initial),
      ...(proposal
        ? {
            accountId: proposal.accountId,
            securityId: proposal.securityId,
            date: proposal.date,
            amount: formatDecimal(proposal.amountCents as Cents),
          }
        : {}),
    };
    return prefill && !trade
      ? applyTradePrefill(base, prefill, eligible, !!proposal)
      : { draft: base, open: [] };
  });
  const original = prefilled.draft;
  const [draft, setDraft] = useState(original);
  const [errors, setErrors] = useState<TradeErrors>({});
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Counter booking (#1099, #1499 F17): for new trades of a depot with a Verrechnungskonto, and for
  // confirmations. The owner's pick wins; untouched, the stored account is preselected, unless the
  // depot already holds the money.
  const [settlementPick, setSettlementPick] = useState<string | null>(null);
  // A probable duplicate (same figures, other source) is booked only on the owner's say-so.
  const [duplicateAck, setDuplicateAck] = useState(false);
  const probable = prefill && !trade ? prefill.probableDuplicate : null;
  const saving = useRef(false);
  const qc = useQueryClient();
  const toast = useToast();
  const account = accounts.find((account) => account.id === draft.accountId);
  const settlementOptions =
    !trade && (prefill || account?.referenceAccountId)
      ? accounts.filter(
          (row) =>
            row.id !== account?.id &&
            !row.closedAt &&
            row.currency === account?.currency &&
            // Other depots are no usual Verrechnungskonto, unless stored on this depot.
            (row.role !== 'investment' || row.id === account?.referenceAccountId),
        )
      : [];
  const preview = validateTrade(draft, trade?.amountCents === 0);
  const covered = !!account && depotCovers(account.balanceCents, preview.settlement ?? 0);
  const storedSettlement = covered ? '' : (account?.referenceAccountId ?? '');
  const settlementId = settlementOptions.some(
    (row) => row.id === (settlementPick ?? storedSettlement),
  )
    ? (settlementPick ?? storedSettlement)
    : '';
  const changed = JSON.stringify(draft) !== JSON.stringify(original);
  const update = (key: keyof TradeDraft, value: string) => {
    const next = {
      ...draft,
      [key]: value,
      ...(key === 'kind' && value === 'split' ? { amount: '0' } : {}),
    };
    setDraft(next);
    setErrors({});
    onDirty(JSON.stringify(next) !== JSON.stringify(original));
  };
  const refresh = () => qc.invalidateQueries({ queryKey: LEDGER_KEY });
  const reverse = (groupId: string, redo = false) =>
    void undoGroup(groupId).then(
      async (result) => {
        await refresh();
        toast.show({
          message: redo ? 'Wiederholt.' : 'Rückgängig gemacht.',
          actionLabel: redo ? 'Rückgängig' : 'Wiederholen',
          onAction: () => reverse(result.groupId, !redo),
        });
      },
      (error: unknown) => toast.show({ message: errorText(error) }),
    );
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving.current || deleting || (trade && !changed) || (probable && !duplicateAck)) return;
    const validated = validateTrade(draft, trade?.amountCents === 0);
    setErrors(validated.errors);
    if (!validated.values) return;
    saving.current = true;
    setBusy(true);
    onBusy(true);
    try {
      const extra = {
        ...(prefill && !trade ? { importKey: prefill.importKey } : {}),
        ...(settlementId ? { settlementAccountId: settlementId } : {}),
      };
      const result = proposal
        ? await confirmSavings(proposal, validated.values, extra)
        : await saveTrade(validated.values, trade?.id, trade ? {} : extra);
      if ('duplicate' in result && result.duplicate) {
        // The import key was taken meanwhile: the server wrote nothing.
        setErrors({
          form: 'Diese Abrechnung ist bereits als Handel erfasst. Es wurde nichts gespeichert.',
        });
        return;
      }
      onDirty(false);
      void refresh().catch(() => undefined);
      onSaved(result.trade.securityId);
      toast.show({
        message: proposal
          ? settlementId
            ? 'Sparplanausführung und Gegenbuchung erfasst.'
            : 'Sparplanausführung erfasst.'
          : trade
            ? 'Handel gespeichert.'
            : settlementId
              ? 'Handel und Gegenbuchung erfasst.'
              : 'Handel erfasst.',
        actionLabel: 'Rückgängig',
        onAction: () => reverse(result.groupId),
      });
    } catch (error) {
      setErrors({
        form:
          proposal && error instanceof ApiError && error.status === 409
            ? 'Der Vorschlag ist nicht mehr aktuell oder bereits erfasst. Bitte schließen und neu laden.'
            : error instanceof ApiError && error.code === 'account_closed'
              ? 'Das Anlagekonto wurde geschlossen. Bitte zuerst wieder öffnen.'
              : error instanceof ApiError && error.status === 400
                ? 'Handel konnte nicht gespeichert werden. Bitte Angaben prüfen.'
                : errorText(error),
      });
    } finally {
      saving.current = false;
      setBusy(false);
      onBusy(false);
    }
  };
  const remove = async () => {
    if (!trade || saving.current) return;
    saving.current = true;
    setBusy(true);
    onBusy(true);
    try {
      const result = await removeTrade(trade.id);
      onDirty(false);
      void refresh().catch(() => undefined);
      onSaved(trade.securityId);
      toast.show({
        message: trade.bookingId
          ? 'Handel und zugehörige Kontobuchung gelöscht.'
          : 'Handel gelöscht.',
        actionLabel: 'Rückgängig',
        onAction: () => reverse(result.groupId),
      });
    } catch (error) {
      setErrors({ form: errorText(error) });
    } finally {
      saving.current = false;
      setBusy(false);
      onBusy(false);
    }
  };
  const taxInput = parseAmount(draft.tax);
  const showTax = hasDeductions(draft.kind) || !taxInput.ok || taxInput.cents !== 0;
  const feeInput = parseAmount(draft.fee);
  const showFee =
    draft.kind === 'buy' || hasDeductions(draft.kind) || !feeInput.ok || feeInput.cents !== 0;
  const accountLabel = (account: AccountRow) =>
    `${account.name}${account.institutionId ? ` · ${institutions.find((institution) => institution.id === account.institutionId)?.name ?? 'Institut'}` : ''} (${account.currency})`;
  return (
    <form className="kform" onSubmit={(event) => void save(event)}>
      <fieldset className="instrument-fields" disabled={busy}>
        {proposal && (
          <p className="vnote">
            {proposal.securityName} ·{' '}
            {proposal.cadence === 'monthly' ? proposal.month : proposal.date} · geplant{' '}
            {sourceMoney(proposal.amountCents, proposal.currency)}. Tatsächliche Stückzahl, Betrag
            und Gebühren aus der Abrechnung übernehmen. Die Bestätigung erfasst einen Kauf auf{' '}
            {proposal.accountName}.{' '}
            {proposal.sourceAccountName
              ? `Die Einzahlung von ${proposal.sourceAccountName} separat prüfen.`
              : 'Eine Einzahlung separat prüfen.'}{' '}
            Kein Bankauftrag und keine automatische Umbuchung.
          </p>
        )}
        {prefill && !trade && (
          <>
            <p className="vnote">
              Vorschlag aus der Wertpapierabrechnung
              {prefill.proposal.instrument
                ? ` (${prefill.proposal.instrument.name}, ISIN ${prefill.proposal.instrument.isin})`
                : ''}
              . Bitte mit der Abrechnung vergleichen; gespeichert wird erst mit der Bestätigung.
            </p>
            {prefilled.open.length > 0 && (
              <p className="vnote" role="status">
                Nicht sicher gelesen und deshalb leer, bitte selbst eintragen:{' '}
                {prefilled.open.join(', ')}.
              </p>
            )}
            {prefill.proposal.unchecked && (
              <p className="vnote">
                Stück und Betrag stehen so in der Abrechnung; wegen des gerundeten Kurses ließ sich
                Stück × Kurs nicht gegen den Betrag prüfen.
              </p>
            )}
            {prefillNote && <p className="vnote">{prefillNote}</p>}
            {probable && (
              <div className="vnote" role="alert">
                <p>
                  Möglicherweise schon erfasst: Es gibt einen Handel vom {longDay(probable.date)}{' '}
                  mit gleichem Instrument, Stück und Betrag (etwa aus dem
                  Portfolio-Performance-Import). Es wird nur gebucht, wenn du das ausdrücklich
                  bestätigst.
                </p>
                <label>
                  <input
                    type="checkbox"
                    checked={duplicateAck}
                    onChange={(event) => setDuplicateAck(event.target.checked)}
                  />{' '}
                  Trotzdem als weiteren Handel erfassen
                </label>
              </div>
            )}
          </>
        )}
        <Field label="Handelsart">
          {({ id }) => (
            <Select
              id={id}
              value={draft.kind}
              disabled={!!trade || !!proposal}
              onChange={(event) => update('kind', event.target.value)}
            >
              {Object.entries(TRADE_LABELS).map(([kind, label]) => (
                <option key={kind} value={kind}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label="Anlagekonto"
          error={errors.accountId}
          hint={trade ? 'Das Konto eines gespeicherten Handels bleibt unverändert.' : undefined}
        >
          {({ id, describedBy, invalid }) => (
            <Select
              id={id}
              value={draft.accountId}
              required
              disabled={!!trade || !!proposal}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              onChange={(event) => update('accountId', event.target.value)}
            >
              <option value="">Anlagekonto auswählen</option>
              {(trade ? accounts.filter((a) => a.id === trade.accountId) : eligible).map(
                (account) => (
                  <option key={account.id} value={account.id}>
                    {accountLabel(account)}
                  </option>
                ),
              )}
            </Select>
          )}
        </Field>
        {!trade && !eligible.length && (
          <p className="vnote">Zuerst ein offenes Anlagekonto in den Kontoeinstellungen anlegen.</p>
        )}
        <Field label="Instrument" error={errors.securityId}>
          {({ id, describedBy, invalid }) => (
            <Select
              id={id}
              value={draft.securityId}
              disabled={!!trade?.savingsPlanId || !!proposal}
              required
              aria-describedby={describedBy}
              aria-invalid={invalid}
              onChange={(event) => update('securityId', event.target.value)}
            >
              <option value="">Instrument auswählen</option>
              {securities.map((security) => (
                <option key={security.id} value={security.id}>
                  {security.name} · {security.currency}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Handelsdatum" error={errors.date}>
          {({ id, describedBy, invalid }) => (
            <TextInput
              id={id}
              type="date"
              value={draft.date}
              required
              aria-describedby={describedBy}
              aria-invalid={invalid}
              onChange={(event) => update('date', event.target.value)}
            />
          )}
        </Field>
        {hasUnits(draft.kind) && (
          <Field
            label={draft.kind === 'split' ? 'Stückänderung' : 'Stück'}
            error={errors.units}
            hint={
              draft.kind === 'split'
                ? 'Vorzeichenbehaftete Änderung, nicht der neue Gesamtbestand. Beispiel: 10 auf 20 Stück = +10; 20 auf 10 = −10.'
                : 'Positive Stückzahl, bis zu acht Nachkommastellen.'
            }
          >
            {({ id, describedBy, invalid }) => (
              <TextInput
                id={id}
                inputMode="decimal"
                value={draft.units}
                required
                maxLength={30}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                onChange={(event) => update('units', event.target.value)}
              />
            )}
          </Field>
        )}
        {(
          [
            ...(draft.kind === 'split' ? [] : ['amount']),
            ...(showFee ? ['fee'] : []),
            ...(showTax ? ['tax'] : []),
          ] as ('amount' | 'fee' | 'tax')[]
        ).map((key) => (
          <Field
            key={key}
            label={`${key === 'amount' ? (draft.kind.startsWith('delivery') ? 'Dokumentierter Einstand / Lieferwert' : 'Bruttobetrag') : key === 'fee' ? 'Gebühren' : 'Einbehaltene Steuer'} (${account?.currency ?? 'Kontowährung'})`}
            error={errors[key]}
          >
            {({ id, describedBy, invalid }) => (
              <TextInput
                id={id}
                inputMode="decimal"
                value={draft[key]}
                money
                required
                maxLength={40}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                onChange={(event) => update(key, event.target.value)}
              />
            )}
          </Field>
        ))}
        {draft.kind === 'buy' && showTax && (
          <p className="vnote">
            Ein Kauf hat keine einbehaltene Steuer. Steuer auf 0 setzen oder Verkauf wählen.
          </p>
        )}
        <p className="vnote">
          Aus der Abrechnung übernehmen. Gebühren und Steuern werden nicht geschätzt oder nochmals
          berechnet.
        </p>
        {draft.kind.startsWith('delivery') && (
          <p className="vnote">
            Lieferungen ändern den Bestand ohne Kontobuchung. Den dokumentierten Lieferwert
            übernehmen; Einlieferungen verwenden ihn als Einstand.
          </p>
        )}
        {draft.kind === 'split' && (
          <p className="vnote">
            Keine Kontobuchung; der Einstand bleibt erhalten. Gespeicherte Kurse auf den Split
            prüfen.
          </p>
        )}
        {preview.settlement !== undefined && account && (
          <p className="vnote" role="status">
            Kontobuchung: {sourceMoney(preview.settlement, account.currency)}
          </p>
        )}
        {settlementOptions.length > 0 &&
          preview.settlement !== undefined &&
          preview.settlement !== 0 && (
            <>
              <Field
                label="Verrechnungskonto (Gegenbuchung)"
                hint={
                  prefill?.proposal.settlementHint
                    ? `Auf der Abrechnung steht ein Konto mit Endung ${prefill.proposal.settlementHint}. Die App ordnet es nicht selbst zu.`
                    : undefined
                }
              >
                {({ id, describedBy }) => (
                  <Select
                    id={id}
                    value={settlementId}
                    aria-describedby={describedBy}
                    onChange={(event) => setSettlementPick(event.target.value)}
                  >
                    <option value="">Keine Gegenbuchung</option>
                    {settlementOptions.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.name} ({row.currency})
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <p className="vnote" role="status">
                {settlementId
                  ? `Beim Bestätigen entsteht zusätzlich eine Umbuchung über ${sourceMoney(Math.abs(preview.settlement), account!.currency)} ${preview.settlement < 0 ? 'von' : 'auf'} ${settlementOptions.find((row) => row.id === settlementId)!.name}; Rückgängig nimmt Handel und Umbuchung zusammen zurück. Steht diese Zahlung schon als Buchung auf dem Verrechnungskonto (etwa aus dem Bankabruf), keine Gegenbuchung wählen.`
                  : covered && !settlementPick
                    ? `Am Depot ${preview.settlement < 0 ? 'liegt' : 'fehlt'} dieser Betrag bereits (${sourceMoney(account!.balanceCents, account!.currency)}); es wird nicht noch einmal umgebucht.`
                    : 'Ohne Auswahl entsteht nur der Handel, das Verrechnungskonto bleibt unverändert.'}
              </p>
            </>
          )}
        <Field label="Notiz" hint="Optional, etwa eine Belegreferenz.">
          {({ id, describedBy }) => (
            <TextInput
              id={id}
              value={draft.note}
              maxLength={500}
              aria-describedby={describedBy}
              onChange={(event) => update('note', event.target.value)}
            />
          )}
        </Field>
        {errors.form && (
          <p className="field-error" role="alert">
            {maskMoneyText(errors.form)}
          </p>
        )}
        <Button
          variant="primary"
          type="submit"
          disabled={
            busy ||
            deleting ||
            !account ||
            !securities.length ||
            (!!trade && !changed) ||
            (!!probable && !duplicateAck)
          }
        >
          {busy
            ? 'Wird gespeichert …'
            : proposal
              ? 'Ausführung bestätigen'
              : trade
                ? 'Handel speichern'
                : 'Handel erfassen'}
        </Button>
        {trade && (
          <Button variant="ghost" type="button" onClick={() => setDeleting(true)}>
            Handel löschen
          </Button>
        )}
        {deleting && (
          <div className="instrument-discard" role="alert">
            <p>
              Handel löschen? Die zugehörige Kontobuchung wird gemeinsam entfernt. Separate
              Einzahlungen oder Umbuchungen bleiben bestehen.
              {trade?.importKey
                ? ' Eine mit dem Handel angelegte Umbuchung vom Verrechnungskonto wird mitgelöscht.'
                : ''}{' '}
              Ungespeicherte Angaben werden verworfen.
            </p>
            <Button type="button" variant="alert" onClick={() => void remove()}>
              Löschen bestätigen
            </Button>
            <Button type="button" variant="ghost" onClick={() => setDeleting(false)}>
              Abbrechen
            </Button>
          </div>
        )}
      </fieldset>
    </form>
  );
}
