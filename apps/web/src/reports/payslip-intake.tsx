import { sourceDate } from '../pages/settings-source-card';
import {
  payrollTotals,
  cents,
  type ParsedPayrollDocument,
  type PayslipSourceConfig,
  type PayslipAutomationOutcome,
} from '@budget/domain';
import {
  Button,
  DimensionChain,
  Field,
  SectionHead,
  Select,
  TextInput,
  useAmountPrivacy,
  maskMoneyText,
  useToast,
  WideDialog,
} from '@budget/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, notifyApiWrite, request } from '../api/http';
import { useBudgetWrite } from '../budget/use-category-writes';
import { AccountOptions } from '../ledger/account-options';
import { eur, longDay } from '../ledger/format';
import { errorText } from '../ledger/labels';
import { ErrorNote, LoadingNote } from '../ledger/states';
import type { AccountRow } from '../ledger/types';
import { ReceiptPdfPreview } from '../receipts/pdf-preview';
import './payslip-intake.css';

const PATH = '/api/payslip-intake';
export type PayslipDocumentMetadata = {
  originalFilename: string | null;
  documentType: ParsedPayrollDocument['documentType'];
  month: string | null;
  periodSource: ParsedPayrollDocument['periodSource'];
};
export function payslipDocumentTypeLabel(type: ParsedPayrollDocument['documentType']) {
  return type === 'bonus'
    ? 'Bonus-Mitteilung'
    : type === 'pension'
      ? 'Pensionskassen-Mitteilung'
      : type === 'payslip'
        ? 'Gehaltszettel'
        : 'Dokumenttyp nicht erkannt';
}
/** A document year or upload timestamp is not an Abrechnungsmonat. */
export function PayslipDocumentCaption({ document }: { document: PayslipDocumentMetadata }) {
  useAmountPrivacy();
  return (
    <span>
      {document.month && (
        <>
          Abrechnungsmonat {document.month.slice(5)}/{document.month.slice(0, 4)}
          {document.periodSource === 'filename' ? ' (aus Dateiname)' : ''} ·{' '}
        </>
      )}
      {maskMoneyText(document.originalFilename ?? 'Dateiname nicht verfügbar')}
    </span>
  );
}
type RememberResult = 'saved' | 'unavailable' | 'not_opened' | 'off';
const rememberText = (r?: RememberResult) =>
  r === 'saved'
    ? 'Passwort für künftige Uploads gemerkt.'
    : r === 'unavailable'
      ? 'Passwort nicht gemerkt: Am Server fehlt BUDGET_PEPPER.'
      : r === 'not_opened'
        ? 'Passwort nicht gemerkt: Es hat dieses PDF nicht geöffnet.'
        : '';
