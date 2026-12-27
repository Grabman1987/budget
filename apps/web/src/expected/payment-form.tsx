import { useAmountPrivacy, AmountInput, Field, Segmented, Select, TextInput } from '@budget/ui';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { AccountOptions } from '../ledger/account-options';
import { accountsQuery, lookupsQuery, payeesQuery } from '../ledger/queries';
import type { AmountSource, DateShift, ExpectedKind, Rhythm } from './api';
import {
  DATE_PRESETS,
  applyDatePreset,
  matchingDatePreset,
  needsMonthStart,
  type DatePresetId,
  type DraftErrors,
  type DraftField,
  type PaymentDraft,
} from './payment-draft';

const KINDS = [
  { value: 'outflow', label: 'Ausgabe' },
  { value: 'inflow', label: 'Einnahme' },
] as const;
const RHYTHMS: ReadonlyArray<{ value: Rhythm; label: string }> = [
  { value: 'weekly', label: 'wöchentlich' },
  { value: 'monthly', label: 'monatlich' },
  { value: 'quarterly', label: 'vierteljährlich' },
  { value: 'semiannual', label: 'halbjährlich' },
  { value: 'yearly', label: 'jährlich' },
];
const SHIFTS: ReadonlyArray<{ value: DateShift; label: string }> = [
  { value: 'none', label: 'nicht verschieben' },
  { value: 'before', label: 'auf den Werktag davor' },
  { value: 'after', label: 'auf den Werktag danach' },
];
const AMOUNT_SOURCES: ReadonlyArray<{ value: AmountSource; label: string }> = [
  { value: 'fixed', label: 'fix' },
  { value: 'card_balance', label: 'Kartensaldo' },
  { value: 'statement', label: 'letzte Abrechnung' },
];
const MONTHS = [
  'Jänner',
  'Februar',
  'März',
  'April',
  'Mai',
  'Juni',
  'Juli',
  'August',
  'September',
  'Oktober',
  'November',
  'Dezember',
];
const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF'];

/**
 * Every field of an expected payment. Creating adds the first version (amount, optional range,
 * currency, valid from); an existing payment never edits amounts here (that is a new version).
 */
