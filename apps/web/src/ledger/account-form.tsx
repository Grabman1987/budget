import {
  useAmountPrivacy,
  AmountInput,
  Button,
  Field,
  Select,
  Switch,
  TextInput,
  useToast,
  maskMoneyText,
} from '@budget/ui';
import {
  ACCOUNT_PURPOSES,
  accountPurpose,
  purposeHasOverdraft,
  type AccountPurpose,
  parseAmount,
  todayInVienna,
} from '@budget/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { createAccount, undoGroup, type AccountInput } from './api';
import { ACCOUNT_TYPE_LABEL, errorText } from './labels';
import { accountsQuery, LEDGER_KEY } from './queries';
import { ACCOUNT_TYPES, type AccountType } from './types';
import { AccountFormDialog } from './account-form-dialog';
import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import { SettingsDraftGuard } from '../pages/settings-draft-guard';

/** Types that can never be budget accounts (server rule); the switch is off and locked. */
const TRACKING_ONLY: ReadonlySet<AccountType> = new Set([
  'loan',
  'brokerage',
  'crypto',
  'p2p',
  'receivable',
  'other_asset',
  'other_liability',
]);
const DEFAULT_ON_BUDGET: Partial<Record<AccountType, boolean>> = {
  checking: true,
  cash: true,
  savings: true,
  credit_card: true,
};

/** Purpose labels share the account create and edit forms. */
export const PURPOSE_LABEL: Record<AccountPurpose, string> = {
  cash: 'Bargeld',
  salary: 'Gehaltskonto',
  settlement: 'Verrechnung',
  investment: 'Investmentkonto',
  other: 'Sonstiges',
};

