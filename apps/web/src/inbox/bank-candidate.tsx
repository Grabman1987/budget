import { readableBankPayee } from '@budget/domain';
import {
  Button,
  Field,
  FormDialog,
  Select,
  maskMoneyText,
  useAmountPrivacy,
  useToast,
} from '@budget/ui';
import { X } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { request } from '../api/http';
import type { AttachedReceipt } from '../receipts/receipt-section';
import { BankAllFieldsSection } from './bank-all-fields';
import { bankConfirmExtras, emptyBankFields, type BankAllFields } from './bank-all-fields-model';
import { useBudgetWrite } from '../budget/use-category-writes';
import { eur, shortDay } from '../ledger/format';
import { LEDGER_KEY, lookupsQuery, payeesQuery } from '../ledger/queries';
import { candidateAssignmentQuery } from '../assignment/api';
import { AssignmentSummary } from '../assignment/review';
import { ErrorNote, LoadingNote } from '../ledger/states';
import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import '../pages/data-sources.css';
import '../assignment/assignment.css';

type CandidateMatches = {
  merge: Match[];
  link?: Match[];
  transfers: Match[];
  preferredBookingId?: string | null;
  alternativeCount?: number;
};

type Match = {
  id: string;
  date: string;
  accountName: string;
  memo: string | null;
  amountCents: number;
};
/** An own pending invoice the bank row can settle; the difference is booked as a refund line. */
type InvoiceMatch = Match & {
  payeeName: string | null;
  refundCents: number;
  /** Refunds of the same payee already booked as bookings of their own (#1477). */
  bookedRefundCents?: number;
};
const NO_MATCHES: Match[] = [];
const NO_INVOICES: InvoiceMatch[] = [];
export const invoiceSettlementLabel = (match: InvoiceMatch) =>
  `Rechnung begleichen: ${match.payeeName || match.memo || 'Buchung'} · ${shortDay(match.date)} · ${eur(match.amountCents, { sign: true })}` +
  (match.refundCents ? ` · Erstattung ${eur(match.refundCents)}` : '') +
  (match.bookedRefundCents ? ` · Gutschrift ${eur(match.bookedRefundCents)} schon gebucht` : '');
/** Counterpart choices of an already booked bank line; shared by the row's menu check. */
export const bankBookingMatchesQuery = (bookingId: string) => ({
  queryKey: [...LEDGER_KEY, 'bank-booking-matches', bookingId],
  queryFn: () =>
    request<{ merge: Match[]; transfers: Match[]; invoices?: InvoiceMatch[] }>(
      'GET',
      '/api/bank-sync/bookings/' + encodeURIComponent(bookingId) + '/matches',
    ),
  retry: false,
});
export type PreparedBankSuggestion = (
  { action: 'rule'; ruleId: string; revision: string } | { action: 'merge'; bookingId: string }
) & { candidateRevision?: string; label: string; bulkSafe?: boolean };
type PreparedCallback = (suggestion: PreparedBankSuggestion | undefined) => void;

export function BankReview({
  children,
  suggestion,
}: {
  children: ReactNode;
  suggestion?: PreparedBankSuggestion | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const [visited, setVisited] = useState(false);
  if (REDESIGN_ENABLED)
    return (
      <>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setVisited(true);
            setExpanded(true);
          }}
        >
          Prüfen
        </Button>
        {visited && (
          <FormDialog open={expanded} onClose={() => setExpanded(false)} title="Buchung prüfen">
            <div className="bkform bank-booked-review-dialog">
              <div className="bk-head">
                <strong className="bk-kind">Buchung prüfen</strong>
                <button
                  type="button"
                  className="icon-btn bk-close"
                  aria-label="Schließen"
                  onClick={() => setExpanded(false)}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
              <div className="bk-body kform">{children}</div>
            </div>
          </FormDialog>
        )}
      </>
    );
  return (
    <details className="bank-review" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>{suggestion?.label ?? 'Vorschläge beim Öffnen prüfen'}</summary>
      {expanded && children}
    </details>
  );
}

/**
 * #1215: which review dialogs are open lives outside the row. A list refresh that remounts the row
 * (Undo, the prepared-rows payload) must not drop a dialog the owner just opened.
 */