export function PaymentForm({
  draft,
  errors,
  creating,
  statementMissing = false,
  onChange,
}: {
  draft: PaymentDraft;
  errors: DraftErrors;
  creating: boolean;
  /** The payment asks for a statement, but none of this card is confirmed. */
  statementMissing?: boolean;
  onChange: <K extends DraftField>(key: K, value: PaymentDraft[K]) => void;
}) {
  useAmountPrivacy();
  const accounts = useQuery(accountsQuery()).data?.accounts.filter((a) => !a.closedAt) ?? [];
  const lookups = useQuery(lookupsQuery()).data;
  const payees = useQuery(payeesQuery()).data?.payees ?? [];
  const inflow = draft.kind === 'inflow';
  const categories = (lookups?.categories ?? []).filter(
    (c) => c.kind !== 'income' && c.kind !== 'card_payment',
  );
  const text = (
    key: DraftField,
    label: string,
    extra: Partial<React.ComponentProps<'input'>> = {},
  ) => (
    <Field label={label} error={errors[key]}>
      {({ id, describedBy, invalid }) => (
        <TextInput
          id={id}
          value={draft[key]}
          aria-describedby={describedBy}
          aria-invalid={invalid}
          onChange={(e) => onChange(key, e.target.value as never)}
          {...extra}
        />
      )}
    </Field>
  );
  const pick = (
    key: DraftField,
    label: string,
    options: ReadonlyArray<{ value: string; label: string }>,
    empty?: string,
    children?: ReactNode,
  ) => (
    <Field label={label} error={errors[key]}>
      {({ id, describedBy, invalid }) => (
        <Select
          id={id}
          value={draft[key]}
          aria-describedby={describedBy}
          aria-invalid={invalid}
          onChange={(e) => onChange(key, e.target.value as never)}
        >
          {empty !== undefined && <option value="">{empty}</option>}
          {children ??
            options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
        </Select>
      )}
    </Field>
  );

  return (
    <>
      <Segmented
        label="Art der Zahlung"
        options={KINDS}
        value={draft.kind}
        onChange={(kind: ExpectedKind) => onChange('kind', kind)}
        stretch
      />
      {text('name', 'Name', { autoComplete: 'off' })}
      {creating && (
        <fieldset className="kform-set xp-set">
          <legend>Erster Betrag</legend>
          <AmountInput
            label="Betrag"
            value={draft.amount}
            onChange={(v) => onChange('amount', v)}
            sign={inflow ? '+' : '−'}
            error={errors.amount}
          />
          <AmountInput
            label="bis (optional)"
            value={draft.amountMax}
            onChange={(v) => onChange('amountMax', v)}
            error={errors.amountMax}
          />
          <div className="kform-pair">
            {pick(
              'currency',
              'Währung',
              CURRENCIES.map((c) => ({ value: c, label: c })),
            )}
            {text('validFrom', 'Gilt ab', { type: 'date' })}
          </div>
        </fieldset>
      )}
      <fieldset className="kform-set xp-set">
        <legend>Zuordnung</legend>
        {pick(
          'accountId',
          'Konto',
          [],
          'Kein Konto festgelegt',
          <AccountOptions accounts={accounts} />,
        )}
        {!inflow &&
          pick(
            'targetAccountId',
            'Zielkonto (nur bei Umbuchung)',
            [],
            'Keine Umbuchung',
            <AccountOptions accounts={accounts} />,
          )}
        {!inflow &&
          accounts.find((a) => a.id === draft.targetAccountId)?.type === 'credit_card' &&
          pick('amountSource', 'Betrag', AMOUNT_SOURCES)}
        {statementMissing && draft.amountSource === 'statement' && (
          <p className="field-hint">Noch keine bestätigte Abrechnung: es gilt der fixe Betrag.</p>
        )}
        {pick(
          'payeeId',
          inflow ? 'Absender' : 'Empfänger',
          payees.map((p) => ({ value: p.id, label: p.name })),
          'Kein Empfänger festgelegt',
        )}
        {inflow
          ? pick(
              'incomeTypeId',
              'Einkommensart',
              (lookups?.incomeTypes ?? []).map((t) => ({ value: t.id, label: t.name })),
              'Keine Einkommensart',
            )
          : pick(
              'categoryId',
              'Kategorie',
              categories.map((c) => ({ value: c.id, label: c.name })),
              'Keine Kategorie',
            )}
        <div className="kform-pair">
          {pick(
            'contactId',
            'Kontakt',
            (lookups?.contacts ?? [])
              .filter((c) => !c.archived || c.id === draft.contactId)
              .map((c) => ({ value: c.id, label: c.name })),
            'Kein Kontakt',
          )}
          <AmountInput
            label="Anteil Kontakt in €"
            value={draft.shareAmount}
            onChange={(v) => onChange('shareAmount', v)}
            error={errors.shareAmount}
          />
        </div>
      </fieldset>
      <fieldset className="kform-set xp-set">
        <legend>Rhythmus</legend>
        <Field label="Vorlage">
          {({ id }) => (
            <Select
              id={id}
              value={matchingDatePreset(draft) ?? ''}
              onChange={(e) => {
                const next = applyDatePreset(draft, e.target.value as DatePresetId);
                for (const key of ['rhythm', 'dueDay', 'dueMonth', 'dateShift'] as const)
                  if (next[key] !== draft[key]) onChange(key, next[key]);
              }}
            >
              <option value="">Eigene Einstellung</option>
              {DATE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {inflow && (
          <p className="field-hint">
            Fällt ein Gehalt einmal aus, lässt es sich später in der Prognose oder in Plan ›
            Erwartet streichen, ohne die Regel zu ändern. Eine Ersatzleistung wird wie jede Einnahme
            gebucht, sobald sie eingeht.
          </p>
        )}
        <div className="kform-pair">
          {pick('rhythm', 'Rhythmus', RHYTHMS)}
          {text('dueDay', 'Fälligkeitstag', { inputMode: 'numeric' })}
        </div>
        {draft.rhythm === 'monthly' &&
          text('intervalMonths', 'Alle … Monate', { inputMode: 'numeric', placeholder: '1' })}
        {draft.rhythm === 'weekly' &&
          text('intervalWeeks', 'Alle … Wochen', { inputMode: 'numeric', placeholder: '1' })}
        {draft.rhythm === 'weekly' && (
          <p className="field-hint">
            1 = jede Woche, 2 = alle 2 Wochen (z. B. ein Gehalt im Zwei-Wochen-Rhythmus). Gerechnet
            ab dem Startdatum.
          </p>
        )}
        {draft.rhythm !== 'monthly' &&
          draft.rhythm !== 'weekly' &&
          pick(
            'dueMonth',
            draft.rhythm === 'yearly' ? 'Fälligkeitsmonat' : 'Erster Monat im Zyklus',
            MONTHS.map((m, i) => ({ value: String(i + 1), label: m })),
            'Monat wählen',
          )}
        <p className="field-hint">Tag 31 heißt: der letzte Tag des Monats.</p>
        {pick('dateShift', 'Wochenende und Feiertag', SHIFTS)}
        <div className="kform-pair">
          {text('startDate', needsMonthStart(draft) ? 'Start (Pflichtfeld)' : 'Start', {
            type: 'date',
            required: needsMonthStart(draft),
          })}
          {text('endDate', 'Letzte Fälligkeit einschließlich', {
            type: 'date',
            readOnly: !creating,
          })}
        </div>
        {!creating && (
          <p className="field-hint">
            Das bestehende Enddatum ist hier schreibgeschützt. Zum Ändern die Aktion „Beenden ab“
            verwenden; eine solche Endaktion lässt sich über „Rückgängig“ zurücknehmen.
          </p>
        )}
      </fieldset>
      <fieldset className="kform-set xp-set">
        <legend>Abgleich mit Buchungen</legend>
        <AmountInput
          label="Betragstoleranz"
          value={draft.tolerance}
          onChange={(v) => onChange('tolerance', v)}
          error={errors.tolerance}
        />
        {text('windowDays', 'Zeitfenster in Tagen', { inputMode: 'numeric' })}
      </fieldset>
      {text('note', 'Notiz')}
    </>
  );
}