export function PurposeField({
  value,
  onChange,
}: {
  value: AccountPurpose;
  onChange: (value: AccountPurpose) => void;
}) {
  return (
    <Field label="Zweck">
      {({ id }) => (
        <Select id={id} value={value} onChange={(e) => onChange(e.target.value as AccountPurpose)}>
          {ACCOUNT_PURPOSES.map((purpose) => (
            <option key={purpose} value={purpose}>
              {PURPOSE_LABEL[purpose]}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}
const hasCreditLimit = (t: AccountType) => t === 'credit_card';
export const hasRate = (t: AccountType) =>
  ['checking', 'credit_card', 'savings', 'loan', 'other_liability'].includes(t);
const hasTerm = (t: AccountType) => t === 'loan';
const hasFee = (t: AccountType) => t === 'checking' || t === 'credit_card';

/** `3,5` (percent) to basis points; `null` when empty, `NaN` when not a number. */
export function percentToBp(text: string): number | null {
  const clean = text.trim().replace(',', '.');
  if (clean === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return Number.NaN;
  return Math.round(Number(clean) * 100);
}

/**
 * "Dispo" checkbox: ticked shows the limit field, unticked clears it (no limit = null). The limit
 * counts as available money in Frei bis Gehalt.
 */
export function DispoField({
  value,
  onChange,
  error,
  settlement = false,
}: {
  settlement?: boolean;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
}) {
  const [on, setOn] = useState(value !== '');
  return (
    <>
      <label>
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => {
            setOn(e.target.checked);
            if (!e.target.checked) onChange('');
          }}
        />{' '}
        {settlement ? 'Lombardkredit' : 'Dispo'}
      </label>
      {on && (
        <AmountInput
          label={settlement ? 'Lombardrahmen' : 'Überziehungsrahmen'}
          value={value}
          onChange={onChange}
          error={error}
        />
      )}
    </>
  );
}

type Errors = Partial<
  Record<'name' | 'opening' | 'date' | 'limit' | 'overdraft' | 'rate' | 'fee' | 'term', string>
> & {
  form?: string;
};

/**
 * Konto anlegen: name, type, opening balance with its date and the terms that belong to the type.
 * The role and the budget membership follow from the type (loans and depots are tracking accounts).
 */
export function AccountFormPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  useAmountPrivacy();
  const [state, setState] = useState({ dirty: false, busy: false });
  const onState = useCallback(
    (dirty: boolean, busy: boolean) =>
      setState((previous) =>
        previous.dirty === dirty && previous.busy === busy ? previous : { dirty, busy },
      ),
    [],
  );
  const close = () => {
    if (
      !REDESIGN_ENABLED ||
      (!state.busy && (!state.dirty || window.confirm('Ungespeicherte Änderungen verwerfen?')))
    )
      onClose();
  };
  return (
    <AccountFormDialog
      open={open}
      onClose={onClose}
      title="Konto anlegen"
      {...(REDESIGN_ENABLED
        ? {
            beforeClose: () =>
              !state.busy &&
              (!state.dirty || window.confirm('Ungespeicherte Änderungen verwerfen?')),
          }
        : {})}
    >
      {REDESIGN_ENABLED && open && <SettingsDraftGuard dirty={state.dirty} busy={state.busy} />}
      <AccountForm onDone={onClose} onCancel={close} onState={onState} />
    </AccountFormDialog>
  );
}

function AccountForm({
  onDone,
  onCancel,
  onState,
}: {
  onDone: () => void;
  onCancel: () => void;
  onState: (dirty: boolean, busy: boolean) => void;
}) {
  useAmountPrivacy();
  const queryClient = useQueryClient();
  const toast = useToast();
  const accountsQueryResult = useQuery(accountsQuery());
  const [name, setName] = useState('');
  const [type, setType] = useState<AccountType>('checking');
  const [purpose, setPurpose] = useState<AccountPurpose>('other');
  const [onBudget, setOnBudget] = useState(true);
  const [opening, setOpening] = useState('');
  const [openingDate, setOpeningDate] = useState(todayInVienna());
  const [initialDate] = useState(openingDate);
  const [limit, setLimit] = useState('');
  const [overdraft, setOverdraft] = useState('');
  const [rate, setRate] = useState('');
  const [termEnd, setTermEnd] = useState('');
  const [fee, setFee] = useState('');
  const [referenceAccountId, setReferenceAccountId] = useState('');
  const [errors, setErrors] = useState<Errors>({});

  const mutation = useMutation({
    mutationFn: (input: AccountInput) => createAccount(input),
    onSuccess: ({ account, groupId }) => {
      void queryClient.invalidateQueries({ queryKey: LEDGER_KEY });
      onDone();
      toast.show({
        message: `Konto „${account.name}“ angelegt.`,
        actionLabel: 'Rückgängig',
        onAction: () =>
          void undoGroup(groupId).then(() =>
            queryClient.invalidateQueries({ queryKey: LEDGER_KEY }),
          ),
      });
    },
    onError: (error) => setErrors({ form: errorText(error) }),
  });
  const dirty =
    name !== '' ||
    type !== 'checking' ||
    purpose !== 'other' ||
    !onBudget ||
    opening !== '' ||
    openingDate !== initialDate ||
    limit !== '' ||
    overdraft !== '' ||
    rate !== '' ||
    termEnd !== '' ||
    fee !== '' ||
    referenceAccountId !== '';
  useEffect(() => {
    onState(dirty, mutation.isPending);
  }, [dirty, mutation.isPending, onState]);

  const changeType = (next: AccountType) => {
    setType(next);
    const nextPurpose = accountPurpose({ type: next });
    setPurpose(nextPurpose);
    if (!purposeHasOverdraft(next, nextPurpose)) setOverdraft('');
    setOnBudget(DEFAULT_ON_BUDGET[next] ?? false);
    if (next !== 'brokerage' && next !== 'crypto') setReferenceAccountId('');
  };

  const money = (text: string, key: keyof Errors, found: Errors, allowEmpty: boolean) => {
    if (text.trim() === '') {
      if (!allowEmpty) found[key] = 'Bitte einen Betrag eintragen.';
      return null;
    }
    const parsed = parseAmount(text);
    if (!parsed.ok) {
      found[key] = 'Das lässt sich nicht ausrechnen.';
      return null;
    }
    return parsed.cents;
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found: Errors = {};
    if (name.trim() === '') found.name = 'Bitte einen Namen eintragen.';
    const openingCents = money(opening || '0', 'opening', found, false);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(openingDate)) found.date = 'Bitte ein Datum wählen.';
    const limitCents = hasCreditLimit(type) ? money(limit, 'limit', found, true) : null;
    const overdraftCents = purposeHasOverdraft(type, purpose)
      ? money(overdraft, 'overdraft', found, true)
      : null;
    const feeCents = hasFee(type) ? money(fee, 'fee', found, true) : null;
    const rateBp = hasRate(type) ? percentToBp(rate) : null;
    if (Number.isNaN(rateBp)) found.rate = 'Zinssatz in Prozent, z. B. 3,5.';
    if (hasTerm(type) && termEnd !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(termEnd))
      found.term = 'Bitte ein Datum wählen.';
    for (const [key, value] of [
      ['limit', limitCents],
      ['overdraft', overdraftCents],
      ['fee', feeCents],
    ] as const) {
      if (value !== null && value < 0) found[key] = 'Der Betrag darf nicht negativ sein.';
    }
    setErrors(found);
    if (Object.keys(found).length > 0 || openingCents === null) return;

    const input: AccountInput = {
      name: name.trim(),
      type,
      purpose,
      onBudget,
      currency: 'EUR',
      openingBalanceCents: openingCents,
      openingDate,
      ...(referenceAccountId ? { referenceAccountId } : {}),
      ...(limitCents !== null ? { creditLimitCents: limitCents } : {}),
      ...(overdraftCents !== null ? { overdraftLimitCents: overdraftCents } : {}),
      ...(feeCents !== null ? { monthlyFeeCents: feeCents } : {}),
      ...(rateBp !== null && !Number.isNaN(rateBp) ? { interestRateBp: rateBp } : {}),
      ...(termEnd !== '' ? { termEnd } : {}),
    };
    mutation.mutate(input);
  };

  return (
    <form className="kform" onSubmit={submit} noValidate>
      <Field label="Name" error={errors.name}>
        {({ id, describedBy, invalid }) => (
          <TextInput
            id={id}
            value={name}
            aria-invalid={invalid}
            aria-describedby={describedBy}
            autoComplete="off"
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Field
        label="Kontotyp"
        hint={type === 'cash' ? 'Neue manuelle Bargeldbuchungen sind sofort bestätigt.' : undefined}
      >
        {({ id, describedBy }) => (
          <Select
            id={id}
            aria-describedby={describedBy}
            value={type}
            onChange={(e) => changeType(e.target.value as AccountType)}
          >
            {ACCOUNT_TYPES.map((t) => (
              <option key={t} value={t}>
                {ACCOUNT_TYPE_LABEL[t]}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <PurposeField
        value={purpose}
        onChange={(next) => {
          setPurpose(next);
          if (!purposeHasOverdraft(type, next)) setOverdraft('');
        }}
      />
      {(type === 'brokerage' || type === 'crypto') && (
        <Field
          label="Verrechnungskonto"
          hint="Nur ein separates Konto auswählen. Geld im Depot selbst bleibt ohne Verknüpfung."
        >
          {({ id, describedBy }) => (
            <Select
              id={id}
              aria-describedby={describedBy}
              value={referenceAccountId}
              onChange={(e) => setReferenceAccountId(e.target.value)}
            >
              <option value="">Kein separates Konto</option>
              {(accountsQueryResult.data?.accounts ?? [])
                .filter(
                  (a) =>
                    !a.closedAt &&
                    a.currency === 'EUR' &&
                    ['checking', 'cash', 'savings'].includes(a.type),
                )
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} · {ACCOUNT_TYPE_LABEL[a.type]}
                  </option>
                ))}
            </Select>
          )}
        </Field>
      )}
      <div className="kform-switch">
        <span id="on-budget-label">
          Budget-Konto
          <small>
            {TRACKING_ONLY.has(type)
              ? 'Dieser Typ zählt nur zum Vermögen, nie zum verteilbaren Geld.'
              : 'Der Saldo zählt zu Zu verteilen.'}
          </small>
        </span>
        <Switch
          labelledBy="on-budget-label"
          checked={onBudget}
          disabled={TRACKING_ONLY.has(type)}
          onChange={setOnBudget}
        />
      </div>
      <AmountInput
        label="Startsaldo"
        value={opening}
        onChange={setOpening}
        error={errors.opening}
      />
      <Field label="Stichtag des Startsaldos" error={errors.date}>
        {({ id, describedBy, invalid }) => (
          <TextInput
            id={id}
            type="date"
            value={openingDate}
            aria-invalid={invalid}
            aria-describedby={describedBy}
            onChange={(e) => setOpeningDate(e.target.value)}
          />
        )}
      </Field>
      {hasCreditLimit(type) && (
        <AmountInput label="Kartenlimit" value={limit} onChange={setLimit} error={errors.limit} />
      )}
      {purposeHasOverdraft(type, purpose) && (
        <DispoField
          key={`${type}-${purpose}`}
          settlement={purpose === 'settlement'}
          value={overdraft}
          onChange={setOverdraft}
          error={errors.overdraft}
        />
      )}
      {hasRate(type) && (
        <Field label="Zinssatz in Prozent" error={errors.rate}>
          {({ id, describedBy, invalid }) => (
            <TextInput
              id={id}
              inputMode="decimal"
              value={rate}
              placeholder="3,5"
              aria-invalid={invalid}
              aria-describedby={describedBy}
              onChange={(e) => setRate(e.target.value)}
            />
          )}
        </Field>
      )}
      {hasTerm(type) && (
        <Field label="Laufzeit bis" error={errors.term}>
          {({ id, describedBy, invalid }) => (
            <TextInput
              id={id}
              type="date"
              value={termEnd}
              aria-invalid={invalid}
              aria-describedby={describedBy}
              onChange={(e) => setTermEnd(e.target.value)}
            />
          )}
        </Field>
      )}
      {hasFee(type) && (
        <AmountInput label="Monatliche Gebühr" value={fee} onChange={setFee} error={errors.fee} />
      )}
      {errors.form && (
        <p className="field-error" role="alert">
          {maskMoneyText(errors.form)}
        </p>
      )}
      <div className="panel-actions">
        <Button variant="primary" type="submit" disabled={mutation.isPending}>
          Konto anlegen
        </Button>
        <Button
          variant="ghost"
          onClick={onCancel}
          disabled={REDESIGN_ENABLED && mutation.isPending}
        >
          Abbrechen
        </Button>
      </div>
    </form>
  );
}