const openReviews = new Set<string>();
const openListeners = new Set<() => void>();
function setReviewOpen(id: string, open: boolean) {
  if (openReviews.has(id) === open) return;
  if (open) openReviews.add(id);
  else openReviews.delete(id);
  openListeners.forEach((listener) => listener());
}
export function openBankCandidateReview(id: string) {
  setReviewOpen(id, true);
}

const mountedReviews = new Map<string, number>();
function useReviewOpen(id: string) {
  // A real unmount closes the dialog; a remount (same commit, new instance) keeps it.
  useEffect(() => {
    mountedReviews.set(id, (mountedReviews.get(id) ?? 0) + 1);
    return () => {
      mountedReviews.set(id, (mountedReviews.get(id) ?? 1) - 1);
      queueMicrotask(() => {
        if (!mountedReviews.get(id)) setReviewOpen(id, false);
      });
    };
  }, [id]);
  return useSyncExternalStore(
    (listener) => {
      openListeners.add(listener);
      return () => void openListeners.delete(listener);
    },
    () => openReviews.has(id),
  );
}

type BankCandidateDraft = {
  payeeId: string;
  categoryId: string;
  ruleId: string | null;
  incomeTypeId?: string | null | undefined;
};

export function BankCandidate({
  id,
  onConfirmed,
  onDismiss,
  onPrepared,
  description,
  disabled,
  triggerLabel,
  hideTrigger = false,
  initialDraft,
}: {
  id: string;
  onDismiss?: (() => void) | undefined;
  onConfirmed?: ((id: string) => void) | undefined;
  onPrepared?: PreparedCallback | undefined;
  description?: string | undefined;
  disabled?: boolean | undefined;
  triggerLabel?: string | undefined;
  hideTrigger?: boolean;
  initialDraft?: BankCandidateDraft | undefined;
}) {
  useAmountPrivacy();
  const open = useReviewOpen(id);
  const setOpen = (value: boolean) => setReviewOpen(id, value);
  const [busy, setBusy] = useState(false);
  const [visited, setVisited] = useState(false);
  // Keep the content mounted on close so prepared bulk choices remain available.
  if (open && !visited) setVisited(true);
  const close = () => setOpen(false);
  const prepare = useCallback<PreparedCallback>(
    (suggestion) => onPrepared?.(suggestion),
    [onPrepared],
  );
  return (
    <>
      {!hideTrigger && (
        <Button
          size="sm"
          {...(triggerLabel ? { variant: 'ghost' as const } : {})}
          disabled={disabled}
          onClick={() => {
            setVisited(true);
            setOpen(true);
          }}
        >
          {triggerLabel ?? 'Übernehmen'}
        </Button>
      )}
      {(visited || open) && (
        <FormDialog
          open={open}
          onClose={close}
          title="Buchung übernehmen"
          beforeClose={() => !busy}
        >
          {/* Retain choices and prepared bulk suggestions when the popup is closed. Opening only reads. */}
          <BankCandidateForm
            key={JSON.stringify(initialDraft)}
            initialDraft={initialDraft}
            id={id}
            onConfirmed={onConfirmed}
            onPrepared={prepare}
            description={description}
            onClose={close}
            onDismiss={onDismiss}
            onBusy={setBusy}
            open={open}
          />
        </FormDialog>
      )}
    </>
  );
}
/**
 * Explicit owner confirmation; the regular editor remains available after posting. Rule
 * preparation never posts the candidate, and manual changes override every suggested action.
 */