/** Optional PDF password. Kept in component state only and cleared after each request. */
function PasswordFields({
  password,
  remember,
  disabled,
  onPassword,
  onRemember,
  legend,
}: {
  password: string;
  remember: boolean;
  disabled: boolean;
  onPassword: (value: string) => void;
  onRemember: (value: boolean) => void;
  legend: string;
}) {
  return (
    <div className="payslip-password">
      <Field label={legend}>
        {({ id }) => (
          <TextInput
            id={id}
            type="password"
            autoComplete="off"
            maxLength={256}
            value={password}
            disabled={disabled}
            onChange={(e) => onPassword(e.target.value)}
          />
        )}
      </Field>
      <label className="check-row">
        <input
          type="checkbox"
          checked={remember}
          disabled={disabled}
          onChange={(e) => onRemember(e.target.checked)}
        />{' '}
        Für künftige Uploads merken
      </label>
    </div>
  );
}
export type PayslipUploadResult = {
  id: string;
  duplicate: boolean;
  dropboxCopy?: 'saved' | 'failed' | 'off';
  passwordRemember?: RememberResult;
  automation?: PayslipAutomationOutcome;
};
export type PayslipHandoff = {
  file: File;
  password?: string | undefined;
  remember?: boolean | undefined;
  /** Detected type shown in the closing summary (central upload only). */
  typeLabel?: string | undefined;
};
export function PayslipUpload({
  onBusyChange,
  onUploaded,
  handoff,
  compact = false,
  setupOpen = false,
}: {
  compact?: boolean;
  setupOpen?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onUploaded?: (result: PayslipUploadResult) => void;
  /** Central document upload: the same File goes through this normal upload. */
  handoff?: PayslipHandoff | undefined;
} = {}) {
  const pickerId = useId();
  const picker = useRef<HTMLInputElement>(null),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [error, setError] = useState(''),
    [dropbox, setDropbox] = useState<'saved' | 'failed' | 'off'>('off'),
    [password, setPassword] = useState(''),
    [remember, setRemember] = useState(false),
    [rememberNote, setRememberNote] = useState('');
  const qc = useQueryClient();
  const acknowledgeWrite = useBudgetWrite();
  const toast = useToast();
  function receive(files: File[]) {
    if (busy || !files.length) return;
    const file = files[0]!;
    if (files.length !== 1 || (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf')) {
      setError('Bitte genau eine PDF-Datei ablegen oder auswählen.');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setError('Eine PDF darf höchstens 15 MB groß sein.');
      return;
    }
    void upload(file);
  }
  async function upload(file?: File, typedPassword = password, typedRemember = remember) {
    if (!file || busy) return;
    setBusy(true);
    onBusyChange?.(true);
    setError('');
    setMessage('');
    setDropbox('off');
    setRememberNote('');
    try {
      const body = new FormData();
      body.set('file', file);
      body.set('automation', 'eligible');
      if (typedPassword) {
        body.set('password', typedPassword);
        if (typedRemember) body.set('remember', '1');
      }
      const response = await fetch(PATH + '/upload', {
        method: 'POST',
        body,
        credentials: 'same-origin',
      });
      const result = (await response.json()) as {
        id: string;
        duplicate: boolean;
        dropboxCopy?: 'saved' | 'failed' | 'off';
        passwordRemember?: RememberResult;
        automation?: PayslipAutomationOutcome;
        error?: string;
        message?: string;
      };
      if (!response.ok)
        throw new ApiError(response.status, result.error ?? 'unknown', result.message);
      if (!result.id) throw new ApiError(0, 'invalid_upload_response');
      notifyApiWrite();
      setMessage(
        result.automation?.status === 'booked'
          ? 'Gehaltszettel gespeichert und Auszahlung erfasst.'
          : result.automation?.status === 'linked'
            ? 'Gehaltszettel gespeichert und mit der vorhandenen Auszahlung verknüpft.'
            : result.duplicate
              ? 'Dieses PDF wurde bereits aufgenommen. Die vorhandene Abrechnung wird geöffnet.'
              : 'PDF gespeichert. Nicht eindeutige Angaben bleiben unter Prüfen.',
      );
      setDropbox(result.duplicate ? 'off' : (result.dropboxCopy ?? 'off'));
      setRememberNote(rememberText(result.passwordRemember));
      if (result.automation?.groupId && ['booked', 'linked'].includes(result.automation.status)) {
        // Acknowledge the already committed financial group through the shared Undo/redo UI.
        // The earlier staging group is deliberately NOT the financial Undo target.
        const groupId = result.automation.groupId;
        await acknowledgeWrite(
          async () => ({ groupId }),
          () => 'Gehaltszettel automatisch gespeichert.',
        );
      }
      if (result.automation?.status === 'pruefen') {
        const reason = result.automation.reason;
        toast.show({
          message:
            reason === 'source_not_configured'
              ? 'PDF gespeichert. Bitte Gehaltskonto und Arbeitgeber/Absender einmal einrichten.'
              : reason === 'payroll_already_exists'
                ? 'PDF gespeichert. Eine Abrechnung ist bereits erfasst; bitte die Zuordnung unter Prüfen kontrollieren.'
                : 'PDF gespeichert. Auszahlung oder Angaben sind nicht eindeutig; bitte unter Prüfen kontrollieren.',
        });
      }
      onUploaded?.(result);
      await qc.invalidateQueries();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPassword('');
      setBusy(false);
      onBusyChange?.(false);
    }
  }
  const handedOff = useRef(false);
  useEffect(() => {
    if (!handoff || handedOff.current) return;
    handedOff.current = true;
    void upload(handoff.file, handoff.password ?? '', Boolean(handoff.remember));
    // Runs once per mounted instance; `upload` only reads current state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoff]);
  return (
    <div
      className="payslip-upload"
      role="region"
      aria-label="Gehaltszettel-PDF ablegen"
      aria-busy={busy}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
      }}
      onDrop={(event) => {
        event.preventDefault();
        receive(Array.from(event.dataTransfer.files));
      }}
    >
      <input
        ref={picker}
        id={pickerId}
        className="sr-only"
        tabIndex={-1}
        type="file"
        accept="application/pdf,.pdf"
        aria-label="Gehaltszettel-PDF auswählen"
        disabled={busy}
        onChange={(e) => {
          receive(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      {compact ? (
        <div hidden={!setupOpen} className="payslip-password-group">
          <h3>PDF-Passwort eingeben (optional)</h3>
          <PasswordFields
            legend="PDF-Passwort"
            password={password}
            remember={remember}
            disabled={busy}
            onPassword={setPassword}
            onRemember={setRemember}
          />
        </div>
      ) : (
        <details className="payslip-password-details">
          <summary>PDF-Passwort eingeben (optional)</summary>
          <PasswordFields
            legend="PDF-Passwort"
            password={password}
            remember={remember}
            disabled={busy}
            onPassword={setPassword}
            onRemember={setRemember}
          />
        </details>
      )}
      {/* One tab stop: the button. The label makes a click anywhere in the dashed area open the picker. */}
      <label className={compact ? 'payslip-compact-upload' : 'payslip-drop'} htmlFor={pickerId}>
        <Button
          variant={compact ? 'ghost' : 'primary'}
          size={compact ? 'sm' : 'md'}
          disabled={busy}
          aria-busy={busy}
          aria-label={compact ? 'PDF hochladen' : 'Gehaltszettel: PDF auswählen'}
          onClick={() => picker.current?.click()}
        >
          {busy ? 'Wird ausgewertet …' : compact ? 'PDF hochladen' : 'PDF auswählen'}
        </Button>
        {!compact && (
          <>
            <span>PDF · höchstens 15 MB{busy ? ' · Wird ausgewertet …' : ''}</span>
            <span className="payslip-drop-hint">
              PDF hier ablegen oder über den Button auswählen.
            </span>
            <span className="payslip-drop-hint-order">
              Passwort zuerst eingeben, dann PDF auswählen – der Upload startet sofort.
            </span>
          </>
        )}
      </label>
      {!compact && <PayslipUploadExplanation />}
      {message && <p role="status">{message}</p>}
      {message && dropbox === 'saved' && <p role="status">In Dropbox abgelegt</p>}
      {message && dropbox === 'failed' && (
        <p role="status">Dropbox-Ablage fehlgeschlagen – Datei liegt sicher in der App</p>
      )}
      {message && rememberNote && <p role="status">{rememberNote}</p>}
      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}
type Intake = {
  id: string;
  receiptId: string;
  document?: PayslipDocumentMetadata;
  /** Older responses may omit the live, persisted source association. */
  payout?: { payslipId: string; bookingId: string; accountId: string } | null;
  status: string;
  parsed: ParsedPayrollDocument & {
    unmappedWageTypes?: { code: string; label: string; amountCents: number }[];
  };
  payoutAccountId: string | null;
  proposedPayoutDate: string | null;
  accounts: SourceStatus['accounts'];
  matches: {
    id: string;
    date: string;
    amountCents: number;
    differenceCents: number;
    exact: boolean;
    splitPreview?: {
      status: 'eligible' | 'already_correct' | 'locked' | 'unavailable';
      token?: string;
      salaryCents?: number;
      reimbursementsCents?: number;
    };
  }[];
  proposedPayeeId: string | null;
  selectedExpectedOccurrenceId: string | null;
  expectedPayouts: {
    occurrenceId: string;
    paymentId: string;
    name: string;
    dueDate: string;
    amountCents: number;
    currency: string;
    accountId: string;
    payeeId: string | null;
    payeeName: string | null;
  }[];
  payees: { id: string; name: string }[];
};
const SECTION_GROUPS: { sections: string[]; heading: string }[] = [
  { sections: ['earning'], heading: 'Bezüge' },
  { sections: ['deduction'], heading: 'Abzüge' },
  { sections: ['reimbursement'], heading: 'Steuerfreie Erstattungen' },
  { sections: ['tax_adjustment', 'sv_adjustment'], heading: 'Korrekturen' },
];
/** Parsed lines grouped by section: label left, amount right in tabular figures. */
const KNOWN_SECTIONS = SECTION_GROUPS.flatMap((g) => g.sections);
function PayslipLines({
  lines,
}: {
  lines: { section: string; label: string; amountCents: number }[];
}) {
  return (
    <>
      {[
        ...SECTION_GROUPS,
        // Any section this view does not know is still shown, never dropped.
        {
          sections: lines.filter((l) => !KNOWN_SECTIONS.includes(l.section)).map((l) => l.section),
          heading: 'Weitere Zeilen',
        },
      ].map(({ sections, heading }) => {
        const rows = lines.filter((l) => sections.includes(l.section));
        if (!rows.length) return null;
        return (
          <table className="payslip-lines" key={heading}>
            <caption>{heading}</caption>
            <tbody>
              {rows.map((l, i) => (
                <tr key={i}>
                  <th scope="row">{l.label}</th>
                  <td>{eur(l.amountCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        );
      })}
    </>
  );
}
export function PayslipIntakeDetail({
  id,
  inline = false,
  duplicate = false,
  onMonth,
}: {
  id: string;
  /** Render the expanded review inside the upload dialog instead of opening another dialog. */
  inline?: boolean;
  duplicate?: boolean;
  /** Reports the parsed month (YYYY-MM) so the hosting dialog can title the review. */
  onMonth?: (month: string | null) => void;
}) {
  useAmountPrivacy();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [accountId, setAccountId] = useState<string>();
  const [payoutDate, setPayoutDate] = useState<string | null | undefined>();
  const [expectedOccurrenceId, setExpectedOccurrenceId] = useState<string | null | undefined>();
  const [payeeId, setPayeeId] = useState<string | null | undefined>();
  const [wageMappings, setWageMappings] = useState<Record<string, string>>({});
  const [acceptedSplitToken, setAcceptedSplitToken] = useState<string>();
  const [mappingPassword, setMappingPassword] = useState('');
  const query = useQuery({
    queryKey: ['payslip-intake', id, accountId, payoutDate, expectedOccurrenceId],
    queryFn: () => {
      const params = new URLSearchParams();
      if (accountId) params.set('accountId', accountId);
      if (payoutDate) params.set('payoutDate', payoutDate);
      // A deliberate empty selection must not reapply the server's initial sole-expectation default.
      if (expectedOccurrenceId !== undefined)
        params.set('expectedOccurrenceId', expectedOccurrenceId ?? 'none');
      return request<Intake>('GET', `${PATH}/${id}${params.size ? `?${params}` : ''}`);
    },
    enabled: inline || dialogOpen,
  });
  const [bookingId, setBookingId] = useState<string | undefined>(),
    [busy, setBusy] = useState(false),
    [password, setPassword] = useState(''),
    [remember, setRemember] = useState(false);
  const write = useBudgetWrite();
  const data = query.isSuccess && !query.isFetching ? query.data : undefined;
  const effectiveExpectedId =
    expectedOccurrenceId !== undefined ? expectedOccurrenceId : data?.selectedExpectedOccurrenceId;
  const match =
    bookingId ??
    (data?.matches.filter((m) => m.exact).length === 1
      ? data.matches.find((m) => m.exact)!.id
      : '');
  const p = data?.parsed,
    totals = p?.draft ? payrollTotals([p.draft]) : null;
  const parsedMonth = p?.draft?.month ?? null;
  useEffect(() => {
    onMonth?.(parsedMonth);
  }, [onMonth, parsedMonth]);
  const selectedMatch = data?.matches.find((m) => m.id === match);
  const splitPreview = selectedMatch?.splitPreview;
  const splitAccepted =
    splitPreview?.status === 'eligible' &&
    Boolean(splitPreview.token) &&
    acceptedSplitToken === splitPreview.token;
  const payoutAccount = data?.accounts.find((a) => a.id === data.payoutAccountId);
  const selectedExpectation = data?.expectedPayouts.find(
    (item) => item.occurrenceId === effectiveExpectedId,
  );
  const effectivePayeeId =
    payeeId !== undefined
      ? payeeId
      : expectedOccurrenceId === null
        ? null
        : (selectedExpectation?.payeeId ?? data?.proposedPayeeId ?? null);
  const effectiveDate =
    payoutDate !== undefined ? (payoutDate ?? '') : data?.proposedPayoutDate || '';
  const validEffectiveDate = (() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) return false;
    const date = new Date(`${effectiveDate}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === effectiveDate;
  })();
  const canConfirm = Boolean(
    p?.draft &&
    !(p.unmappedWageTypes?.length ?? 0) &&
    validEffectiveDate &&
    (match || payoutAccount) &&
    Math.abs(p.differenceCents ?? 2) <= 1 &&
    p.warnings.every((w) => w === 'Abrechnungsmonat nur aus dem Dateinamen erkannt.'),
  );
  async function act(action: 'confirm' | 'reject' | 'retry') {
    if (busy) return;
    setBusy(true);
    await write(
      () =>
        request<{ groupId: string }>(
          'POST',
          `${PATH}/${id}/${action === 'retry' ? 'retry' : 'decision'}`,
          action === 'retry'
            ? password
              ? { password, ...(remember ? { remember: true } : {}) }
              : {}
            : {
                action,
                bookingId: match || null,
                ...(action === 'confirm' && splitAccepted
                  ? { splitToken: splitPreview!.token }
                  : {}),
                ...(action === 'confirm' && payoutAccount
                  ? {
                      accountId: payoutAccount.id,
                      payoutDate: effectiveDate,
                      payeeId: effectivePayeeId,
                      ...(expectedOccurrenceId !== undefined
                        ? { expectedOccurrenceId }
                        : effectiveExpectedId
                          ? { expectedOccurrenceId: effectiveExpectedId }
                          : {}),
                    }
                  : {}),
              },
        ),
      () =>
        action === 'confirm'
          ? 'Gehaltszettel gespeichert.'
          : action === 'reject'
            ? 'Gehaltszettel verworfen.'
            : 'PDF erneut ausgewertet.',
    );
    if (action === 'retry') setPassword('');
    setBusy(false);
  }
  const [notePayslip, setNotePayslip] = useState('');
  async function markNotAPayslip() {
    if (busy) return;
    setBusy(true);
    await write(
      () =>
        request<{ groupId: string }>('POST', `${PATH}/${id}/not-a-payslip`, {
          ...(notePayslip.trim() ? { note: notePayslip.trim() } : {}),
        }),
      () => 'Als „Kein Gehaltszettel“ ausgeschlossen. Die Datei bleibt erhalten.',
    );
    setBusy(false);
  }
  async function saveMappings() {
    if (!data || busy) return;
    setBusy(true);
    await write(
      () =>
        request<Intake & { groupId: string }>('PUT', `${PATH}/${id}/mappings`, {
          wageTypes: Object.fromEntries(
            Object.entries(wageMappings).filter(([, section]) => Boolean(section)),
          ),
          ...(mappingPassword ? { password: mappingPassword } : {}),
        }),
      () => 'Lohnarten gespeichert und PDF neu ausgewertet.',
    );
    setMappingPassword('');
    setBusy(false);
  }
  const review = (
    <>
      {query.isFetching && <LoadingNote what="Gehaltszettel" />}
      {query.isError && (
        <ErrorNote what="Gehaltszettel" error={query.error} onRetry={() => void query.refetch()} />
      )}
      {data && (
        <>
          <p>{p && payslipDocumentTypeLabel(p.documentType)}</p>
          {data.document && (
            <p>
              <PayslipDocumentCaption document={data.document} />
            </p>
          )}
          {p?.warnings.map((w) => (
            <p key={w} role="status">
              {w}
            </p>
          ))}
          {p?.warnings.some((w) => w.startsWith('PDF-Passwort')) && (
            <PasswordFields
              legend="PDF-Passwort"
              password={password}
              remember={remember}
              disabled={busy || data.status !== 'pending'}
              onPassword={setPassword}
              onRemember={setRemember}
            />
          )}
          {totals && (
            <>
              <DimensionChain
                label="Zusammensetzung der Auszahlung"
                precision="cent"
                terms={[
                  { label: 'Brutto', value: cents(totals.grossCents) },
                  { label: 'SV', value: cents(totals.svCents), op: '-' },
                  { label: 'Lohnsteuer', value: cents(totals.taxCents), op: '-' },
                  { label: 'Abzüge', value: cents(totals.otherCents), op: '-' },
                  {
                    label: 'Steuerfreie Erstattungen',
                    value: cents(totals.reimbursementsCents),
                    op: '+',
                  },
                  ...(totals.calculatedNetCents !== totals.netCents
                    ? [
                        {
                          label: 'Summendifferenz',
                          value: cents(totals.calculatedNetCents - totals.netCents),
                          op: '-' as const,
                        },
                      ]
                    : []),
                  { label: 'Auszahlung', value: cents(totals.netCents), op: '=' },
                ]}
              />
              <dl className="source-status">
                {[
                  ['Brutto', totals.grossCents],
                  ['SV-DN inkl. Aufrollung', totals.svCents],
                  ['Lohnsteuer inkl. Aufrollung', totals.taxCents],
                  ['Sonstige Abzüge', totals.otherCents],
                  ['Steuerfreie Erstattungen', totals.reimbursementsCents],
                  ['Auszahlung', totals.netCents],
                  ['Summendifferenz', p!.differenceCents!],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{eur(value as number)}</dd>
                  </div>
                ))}
              </dl>
              <p>
                Summenprüfung:{' '}
                {Math.abs(p!.differenceCents!) <= 1 ? 'innerhalb 1 Cent' : 'abweichend'}
                {Math.abs(p!.differenceCents!) === 1
                  ? ' · 1 Cent wird als Rundungszeile gespeichert.'
                  : ''}
              </p>
              <PayslipLines lines={p?.draft?.lines ?? []} />
              <Field label="Auszahlungskonto">
                {({ id: fieldId }) => (
                  <Select
                    id={fieldId}
                    value={data.payoutAccountId ?? ''}
                    title={payoutAccount?.name ?? 'Konto auswählen'}
                    disabled={busy}
                    onChange={(e) => {
                      setAccountId(e.target.value);
                      setBookingId(undefined);
                    }}
                  >
                    <option value="" disabled>
                      Konto auswählen
                    </option>
                    <AccountOptions accounts={data.accounts} />
                  </Select>
                )}
              </Field>
              <div className="payslip-review-fields">
                <Field label="Auszahlungsdatum">
                  {({ id: fieldId }) => (
                    <TextInput
                      id={fieldId}
                      type="date"
                      value={effectiveDate}
                      disabled={busy}
                      onChange={(e) => {
                        setPayoutDate(e.target.value || null);
                        setBookingId(undefined);
                      }}
                    />
                  )}
                </Field>
                <Field label="Gehalts-Erwartung">
                  {({ id: fieldId }) => (
                    <Select
                      id={fieldId}
                      value={effectiveExpectedId ?? ''}
                      title={
                        selectedExpectation
                          ? `${selectedExpectation.name} · ${longDay(selectedExpectation.dueDate)} · ${eur(selectedExpectation.amountCents)}`
                          : 'Keine auswählen'
                      }
                      disabled={busy}
                      onChange={(e) => {
                        setExpectedOccurrenceId(e.target.value || null);
                        setPayoutDate(undefined);
                        setBookingId(undefined);
                      }}
                    >
                      <option value="">Keine auswählen</option>
                      {data.expectedPayouts.map((item) => (
                        <option value={item.occurrenceId} key={item.occurrenceId}>
                          {item.name} · {longDay(item.dueDate)} · {eur(item.amountCents)}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Von">
                  {({ id: fieldId }) => (
                    <Select
                      id={fieldId}
                      value={effectivePayeeId ?? ''}
                      title={
                        data.payees.find((payee) => payee.id === effectivePayeeId)?.name ??
                        'Kein Zahlungspartner'
                      }
                      disabled={busy}
                      onChange={(e) => setPayeeId(e.target.value || null)}
                    >
                      <option value="">Kein Zahlungspartner</option>
                      {data.payees.map((payee) => (
                        <option value={payee.id} key={payee.id}>
                          {payee.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              </div>
              {!validEffectiveDate && <p>Bitte ein gültiges Auszahlungsdatum eintragen.</p>}
              {(p?.unmappedWageTypes?.length ?? 0) > 0 && (
                <section aria-label="Unbekannte Lohnarten">
                  <h3>Unbekannte Lohnarten zuordnen</h3>
                  <p>Die Auswertung wird erst nach der Zuordnung erneut gerechnet.</p>
                  {p!.unmappedWageTypes!.map((item) => (
                    <Field
                      key={item.code}
                      label={`${item.label} (${item.code}) · ${eur(item.amountCents)}`}
                    >
                      {({ id: fieldId }) => (
                        <Select
                          id={fieldId}
                          value={wageMappings[item.code] ?? ''}
                          onChange={(e) =>
                            setWageMappings({ ...wageMappings, [item.code]: e.target.value })
                          }
                        >
                          <option value="">Zuordnung auswählen</option>
                          {[
                            ['earning', 'Bezüge'],
                            ['deduction', 'Abzüge'],
                            ['reimbursement', 'Steuerfreie Erstattungen'],
                            ['tax_adjustment', 'Lohnsteuer'],
                            ['sv_adjustment', 'Sozialversicherung'],
                          ].map(([section, label]) => (
                            <option key={section} value={section}>
                              {label}
                            </option>
                          ))}
                        </Select>
                      )}
                    </Field>
                  ))}
                  <Field label="PDF-Passwort für erneute Auswertung (optional)">
                    {({ id: fieldId }) => (
                      <TextInput
                        id={fieldId}
                        type="password"
                        autoComplete="off"
                        maxLength={256}
                        value={mappingPassword}
                        disabled={busy}
                        onChange={(e) => setMappingPassword(e.target.value)}
                      />
                    )}
                  </Field>
                  <Button
                    variant="primary"
                    disabled={
                      busy || p!.unmappedWageTypes!.some((item) => !wageMappings[item.code])
                    }
                    onClick={() => void saveMappings()}
                  >
                    Zuordnen und neu auswerten
                  </Button>
                </section>
              )}
              <Field label="Gehaltsbuchung (±5 Tage)">
                {({ id: fieldId }) => (
                  <Select
                    id={fieldId}
                    value={match}
                    title={
                      selectedMatch
                        ? `${longDay(selectedMatch.date)} · ${eur(selectedMatch.amountCents)} · Differenz ${eur(selectedMatch.differenceCents)}`
                        : payoutAccount?.type === 'cash'
                          ? 'Neue Auszahlung bestätigen'
                          : 'Neue Auszahlung vormerken'
                    }
                    disabled={busy}
                    onChange={(e) => setBookingId(e.target.value)}
                  >
                    <option value="">
                      {payoutAccount?.type === 'cash'
                        ? 'Neue Auszahlung bestätigen'
                        : 'Neue Auszahlung vormerken'}
                    </option>
                    {data.matches.map((m) => (
                      <option value={m.id} key={m.id}>
                        {longDay(m.date)} · {eur(m.amountCents)} · Differenz{' '}
                        {eur(m.differenceCents)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              {splitPreview?.status === 'eligible' && data.status === 'pending' && (
                <div>
                  <label className="check-row">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={splitAccepted}
                      onChange={(event) =>
                        setAcceptedSplitToken(event.target.checked ? splitPreview.token : undefined)
                      }
                    />
                    Vorhandene Auszahlung ausdrücklich in Gehalt und steuerfreie Erstattungen
                    aufteilen
                  </label>
                  <p className="panel-sub">
                    Gehalt{' '}
                    <span className="payslip-split-amount">{eur(splitPreview.salaryCents!)}</span> ·
                    steuerfreie Erstattungen{' '}
                    <span className="payslip-split-amount">
                      {eur(splitPreview.reimbursementsCents!)}
                    </span>
                    . Gesamtbetrag, Konto, Datum und Status bleiben erhalten. Aufteilung und
                    Verknüpfung gehören zu einer Rücknahme.
                  </p>
                </div>
              )}
            </>
          )}
        </>
      )}
    </>
  );
  const confirmSentence = selectedMatch
    ? splitAccepted
      ? 'Die nachgewiesene ursprüngliche Auszahlung wird aufgeteilt und verknüpft.'
      : 'Die vorhandene Buchung wird verknüpft. Ihre Zuordnung bleibt erhalten.'
    : payoutAccount?.type === 'cash'
      ? 'Die neue Bargeldauszahlung wird sofort bestätigt.'
      : 'Die neue Auszahlung wird vorgemerkt. Gehalt und steuerfreie Erstattungen werden getrennt zugeordnet.';
  const pending = data?.status === 'pending';
  const documentReview = (
    <div className="payslip-review-layout">
      <div className="payslip-document-review">
        <div className="payslip-document-original">
          {data && (
            <ReceiptPdfPreview
              key={`${id}:${data.receiptId}:${accountId ?? data.payoutAccountId ?? ''}`}
              receiptId={data.receiptId}
              visible={inline || dialogOpen}
            />
          )}
        </div>
        <div className="payslip-document-fields">{review}</div>
      </div>
      {data && totals && (
        <section className="payslip-review-summary" aria-label="Zusammenfassung">
          <dl>
            <div>
              <dt>Erwarteter Bezug</dt>
              <dd>
                {selectedExpectation
                  ? `${eur(selectedExpectation.amountCents)} · ${selectedExpectation.name} am ${longDay(selectedExpectation.dueDate)}${selectedExpectation.payeeName ? ` · Von ${selectedExpectation.payeeName}` : ''}`
                  : 'Keine Erwartung gewählt'}
              </dd>
            </div>
            <div>
              <dt>Auszahlung laut Gehaltszettel</dt>
              <dd>{eur(totals.netCents)}</dd>
            </div>
            {selectedMatch && (
              <div>
                <dt>Gewählte Buchung</dt>
                <dd>
                  {eur(selectedMatch.amountCents)} · Differenz zur Auszahlung{' '}
                  {eur(selectedMatch.differenceCents)}
                </dd>
              </div>
            )}
            <div>
              <dt>Differenz</dt>
              <dd>
                {selectedExpectation ? eur(selectedExpectation.amountCents - totals.netCents) : '–'}
              </dd>
            </div>
          </dl>
          {!data.matches.length && (
            <p>
              Keine Gehaltsbuchung im Zeitfenster gefunden. Nach der Bestätigung wird die Auszahlung
              auf dem gewählten Konto gebucht.
            </p>
          )}
          {splitPreview?.status === 'locked' && (
            <p className="panel-sub">
              Diese Auszahlung ist geprüft. Sie wird nur verknüpft; ihre Aufteilung bleibt erhalten.
            </p>
          )}
          {splitPreview?.status === 'unavailable' && (
            <p className="panel-sub">
              Eine unveränderte ursprüngliche Zuordnung ist nicht vollständig nachgewiesen. Die
              Auszahlung wird nur verknüpft; bestehende Korrekturen und Zuordnungen bleiben
              erhalten.
            </p>
          )}
          <p>{confirmSentence}</p>
        </section>
      )}
      {data && (
        <div className="payslip-review-actions">
          <div className="payslip-review-actions-secondary">
            <Button variant="ghost" disabled={busy || !pending} onClick={() => void act('retry')}>
              Erneut auswerten
            </Button>
            <a className="btn btn-ghost" href={`/api/receipts/${data.receiptId}/download`}>
              Original-PDF herunterladen
            </a>
            {data.status === 'confirmed' && data.payout && (
              <a
                className="btn btn-ghost"
                href={`/konten/buchungen?konto=${encodeURIComponent(data.payout.accountId)}&buchung=${encodeURIComponent(data.payout.bookingId)}`}
              >
                Gespeicherte Auszahlung öffnen
              </a>
            )}
          </div>
          <div className="payslip-review-actions-primary">
            {pending && p?.documentType === 'unknown' && (
              <>
                <Field label="Notiz (optional)">
                  {({ id: noteId }) => (
                    <TextInput
                      id={noteId}
                      maxLength={200}
                      value={notePayslip}
                      disabled={busy}
                      onChange={(e) => setNotePayslip(e.target.value)}
                    />
                  )}
                </Field>
                <Button variant="ghost" disabled={busy} onClick={() => void markNotAPayslip()}>
                  Kein Gehaltszettel
                </Button>
              </>
            )}
            <Button variant="ghost" disabled={busy || !pending} onClick={() => void act('reject')}>
              Ablehnen
            </Button>
            <Button
              variant="primary"
              disabled={busy || !canConfirm || !pending}
              onClick={() => void act('confirm')}
            >
              Bestätigen
            </Button>
          </div>
        </div>
      )}
    </div>
  );
  if (inline)
    return (
      <section className="payslip-intake-review" aria-label="Gehaltszettelprüfung">
        {duplicate && (
          <p role="status">Duplikat erkannt. Die bestehende Abrechnung wird angezeigt.</p>
        )}
        {!duplicate && (
          <p role="status">
            {data?.status === 'confirmed'
              ? 'Gehaltszettel gespeichert.'
              : 'PDF gespeichert. Offene Angaben bitte prüfen.'}
          </p>
        )}
        {documentReview}
      </section>
    );
  return (
    <>
      <Button variant="ghost" onClick={() => setDialogOpen(true)}>
        Gehaltszettel prüfen
      </Button>
      <WideDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title="Gehaltszettel prüfen"
        beforeClose={() => !busy}
      >
        <div className="payslip-review-dialog">{documentReview}</div>
      </WideDialog>
    </>
  );
}
type SourceStatus = {
  accounts: Pick<AccountRow, 'id' | 'name' | 'type' | 'onBudget' | 'sortOrder' | 'closedAt'>[];
  passwordSet: boolean;
  passwordSource: 'app' | 'server' | null;
  passwordRememberAvailable: boolean;
  dropboxConnected: boolean;
  dropboxConfigured: boolean;
  dropboxWrite: boolean;
  lastScanAt: string | null;
  filesFound: number;
  errors: number;
  errorCode?: string | null;
  config: PayslipSourceConfig;
  payees?: { id: string; name: string }[];
};
export function PayslipUploadExplanation() {
  return (
    <p>
      Mit eingerichteter Gehaltsquelle werden eindeutige neue Gehaltszettel automatisch gespeichert
      und passende Auszahlungen verknüpft. Neue Auszahlungen werden vorgemerkt (Bargeld bestätigt).
      Unklare Angaben bleiben unter Prüfen.
    </p>
  );
}

export function PayslipSourceSection() {
  const query = useQuery({
    queryKey: ['payslip-source'],
    queryFn: () => request<SourceStatus>('GET', PATH + '/status'),
  });
  return (
    <section className="data-source-section" aria-labelledby="payslip-source-title">
      <SectionHead id="payslip-source-title" title="Gehaltszettel" />
      {query.isFetching && <LoadingNote what="Gehaltszettel-Datenquelle" />}
      {query.isError && (
        <ErrorNote
          what="Gehaltszettel-Datenquelle"
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      )}
      {query.isSuccess && !query.isFetching && (
        <>
          <dl className="source-status">
            <div>
              <dt>PDF-Passwort hinterlegt</dt>
              <dd>
                {query.data.passwordSource === 'app'
                  ? 'ja (in der App)'
                  : query.data.passwordSource === 'server'
                    ? 'ja (Server)'
                    : 'nein'}
                <small> · Server-Geheimnis PAYSLIP_PDF_PASSWORD</small>
              </dd>
            </div>
            <div>
              <dt>Uploads werden in Dropbox abgelegt</dt>
              <dd>{query.data.dropboxWrite ? 'ja' : 'nein'}</dd>
            </div>
            <div>
              <dt>Dropbox verbunden</dt>
              <dd>
                {query.data.dropboxConnected ? 'ja' : 'nein'}
                {query.data.dropboxConfigured && !query.data.dropboxConnected
                  ? query.data.errorCode && query.data.errorCode !== 'document_warning'
                    ? ` · Abruf fehlgeschlagen (${query.data.errorCode})`
                    : ' · wartet auf erfolgreichen Scan'
                  : ''}
              </dd>
            </div>
            <div>
              <dt>Letzter Scanversuch</dt>
              <dd>{sourceDate(query.data.lastScanAt)}</dd>
            </div>
            <div>
              <dt>Beim letzten Scanversuch gefunden</dt>
              <dd>
                {query.data.filesFound}
                {query.data.errorCode && query.data.errorCode !== 'document_warning'
                  ? ' · Auflistung nicht abgeschlossen'
                  : ''}
              </dd>
            </div>
            <div>
              <dt>Fehler / Warnungen</dt>
              <dd>{query.data.errors}</dd>
            </div>
          </dl>
          <ExcludedNonPayslips />
          <PayslipPasswordControls
            source={query.data.passwordSource}
            available={query.data.passwordRememberAvailable}
          />
          <PayslipSourceForm
            initial={query.data.config}
            accounts={query.data.accounts}
            payees={query.data.payees ?? []}
          />
        </>
      )}
      <p>Dropbox wird nachts gelesen. PDFs erscheinen zur Bestätigung unter Prüfen.</p>
    </section>
  );
}
type ExcludedDocument = {
  id: string;
  originalFilename: string | null;
  note: string | null;
  excludedAt: string;
};
/** PDFs the owner excluded with "Kein Gehaltszettel": kept, never imported, can be re-included. */
function ExcludedNonPayslips() {
  const query = useQuery({
      queryKey: ['payslip-source', 'excluded'],
      queryFn: () => request<{ items: ExcludedDocument[] }>('GET', PATH + '/excluded'),
    }),
    write = useBudgetWrite();
  const items = query.data?.items ?? [];
  if (!items.length) return null;
  return (
    <div className="payslip-excluded">
      <h4>Kein Gehaltszettel (ausgeschlossen)</h4>
      <ul>
        {items.map((d) => (
          <li key={d.id}>
            <span>
              {maskMoneyText(d.originalFilename ?? 'Dateiname nicht verfügbar')}
              {d.note ? ` · ${d.note}` : ''} · {sourceDate(d.excludedAt)}
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                void write(
                  () => request<{ groupId: string }>('POST', `${PATH}/${d.id}/reinclude`, {}),
                  () => 'Wieder einbezogen: Die Aufgabe steht wieder unter Prüfen.',
                )
              }
            >
              Wieder einbeziehen
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
function PayslipPasswordControls({
  source,
  available,
}: {
  source: 'app' | 'server' | null;
  available: boolean;
}) {
  const [editing, setEditing] = useState(false),
    [password, setPassword] = useState(''),
    [busy, setBusy] = useState(false),
    qc = useQueryClient(),
    toast = useToast();
  async function run(action: () => Promise<unknown>, done: string) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
      setPassword('');
      setEditing(false);
      await qc.invalidateQueries({ queryKey: ['payslip-source'] });
      toast.show({ message: done });
    } catch (e) {
      toast.show({ message: errorText(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="payslip-password-controls">
      {!available && (
        <p>Passwort merken ist deaktiviert: Am Server ist BUDGET_PEPPER nicht gesetzt.</p>
      )}
      {editing ? (
        <div className="sources-actions">
          <Field label="Neues PDF-Passwort">
            {({ id }) => (
              <TextInput
                id={id}
                type="password"
                autoComplete="off"
                maxLength={256}
                value={password}
                disabled={busy}
                onChange={(e) => setPassword(e.target.value)}
              />
            )}
          </Field>
          <Button
            variant="primary"
            disabled={busy || !password}
            onClick={() =>
              void run(
                () => request('PUT', PATH + '/password', { password }),
                'Passwort gespeichert. Es wird beim nächsten Upload geprüft.',
              )
            }
          >
            Speichern
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => setEditing(false)}>
            Abbrechen
          </Button>
        </div>
      ) : (
        <div className="sources-actions">
          <Button variant="ghost" disabled={!available} onClick={() => setEditing(true)}>
            Passwort ändern
          </Button>
          {source === 'app' && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void run(() => request('DELETE', PATH + '/password'), 'Passwort vergessen.')
              }
            >
              Vergessen
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
const WAGE_LABELS = {
  earning: 'Bezug (in Brutto enthalten)',
  deduction: 'Sonstiger Abzug',
  reimbursement: 'Steuerfreie Erstattung',
  tax_adjustment: 'Lohnsteuer-Aufrollung',
  sv_adjustment: 'SV-Aufrollung',
} as const;
function PayslipSourceForm({
  initial,
  accounts,
  payees,
}: {
  initial: PayslipSourceConfig;
  accounts: SourceStatus['accounts'];
  payees: { id: string; name: string }[];
}) {
  const [salaryAccountId, setAccount] = useState(initial.salaryAccountId ?? '');
  const [automaticPayeeId, setAutomaticPayee] = useState(initial.automation?.payeeId ?? '');
  const [rows, setRows] = useState(() =>
    Object.entries(initial.wageTypes).map(([code, type]) => ({ code, type })),
  );
  const [busy, setBusy] = useState(false);
  const write = useBudgetWrite(),
    toast = useToast();
  const save = async () => {
    if (busy) return;
    if (
      rows.some((r) => !/^\d{1,8}$/.test(r.code)) ||
      new Set(rows.map((r) => r.code)).size !== rows.length
    ) {
      toast.show({
        message: 'Jede Lohnart muss eine eindeutige Nummer mit höchstens 8 Stellen sein.',
      });
      return;
    }
    setBusy(true);
    await write(
      () =>
        request<{ groupId: string }>('PUT', PATH + '/config', {
          salaryAccountId: salaryAccountId || null,
          ...(automaticPayeeId ? { automation: { payeeId: automaticPayeeId } } : {}),
          wageTypes: Object.fromEntries(rows.map((r) => [r.code, r.type])),
        }),
      () => 'Gehaltsquelle gespeichert.',
    );
    setBusy(false);
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Field label="Gehaltskonto">
        {({ id }) => (
          <Select
            id={id}
            value={salaryAccountId}
            disabled={busy}
            onChange={(e) => setAccount(e.target.value)}
          >
            <option value="">Kein Konto gewählt</option>
            <AccountOptions accounts={accounts} keepId={salaryAccountId} />
          </Select>
        )}
      </Field>
      <Field label="Arbeitgeber / Absender für automatische Gehaltszettel">
        {({ id }) => (
          <Select
            id={id}
            value={automaticPayeeId}
            disabled={busy}
            onChange={(event) => setAutomaticPayee(event.target.value)}
          >
            <option value="">Automatische Speicherung aus</option>
            {payees.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <p>
        Einmal dem Gehaltskonto und einem vorhandenen Absender zuordnen. Nur eindeutig validierte
        neue Uploads werden automatisch gespeichert; bestehende Buchungen bleiben unverändert.
      </p>
      <p>
        Lohnarten aus dem Dokument zuordnen. Bezüge sind bereits in der Bruttosumme enthalten.
        Aufrollungen behalten ihr Vorzeichen.
      </p>
      {rows.map((row, i) => (
        <div className="sources-actions" key={i}>
          <Field label={`Lohnart ${i + 1}`}>
            {({ id }) => (
              <TextInput
                id={id}
                inputMode="numeric"
                value={row.code}
                maxLength={8}
                disabled={busy}
                onChange={(e) =>
                  setRows(rows.map((r, j) => (j === i ? { ...r, code: e.target.value } : r)))
                }
              />
            )}
          </Field>
          <Field label={`Typ ${i + 1}`}>
            {({ id }) => (
              <Select
                id={id}
                value={row.type}
                disabled={busy}
                onChange={(e) =>
                  setRows(
                    rows.map((r, j) =>
                      j === i ? { ...r, type: e.target.value as typeof row.type } : r,
                    ),
                  )
                }
              >
                {Object.entries(WAGE_LABELS).map(([type, label]) => (
                  <option key={type} value={type}>
                    {label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => setRows(rows.filter((_, j) => j !== i))}
          >
            Lohnart {i + 1} entfernen
          </Button>
        </div>
      ))}
      <div className="sources-actions">
        <Button
          variant="ghost"
          disabled={busy || rows.length >= 200}
          onClick={() => setRows([...rows, { code: '', type: 'reimbursement' }])}
        >
          Lohnart hinzufügen
        </Button>
        <Button variant="primary" type="submit" disabled={busy}>
          Zuordnung speichern
        </Button>
      </div>
      <p>Nach Änderungen das PDF unter Prüfen erneut auswerten.</p>
    </form>
  );
}