function BankCandidateForm({
  id,
  onConfirmed,
  onDismiss,
  onPrepared,
  description,
  onClose,
  onBusy,
  open = true,
  initialDraft,
}: {
  id: string;
  onConfirmed?: ((bookingId: string) => void) | undefined;
  onDismiss: (() => void) | undefined;
  onPrepared: PreparedCallback;
  description?: string | undefined;
  onClose: () => void;
  onBusy: (busy: boolean) => void;
  open?: boolean;
  initialDraft?: BankCandidateDraft | undefined;
}) {
  useAmountPrivacy();
  const lookups = useQuery(lookupsQuery()),
    payees = useQuery(payeesQuery());
  const categoryGroups = useMemo(() => {
    const categories = (lookups.data?.categories ?? [])
      .filter((c) => c.kind !== 'card_payment')
      .sort((a, b) => a.sortOrder - b.sortOrder);
    const groups = [...(lookups.data?.groups ?? [])].sort((a, b) => a.sortOrder - b.sortOrder);
    const known = new Set(groups.map((g) => g.id));
    const grouped = groups.map((g) => ({
      id: g.id,
      name: g.name,
      categories: categories.filter((c) => c.groupId === g.id),
    }));
    grouped.push({
      id: '',
      name: 'Ohne Gruppe',
      categories: categories.filter((c) => !c.groupId || !known.has(c.groupId)),
    });
    return grouped.filter((g) => g.categories.length > 0);
  }, [lookups.data]);
  const review = useQuery(candidateAssignmentQuery(id));
  const [incomeTypeId, setIncomeType] = useState(initialDraft?.incomeTypeId ?? '');
  const [categoryId, setCategory] = useState(initialDraft?.categoryId ?? ''),
    [payeeId, setPayee] = useState<string | undefined>(initialDraft?.payeeId);
  const [selected, setSelected] = useState<string | null | undefined>(initialDraft?.ruleId),
    [busy, setBusy] = useState(false);
  const [mergeId, setMerge] = useState(''),
    [transferId, setTransfer] = useState('');
  const [fields, setFields] = useState<BankAllFields>(emptyBankFields),
    [attached, setAttached] = useState<AttachedReceipt[]>([]),
    [uploading, setUploading] = useState(false);
  const toast = useToast();
  const qc = useQueryClient();
  // Receipts attached here are already stored in Prüfen; say so whenever the dialog closes
  // without linking them (Abbrechen, Escape, merge or transfer), as the booking form does.
  const attachedRef = useRef(attached);
  useEffect(() => {
    attachedRef.current = attached;
  }, [attached]);
  useEffect(() => {
    if (!open && attachedRef.current.length)
      toast.show({ message: 'Beleg bleibt unter Prüfen, bis du die Buchung bestätigst.' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => onBusy(busy), [busy, onBusy]);
  const matches = useQuery({
    queryKey: [...LEDGER_KEY, 'bank-matches', id],
    queryFn: () =>
      request<CandidateMatches>(
        'GET',
        '/api/bank-sync/candidates/' + encodeURIComponent(id) + '/matches',
      ),
  });
  const write = useBudgetWrite();
  const first = review.data?.suggestions[0];
  const ruleId =
    selected === undefined &&
    (first?.automatic || first?.id.startsWith('inbox-learn:')) &&
    !first.unavailable
      ? first.id
      : selected;
  // Precedence (#1048): manual split lines replace a rule; choosing a rule again ends them.
  const rule = fields.splitOn ? undefined : review.data?.suggestions.find((r) => r.id === ruleId);
  const recipient = payeeId ?? review.data?.cleanup.payeeId ?? '';
  const mergeRows = [...(matches.data?.merge ?? []), ...(matches.data?.link ?? [])];
  const merge = mergeId
    ? mergeRows.find((row) => row.id === mergeId)
    : (mergeRows.find((row) => row.id === matches.data?.preferredBookingId) ?? mergeRows[0]);
  const alternativeCount = matches.data?.alternativeCount ?? Math.max(0, mergeRows.length - 1);
  const bulkSafe = Boolean(
    review.isSuccess &&
    review.fetchStatus === 'idle' &&
    !review.data.existingTransfer &&
    matches.isSuccess &&
    matches.fetchStatus === 'idle' &&
    rule?.automatic &&
    review.data?.suggestions.filter((row) => row.automatic && !row.unavailable).length === 1 &&
    mergeRows.length === 0 &&
    Array.isArray(matches.data?.merge) &&
    Array.isArray(matches.data?.transfers) &&
    matches.data.transfers.length === 0,
  );
  useEffect(() => {
    const candidateRevision = review.data?.candidateRevision;
    onPrepared(
      // Without a settled match check a rule could be prepared although a merge target exists.
      !candidateRevision ||
        review.isError ||
        matches.isError ||
        matches.isPending ||
        matches.isFetching
        ? undefined
        : mergeRows.length > 1
          ? undefined
          : merge
            ? {
                action: 'merge',
                bookingId: merge.id,
                candidateRevision,
                label: `Mit Buchung ${shortDay(merge.date)} zusammenführen`,
              }
            : rule && !rule.unavailable && !categoryId && payeeId === undefined && !fields.splitOn
              ? {
                  action: 'rule',
                  ruleId: rule.id,
                  revision: rule.revision,
                  candidateRevision,
                  label: rule.name,
                  // Presentation-only eligibility for the stricter redesign shortcut. Existing
                  // individual/selected actions keep their current checks and payloads.
                  ...(REDESIGN_ENABLED ? { bulkSafe } : {}),
                }
              : undefined,
    );
  }, [
    onPrepared,
    review.data?.candidateRevision,
    review.isError,
    matches.isError,
    matches.isPending,
    matches.isFetching,
    merge,
    mergeRows.length,
    rule,
    categoryId,
    payeeId,
    bulkSafe,
    fields.splitOn,
  ]);
  const candidate = review.data?.candidate;
  // Only complete bank facts enable "Alle Felder"; a partial candidate keeps the previous dialog.
  const line =
    candidate &&
    typeof candidate.accountId === 'string' &&
    typeof candidate.date === 'string' &&
    Number.isSafeInteger(candidate.amountCents)
      ? {
          accountId: candidate.accountId,
          date: candidate.date,
          amountCents: candidate.amountCents,
          currency: candidate.currency,
        }
      : undefined;
  const extras = line
    ? bankConfirmExtras(
        line,
        fields,
        attached.map((r) => r.id),
      )
    : undefined;
  const categoryOptions = (
    <>
      <option value="">Später zuordnen / Zu verteilen</option>
      {categoryGroups.map((g) => (
        <optgroup key={g.id} label={g.name}>
          {g.categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
  return (
    <form className="bkform bank-candidate-dialog" onSubmit={(event) => event.preventDefault()}>
      <div className="bk-head">
        <strong className="bk-kind">Buchung übernehmen</strong>
        <button
          type="button"
          className="icon-btn bk-close"
          aria-label="Schließen"
          disabled={busy}
          onClick={onClose}
        >
          <X size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <div className="bk-body kform">
        {description && <p className="kmeta">{maskMoneyText(description)}</p>}
        <div className="bank-candidate assignment-review">
          {matches.isError && (
            <ErrorNote
              what="Buchungsvorschläge"
              error={matches.error}
              onRetry={() => void matches.refetch()}
            />
          )}
          {mergeRows.length > 0 && (
            <p className="kmeta">
              Quelle: Bankumsatz. Vorschläge haben dasselbe Konto, dieselbe Währung und denselben
              Betrag bei höchstens fünf Kalendertagen Abstand. Erst das Zusammenführen übernimmt die
              Bankreferenz.
              {mergeRows.length > 1 &&
                ' Mehrere Buchungen passen. Der Vorschlag bevorzugt die zuletzt bestätigte Buchung.'}{' '}
              {alternativeCount} {alternativeCount === 1 ? 'Alternative' : 'Alternativen'}.
              {mergeRows.length > 1 && ' Bitte die passende Buchung auswählen.'}
            </p>
          )}
          {(['merge', 'transfer'] as const).map((action) => {
            const rows =
              action === 'merge'
                ? [...(matches.data?.merge ?? []), ...(matches.data?.link ?? [])]
                : matches.data?.transfers;
            if (!rows?.length) return null;
            const selected = action === 'merge' ? (merge?.id ?? '') : transferId || rows[0]!.id;
            const setSelected = action === 'merge' ? setMerge : setTransfer;
            return (
              <div key={action}>
                <Field label={action === 'merge' ? 'Passende Buchung' : 'Passende Gegenbuchung'}>
                  {({ id: fieldId }) => (
                    <Select
                      id={fieldId}
                      value={selected}
                      disabled={busy}
                      onChange={(e) => setSelected(e.target.value)}
                    >
                      {!selected && (
                        <option value="" disabled>
                          Auswahl nicht mehr verfügbar
                        </option>
                      )}
                      {rows.map((row) => (
                        <option key={row.id} value={row.id}>
                          {shortDay(row.date)} · {row.accountName} · {row.memo || 'Buchung'} ·{' '}
                          {eur(row.amountCents, { sign: true })}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <p className="kmeta">
                  {action === 'merge'
                    ? 'Kategorie, Anteile und Notiz bleiben erhalten. Die Bankreferenz wird übernommen; bei eigenen Buchungen auch das Bankdatum.'
                    : 'Kategorien werden entfernt. Beide Buchungstage bleiben erhalten.'}
                </p>
                {action === 'transfer' && rows.length > 1 && (
                  <p className="kmeta">
                    Mehrere Gegenbuchungen passen. Der Vorschlag bevorzugt die zuletzt bestätigte
                    Buchung.
                  </p>
                )}
                <Button
                  size="sm"
                  disabled={busy || !selected}
                  onClick={() => {
                    setBusy(true);
                    void write(
                      () =>
                        request<{ groupId: string }>(
                          'POST',
                          '/api/bank-sync/candidates/' + encodeURIComponent(id) + '/' + action,
                          { bookingId: selected },
                        ),
                      () =>
                        (action === 'merge'
                          ? 'Bankumsatz mit Buchung zusammengeführt.'
                          : 'Als Umbuchung verbunden.') +
                        // One toast keeps its Undo action; unlinked receipts are named in it.
                        (attachedRef.current.length ? ' Beleg bleibt unter Prüfen.' : ''),
                    )
                      .then((result) => {
                        if (!result) return;
                        attachedRef.current = [];
                        setAttached([]);
                        onClose();
                      })
                      .finally(() => setBusy(false));
                  }}
                >
                  {action === 'merge'
                    ? merge
                      ? `Mit Buchung ${shortDay(merge.date)} zusammenführen`
                      : 'Buchung auswählen'
                    : 'Als Umbuchung verbinden'}
                </Button>
              </div>
            );
          })}
          {review.isPending && <LoadingNote what="Vorschläge" />}
          {review.isError && (
            <ErrorNote
              what="Vorschläge"
              error={review.error}
              onRetry={() => void review.refetch()}
            />
          )}
          {review.data?.existingTransfer && (
            <p>
              Dieser Umsatz ergänzt eine bereits gebuchte Umbuchung. Die Bestätigung verbindet die
              Bankdaten mit der Gegenbuchung.
            </p>
          )}
          {review.data && !review.data.existingTransfer && (
            <>
              <span>
                Bereinigter Empfänger:{' '}
                {review.data.cleanup.payeeName ??
                  (readableBankPayee(review.data.cleanup.cleaned ?? '') || 'nicht erkannt')}
                {review.data.cleanup.learned ? ' · gemerkter Alias' : ''}
              </span>
              {!!review.data.suggestions.length && (
                <Field label="Regelvorschlag">
                  {({ id }) => (
                    <Select
                      id={id}
                      disabled={busy}
                      value={ruleId ?? ''}
                      onChange={(e) => {
                        setSelected(e.target.value || null);
                        if (e.target.value)
                          setFields((f) => ({ ...f, splitOn: false, splits: [] }));
                      }}
                    >
                      <option value="">Manuell zuordnen</option>
                      {review.data.suggestions.map((r) => (
                        <option value={r.id} key={r.id}>
                          {r.name}
                          {r.unavailable
                            ? ' · prüfen'
                            : r.automatic
                              ? ' · automatisch vorbereitet'
                              : ''}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              )}
              {rule && (
                <>
                  <AssignmentSummary rule={rule} />
                  <Button variant="ghost" disabled={busy} onClick={() => setSelected(null)}>
                    Vorschlag ablehnen
                  </Button>
                </>
              )}
            </>
          )}
          {!rule && !review.data?.existingTransfer && (
            <>
              <Field label="Empfänger">
                {({ id }) => (
                  <Select
                    id={id}
                    disabled={busy}
                    value={recipient}
                    onChange={(e) => setPayee(e.target.value)}
                  >
                    <option value="">Ohne Empfänger</option>
                    {payees.data?.payees
                      .filter((p) => !p.systemKind)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
              {!fields.splitOn && (
                <Field label="Kategorie">
                  {({ id }) => (
                    <Select
                      id={id}
                      value={categoryId}
                      disabled={busy}
                      onChange={(e) => {
                        setCategory(e.target.value);
                        if (e.target.value) setIncomeType('');
                      }}
                    >
                      {categoryOptions}
                    </Select>
                  )}
                </Field>
              )}
              {!fields.splitOn && !categoryId && (candidate?.amountCents ?? 0) > 0 && (
                <Field label="Einnahmeart">
                  {({ id }) => (
                    <Select
                      id={id}
                      disabled={busy}
                      value={incomeTypeId}
                      onChange={(e) => setIncomeType(e.target.value)}
                    >
                      <option value="">keine Angabe</option>
                      {lookups.data?.incomeTypes.map((type) => (
                        <option key={type.id} value={type.id}>
                          {type.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              )}
            </>
          )}
          {REDESIGN_ENABLED && line && review.data && !review.data.existingTransfer && (
            <BankAllFieldsSection
              line={line}
              value={fields}
              onChange={setFields}
              categoryOptions={categoryOptions}
              categoryId={categoryId}
              projects={(lookups.data?.projects ?? []).filter((p) => !p.archivedAt)}
              ruleActive={Boolean(rule)}
              onSplitManually={() => setSelected(null)}
              splitError={extras && !extras.ok ? extras.error : undefined}
              attached={attached}
              onAttach={(file) =>
                setAttached((list) => (list.some((r) => r.id === file.id) ? list : [...list, file]))
              }
              onRemoveReceipt={(receiptId) => {
                setAttached((list) => list.filter((r) => r.id !== receiptId));
                // Same as the booking form: a removed attachment is discarded, not left in Prüfen.
                void request('DELETE', `/api/receipts/${encodeURIComponent(receiptId)}`)
                  .then(
                    () => toast.show({ message: 'Beleg verworfen.' }),
                    () =>
                      toast.show({
                        message: 'Beleg konnte nicht verworfen werden und bleibt unter Prüfen.',
                      }),
                  )
                  .finally(
                    () => void qc.invalidateQueries({ queryKey: [...LEDGER_KEY, 'receipts'] }),
                  );
              }}
              onUploadBusy={setUploading}
              busy={busy}
            />
          )}
        </div>
      </div>
      <div className="bk-foot">
        {onDismiss && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => {
              onDismiss();
              onClose();
            }}
          >
            Nicht übernehmen
          </Button>
        )}
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          Abbrechen
        </Button>
        <Button
          disabled={
            busy ||
            uploading ||
            review.isPending ||
            review.isError ||
            !!rule?.unavailable ||
            (extras !== undefined && !extras.ok)
          }
          size="sm"
          onClick={() => {
            setBusy(true);
            void write(
              () =>
                request<{ groupId: string; bookingId: string }>(
                  'POST',
                  '/api/bank-sync/candidates/' + encodeURIComponent(id) + '/confirm',
                  {
                    ...(rule
                      ? {
                          categoryId: null,
                          ruleId: rule.id,
                          revision: rule.revision,
                          candidateRevision: review.data?.candidateRevision,
                        }
                      : extras?.ok && extras.extras.splits
                        ? {
                            categoryId: null,
                            candidateRevision: review.data?.candidateRevision,
                            actions: { payeeId: recipient || null },
                          }
                        : {
                            categoryId: categoryId || null,
                            candidateRevision: review.data?.candidateRevision,
                            actions: {
                              categoryId: categoryId || null,
                              payeeId: recipient || null,
                              ...(incomeTypeId ? { incomeTypeId } : {}),
                            },
                          }),
                    // Untouched "Alle Felder" add nothing, so the request stays as before.
                    ...(extras?.ok ? extras.extras : {}),
                  },
                ),
              () => 'Bankumsatz als Buchung bestätigt.',
            )
              .then((result) => {
                if (
                  result &&
                  (rule?.actions.categoryId ||
                    rule?.actions.splits ||
                    categoryId ||
                    (extras?.ok && extras.extras.splits))
                )
                  onConfirmed?.(result.bookingId);
                if (result) {
                  if (attachedRef.current.length)
                    void qc.invalidateQueries({ queryKey: [...LEDGER_KEY, 'receipts'] });
                  attachedRef.current = [];
                  setAttached([]);
                  onClose();
                }
              })
              .finally(() => setBusy(false));
          }}
        >
          {rule?.id.startsWith('inbox-learn:') ? 'Übernehmen' : 'Als Buchung bestätigen'}
        </Button>
      </div>
    </form>
  );
}

/**
 * An unchecked bank booking can be merged with a duplicate or linked to its transfer counterpart.
 */
export function BankBookingMerge({
  bookingId,
  onPrepared,
}: {
  bookingId: string;
  onPrepared?: PreparedCallback | undefined;
}) {
  useAmountPrivacy();
  const matches = useQuery(bankBookingMatchesQuery(bookingId));
  const [chosen, setChosen] = useState<Partial<Record<'merge' | 'transfer' | 'invoice', string>>>(
    {},
  );
  const [busy, setBusy] = useState(false);
  const write = useBudgetWrite();
  const rows = matches.data?.merge ?? NO_MATCHES;
  const transfers = matches.data?.transfers ?? NO_MATCHES;
  const invoices = matches.data?.invoices ?? NO_INVOICES;
  const selected = chosen.merge ?? rows[0]?.id;
  useEffect(() => {
    const row = rows.find((r) => r.id === selected);
    onPrepared?.(
      row && !matches.isError && !matches.isFetching
        ? {
            action: 'merge',
            bookingId: row.id,
            label: `Mit Buchung ${shortDay(row.date)} zusammenführen`,
          }
        : undefined,
    );
  }, [onPrepared, selected, matches.isError, matches.isFetching, rows]);
  return (['merge', 'transfer', 'invoice'] as const).map((action) => {
    const transfer = action === 'transfer';
    const invoice = action === 'invoice';
    const options: (Match | InvoiceMatch)[] = transfer ? transfers : invoice ? invoices : rows;
    if (!options.length) return null;
    const target = chosen[action] ?? options[0]!.id;
    const available = options.some((row) => row.id === target);
    return (
      <div className="bank-candidate" key={action}>
        <Field
          label={
            transfer
              ? 'Vorgeschlagene Gegenbuchung'
              : invoice
                ? 'Offene Rechnung (vorgemerkt, höherer Betrag)'
                : 'Passende eigene Buchung (geringster Datumsabstand zuerst)'
          }
        >
          {({ id: fieldId }) => (
            <Select
              id={fieldId}
              value={available ? target : ''}
              disabled={busy}
              onChange={(e) => setChosen({ ...chosen, [action]: e.target.value })}
            >
              {!available && (
                <option value="" disabled>
                  Auswahl nicht mehr verfügbar
                </option>
              )}
              {options.map((row) => (
                <option key={row.id} value={row.id}>
                  {'refundCents' in row ? (
                    invoiceSettlementLabel(row).replace('Rechnung begleichen: ', '')
                  ) : (
                    <>
                      {shortDay(row.date)} · {row.accountName} · {row.memo || 'Buchung'} ·{' '}
                      {eur(row.amountCents, { sign: true })}
                    </>
                  )}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <p className="kmeta">
          {transfer
            ? 'Anderes Konto, gleicher Gegenbetrag in derselben Währung, höchstens fünf Tage Abstand. Beim Verbinden werden Kategorie, Empfänger und Projekt der Umbuchungsseiten entfernt. Die Buchungstage bleiben erhalten.'
            : invoice
              ? 'Die Bank hat weniger abgebucht als die Rechnung. Die Differenz wird in der Rechnung als Erstattung gebucht; sie übernimmt Datum und Bankreferenz. Die doppelte Bankbuchung entfällt.'
              : 'Deine Buchung bleibt mit Kategorie, Anteilen und Notiz erhalten und übernimmt Datum und Bankreferenz. Die doppelte Bankbuchung entfällt.'}
        </p>
        {invoice &&
          (() => {
            const booked = invoices.find((row) => row.id === target)?.bookedRefundCents ?? 0;
            return booked > 0 ? (
              <p className="kmeta text-alert" role="note">
                Von diesem Empfänger ist seit der Rechnung schon eine Gutschrift von {eur(booked)}{' '}
                als eigene Buchung erfasst. Beim Begleichen käme die Erstattung ein zweites Mal
                dazu: lösche die Gutschrift vorher oder führe sie mit der Rechnung zusammen.
              </p>
            ) : null;
          })()}
        {transfer && options.length > 1 && (
          <p className="kmeta">
            Mehrere Gegenbuchungen passen. Der Vorschlag bevorzugt die zuletzt bestätigte Buchung.
          </p>
        )}
        <Button
          size="sm"
          disabled={busy || !available || matches.isFetching || matches.isError}
          onClick={() => {
            setBusy(true);
            void write(
              () =>
                request<{ groupId: string }>(
                  'POST',
                  '/api/bank-sync/bookings/' +
                    encodeURIComponent(bookingId) +
                    '/' +
                    (invoice ? 'merge' : action),
                  { bookingId: target },
                ),
              () =>
                transfer
                  ? 'Als Umbuchung verbunden; Kategorien entfernt.'
                  : invoice
                    ? 'Rechnung beglichen.'
                    : 'Bankbuchung mit eigener Buchung zusammengeführt.',
            ).finally(() => setBusy(false));
          }}
        >
          {transfer
            ? 'Als Umbuchung verbinden'
            : invoice
              ? 'Rechnung begleichen'
              : 'Mit eigener Buchung zusammenführen'}
        </Button>
      </div>
    );
  });
}
