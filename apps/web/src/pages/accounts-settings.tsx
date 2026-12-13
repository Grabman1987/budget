import {
  AmountInput,
  Button,
  Field,
  SectionHead,
  Select,
  Switch,
  TextInput,
  cx,
  maskMoneyText,
  useAmountPrivacy,
} from '@budget/ui';
import {
  accountPurpose,
  purposeHasOverdraft,
  type AccountPurpose,
  cents,
  formatDecimal,
  parseAmount,
} from '@budget/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '../api/http';
import { useBudgetWrite } from '../budget/use-category-writes';
import {
  AccountFormPanel,
  DispoField,
  PURPOSE_LABEL,
  PurposeField,
  hasRate,
  percentToBp,
} from '../ledger/account-form';
import { groupAccounts } from '../ledger/account-groups';
import { useOrderedAccounts, useReorder } from '../ledger/account-order';
import {
  closeAccount,
  fetchAccounts,
  patchAccount,
  reopenAccount,
  type AccountInput,
} from '../ledger/api';
import { ACCOUNT_TYPE_LABEL, errorText, groupOf, type AccountGroup } from '../ledger/labels';
import { longDay, nativeCurrency } from '../ledger/format';
import { accountsQuery } from '../ledger/queries';
import { ErrorNote, LoadingNote } from '../ledger/states';
import { ACCOUNT_TYPES, type AccountRow, type AccountType } from '../ledger/types';
import { KONTEN_SETTINGS_META } from '../nav/pages';
import { PageFrame } from './placeholder-page';
import { SettingsFormDialog } from './settings-form-dialog';
import { assetClassesQuery } from '../wealth/portfolio-api';
import '../ledger/account-order.css';
import './accounts-settings.css';
import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import { SettingsDraftGuard } from './settings-draft-guard';
import { Plus } from 'lucide-react';
import { SettingsRowMenu } from './settings-row-menu';
import { eur } from '../ledger/format';

/** Types that are never Budget-Konten (server rule): the switch is off and locked. */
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

const hasCreditLimit = (t: AccountType) => t === 'credit_card';
const hasFee = (t: AccountType) => t === 'checking' || t === 'credit_card' || t === 'loan';
const isLoan = (t: AccountType) => t === 'loan';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const moneyText = (value: number | null) => (value === null ? '' : formatDecimal(cents(value)));
const rateText = (bp: number | null) => (bp === null ? '' : formatDecimal(cents(bp)));

/** Einstellungen › Konten: the accounts by group, their order, terms and closing. */
export function AccountsSettingsPage() {
  useAmountPrivacy();
  return (
    <PageFrame meta={KONTEN_SETTINGS_META} revealCurrentRegister>
      <AccountsSettings />
    </PageFrame>
  );
}

export function AccountsSettings() {
  useAmountPrivacy();
  const query = useQuery(accountsQuery());
  const ordered = useOrderedAccounts(query.data?.accounts);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [archiving, setArchiving] = useState<AccountRow | null>(null);
  const accounts = ordered.accounts ?? [];
  const open = accounts.filter((a) => !a.closedAt);
  const closed = accounts.filter((a) => a.closedAt);
  const editing = accounts.find((a) => a.id === editingId) ?? null;
  const groups = groupAccounts(open);
  if (REDESIGN_ENABLED)
    return (
      <section
        className="accounts-settings settings-accounts-v2"
        aria-labelledby="accounts-settings-title"
      >
        <div className="settings-primary-head">
          <h2 id="accounts-settings-title">Konten</h2>
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Plus size={16} aria-hidden="true" />
            Konto anlegen
          </Button>
        </div>
        {query.isPending && <LoadingNote what="Konten" />}
        {query.isError && (
          <ErrorNote what="Konten" error={query.error} onRetry={() => void query.refetch()} />
        )}
        {query.data && accounts.length === 0 && <p role="status">Noch keine Konten angelegt.</p>}
        {groups.length > 0 && (
          <div className="settings-surface settings-accounts-table">
            {groups.map(({ group, accounts: members }) => (
              <RedesignAccountGroup
                key={group.id}
                group={group}
                accounts={members}
                onEdit={setEditingId}
                onArchive={setArchiving}
                onReorder={(ids) => ordered.save(group.id, ids)}
              />
            ))}
          </div>
        )}
        {query.data && (
          <p className="settings-source-stamp">
            Kontostände zum {longDay(query.data.asOf)} · Gesamtwert in Euro
          </p>
        )}
        {closed.length > 0 && (
          <details className="settings-advanced">
            <summary>Geschlossene Konten · {closed.length}</summary>
            <ClosedAccounts accounts={closed} onEdit={setEditingId} />
          </details>
        )}
        <details className="settings-advanced">
          <summary>Konditionen, Kontotypen und Verbindungen</summary>
          <p>
            Hier pflegst du Name, Typ, Reihenfolge und Konditionen deiner Konten. Das Gehaltskonto
            wird bei den <a href="/einstellungen/datenquellen">Verbindungen</a> festgelegt.
            Kreditkonditionen bleiben die Grundlage für den Schuldenrechner und den Kostenreport.
            Jede Änderung ist protokolliert und lässt sich rückgängig machen.
          </p>
        </details>
        <AccountEditPanel
          account={editing}
          accounts={accounts}
          onClose={() => setEditingId(null)}
        />
        <AccountArchiveDialog account={archiving} onClose={() => setArchiving(null)} />
        <AccountFormPanel open={creating} onClose={() => setCreating(false)} />
      </section>
    );
  return (
    <section className="accounts-settings" aria-labelledby="accounts-settings-title">
      <SectionHead
        id="accounts-settings-title"
        title="Konten"
        aside={
          <Button variant="ghost" size="sm" onClick={() => setCreating(true)}>
            Konto anlegen
          </Button>
        }
      />
      <p className="accounts-purpose">
        Hier pflegst du Name, Typ, Reihenfolge und Konditionen deiner Konten. Das Gehaltskonto wird
        bei den <a href="/einstellungen/datenquellen">Datenquellen</a> festgelegt. Bei Krediten
        bilden Zinssatz, Monatsrate, Laufzeit und ursprünglicher Betrag die Grundlage für den
        Schuldenrechner unter Vermögen und den Report Bank- und Zinskosten. Jede Änderung ist
        protokolliert und lässt sich rückgängig machen.
      </p>
      {query.isPending && <LoadingNote what="Konten" />}
      {query.isError && (
        <ErrorNote what="Konten" error={query.error} onRetry={() => void query.refetch()} />
      )}
      {REDESIGN_ENABLED && query.data && (
        <p className="settings-read-stamp">Kontostände zum {longDay(query.data.asOf)}</p>
      )}
      {query.data && accounts.length === 0 && (
        <p className="vnote" role="status">
          Noch keine Konten angelegt.
        </p>
      )}
      {groups.map(({ group, accounts: members }) => (
        <AccountGroupList
          key={group.id}
          group={group}
          accounts={members}
          onEdit={setEditingId}
          onReorder={(ids) => ordered.save(group.id, ids)}
        />
      ))}
      {closed.length > 0 && <ClosedAccounts accounts={closed} onEdit={setEditingId} />}
      <AccountEditPanel account={editing} accounts={accounts} onClose={() => setEditingId(null)} />
      <AccountFormPanel open={creating} onClose={() => setCreating(false)} />
    </section>
  );
}

function RedesignAccountGroup({
  group,
  accounts,
  onEdit,
  onArchive,
  onReorder,
}: {
  group: AccountGroup;
  accounts: AccountRow[];
  onEdit: (id: string) => void;
  onArchive: (account: AccountRow) => void;
  onReorder: (ids: string[]) => void;
}) {
  const names = new Map(accounts.map((account) => [account.id, account.name]));
  const reorder = useReorder(
    accounts.map((account) => account.id),
    onReorder,
    (id) => names.get(id) ?? '',
  );
  return (
    <section className="settings-account-group" aria-labelledby={`accounts-group-${group.id}`}>
      <h3 id={`accounts-group-${group.id}`}>{group.title}</h3>
      {reorder.status}
      <ul className="accounts-list">
        {accounts.map((account) => {
          const row = reorder.rowProps(account.id);
          return (
            <li {...row} key={account.id} className={cx(row.className, 'settings-account-row')}>
              {reorder.controls(account.id, 'grip')}
              <div className="settings-account-cell">
                <button
                  type="button"
                  className="settings-account-name"
                  aria-label={`${account.name} bearbeiten`}
                  onClick={() => onEdit(account.id)}
                >
                  <strong>{account.name}</strong>
                </button>
                {account.type === 'loan' && termsSummary(account) && (
                  <small>{termsSummary(account)}</small>
                )}
              </div>
              <span className="settings-account-type">
                {ACCOUNT_TYPE_LABEL[account.type]} · {PURPOSE_LABEL[accountPurpose(account)]}
              </span>
              <span className="settings-account-value">
                {account.valueEurCents === null ? 'Nicht verfügbar' : eur(account.valueEurCents)}
              </span>
              <SettingsRowMenu name={account.name}>
                <Button variant="ghost" onClick={() => onEdit(account.id)}>
                  Konto bearbeiten
                </Button>
                <Button variant="ghost" onClick={() => onArchive(account)}>
                  Konto archivieren
                </Button>
                <span className="settings-reorder-actions">
                  Reihenfolge {reorder.controls(account.id, 'steps')}
                </span>
              </SettingsRowMenu>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function AccountArchiveDialog({
  account,
  onClose,
}: {
  account: AccountRow | null;
  onClose: () => void;
}) {
  const write = useBudgetWrite();
  const [busy, setBusy] = useState(false),
    [force, setForce] = useState(false),
    [error, setError] = useState('');
  const close = async () => {
    if (!account) return;
    setBusy(true);
    setError('');
    try {
      const result = await closeAccount(account.id, force);
      await write(
        () => Promise.resolve(result),
        () => `Konto „${account.name}“ geschlossen.`,
      );
      setForce(false);
      onClose();
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'account_not_empty') {
        setForce(true);
        setError(
          'Das Konto enthält noch einen Saldo oder offene Buchungen. Trotzdem archivieren? Der Verlauf bleibt erhalten.',
        );
      } else setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsFormDialog
      open={account !== null}
      onClose={() => {
        setForce(false);
        setError('');
        onClose();
      }}
      title="Konto archivieren"
      beforeClose={() => !busy}
    >
      <p>
        {account?.name} archivieren? Buchungen, Salden und Verlauf bleiben erhalten. Du kannst das
        Konto wieder öffnen.
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="panel-actions">
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setForce(false);
            setError('');
            onClose();
          }}
        >
          Abbrechen
        </Button>
        <Button variant="danger" disabled={busy} onClick={() => void close()}>
          {force ? 'Trotzdem archivieren' : 'Archivieren'}
        </Button>
      </div>
    </SettingsFormDialog>
  );
}

function AccountGroupList({
  group,
  accounts,
  onEdit,
  onReorder,
}: {
  group: AccountGroup;
  accounts: AccountRow[];
  onEdit: (id: string) => void;
  onReorder: (ids: string[]) => void;
}) {
  useAmountPrivacy();
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  const reorder = useReorder(
    accounts.map((a) => a.id),
    onReorder,
    (id) => names.get(id) ?? '',
  );
  const titleId = `accounts-group-${group.id}`;
  return (
    <section className="accounts-group" aria-labelledby={titleId}>
      <h3 id={titleId}>
        {group.title}
        <small>{group.sub}</small>
      </h3>
      {reorder.status}
      <ul className="accounts-list">
        {accounts.map((a) => {
          const row = reorder.rowProps(a.id);
          return (
            <li {...row} className={cx(row.className, 'accounts-row')} key={a.id}>
              <span className="accounts-name">
                <strong>{a.name}</strong>
                <small>
                  {ACCOUNT_TYPE_LABEL[a.type]} · {a.currency}
                  {a.type === 'loan' && termsSummary(a) ? ` · ${termsSummary(a)}` : ''}
                </small>
              </span>
              <span className="accounts-actions">
                {reorder.controls(a.id)}
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`${a.name} bearbeiten`}
                  onClick={() => onEdit(a.id)}
                >
                  Bearbeiten
                </Button>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** "6,32 % fix · Rate 412,00 €" for a loan row, empty without terms. */
function termsSummary(a: AccountRow): string {
  const parts = [
    a.interestRateBp !== null
      ? `${formatDecimal(cents(a.interestRateBp))} %${
          a.interestKind ? (a.interestKind === 'fixed' ? ' fix' : ' variabel') : ''
        }`
      : null,
    a.installmentCents !== null ? `Rate ${nativeCurrency(a.installmentCents, a.currency)}` : null,
  ].filter((p): p is string => p !== null);
  return parts.join(' · ');
}

function ClosedAccounts({
  accounts,
  onEdit,
}: {
  accounts: AccountRow[];
  onEdit: (id: string) => void;
}) {
  const write = useBudgetWrite();
  return (
    <section className="accounts-group" aria-labelledby="accounts-group-closed">
      <h3 id="accounts-group-closed">
        Geschlossene Konten<small>Buchungen und Verlauf bleiben erhalten</small>
      </h3>
      <ul className="accounts-list">
        {accounts.map((a) => (
          <li className="accounts-row" key={a.id}>
            <span className="accounts-name">
              <strong>{a.name}</strong>
              <small>{ACCOUNT_TYPE_LABEL[a.type]}</small>
            </span>
            <span className="accounts-actions">
              <Button variant="ghost" size="sm" onClick={() => onEdit(a.id)}>
                Bearbeiten
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`${a.name} wieder öffnen`}
                onClick={() =>
                  void write(
                    () => reopenAccount(a.id),
                    () => `Konto „${a.name}“ wieder geöffnet.`,
                  )
                }
              >
                Wieder öffnen
              </Button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function AccountEditPanel({
  account,
  accounts,
  onClose,
}: {
  account: AccountRow | null;
  accounts: AccountRow[];
  onClose: () => void;
}) {
  useAmountPrivacy();
  const [formState, setFormState] = useState({ dirty: false, busy: false });
  const onStatus = useCallback(
    (dirty: boolean, busy: boolean) =>
      setFormState((previous) =>
        previous.dirty === dirty && previous.busy === busy ? previous : { dirty, busy },
      ),
    [],
  );
  const mayClose = () =>
    !REDESIGN_ENABLED ||
    (!formState.busy &&
      (!formState.dirty || window.confirm('Ungespeicherte Änderungen verwerfen?')));
  return (
    <SettingsFormDialog
      open={account !== null}
      onClose={onClose}
      title="Konto bearbeiten"
      beforeClose={mayClose}
    >
      {REDESIGN_ENABLED && account && (
        <SettingsDraftGuard dirty={formState.dirty} busy={formState.busy} />
      )}
      {account && (
        <AccountEditForm
          key={account.id}
          account={account}
          accounts={accounts}
          onDone={onClose}
          onCancel={() => {
            if (mayClose()) onClose();
          }}
          onStatus={onStatus}
        />
      )}
    </SettingsFormDialog>
  );
}

type Errors = Partial<
  Record<
    | 'name'
    | 'limit'
    | 'overdraft'
    | 'fee'
    | 'rate'
    | 'installment'
    | 'original'
    | 'termStart'
    | 'termEnd',
    string
  >
>;

function AccountEditForm({
  account: currentAccount,
  accounts,
  onDone,
  onCancel,
  onStatus,
}: {
  account: AccountRow;
  accounts: AccountRow[];
  onDone: () => void;
  onCancel: () => void;
  onStatus: (dirty: boolean, busy: boolean) => void;
}) {
  useAmountPrivacy();
  const [source] = useState(currentAccount);
  const queryClient = useQueryClient();
  const account = REDESIGN_ENABLED ? source : currentAccount;
  const write = useBudgetWrite();
  const classes = useQuery(assetClassesQuery());
  const [allocationClass, setAllocationClass] = useState(account.allocationAssetClassId ?? '');
  const [referenceAccountId, setReferenceAccountId] = useState(account.referenceAccountId ?? '');
  const [name, setName] = useState(account.name);
  const [type, setType] = useState<AccountType>(account.type);
  const [purpose, setPurpose] = useState<AccountPurpose>(accountPurpose(account));
  const [onBudget, setOnBudget] = useState(account.onBudget);
  const [limit, setLimit] = useState(moneyText(account.creditLimitCents));
  const [overdraft, setOverdraft] = useState(moneyText(account.overdraftLimitCents));
  const [fee, setFee] = useState(moneyText(account.monthlyFeeCents));
  const [rate, setRate] = useState(rateText(account.interestRateBp));
  const [kind, setKind] = useState<'' | 'fixed' | 'variable'>(account.interestKind ?? '');
  const [installment, setInstallment] = useState(moneyText(account.installmentCents));
  const [original, setOriginal] = useState(moneyText(account.originalAmountCents));
  const [termStart, setTermStart] = useState(account.termStart ?? '');
  const [termEnd, setTermEnd] = useState(account.termEnd ?? '');
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string>();
  const [confirmClose, setConfirmClose] = useState<string>();
  const [busy, setBusy] = useState(false);
  const group = groupOf({ type, onBudget });
  const dirty =
    name !== account.name ||
    type !== account.type ||
    purpose !== accountPurpose(account) ||
    onBudget !== account.onBudget ||
    allocationClass !== (account.allocationAssetClassId ?? '') ||
    referenceAccountId !== (account.referenceAccountId ?? '') ||
    limit !== moneyText(account.creditLimitCents) ||
    overdraft !== moneyText(account.overdraftLimitCents) ||
    fee !== moneyText(account.monthlyFeeCents) ||
    rate !== rateText(account.interestRateBp) ||
    kind !== (account.interestKind ?? '') ||
    installment !== moneyText(account.installmentCents) ||
    original !== moneyText(account.originalAmountCents) ||
    termStart !== (account.termStart ?? '') ||
    termEnd !== (account.termEnd ?? '');
  useEffect(() => {
    onStatus(dirty, busy);
  }, [onStatus, dirty, busy]);
  const stale = REDESIGN_ENABLED && accountMetadata(account) !== accountMetadata(currentAccount);

  const changeType = (next: AccountType) => {
    setType(next);
    const nextPurpose = accountPurpose({ type: next });
    setPurpose(nextPurpose);
    if (!purposeHasOverdraft(next, nextPurpose)) setOverdraft('');
    setOnBudget(DEFAULT_ON_BUDGET[next] ?? false);
    if (next !== 'brokerage' && next !== 'crypto') setReferenceAccountId('');
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const found: Errors = {};
    const patch: Partial<AccountInput> = {};
    if (purpose !== accountPurpose(account)) patch.purpose = purpose;
    if ((allocationClass || null) !== (account.allocationAssetClassId ?? null))
      patch.allocationAssetClassId = allocationClass || null;
    if ((referenceAccountId || null) !== (account.referenceAccountId ?? null))
      patch.referenceAccountId = referenceAccountId || null;
    const trimmed = name.trim();
    if (trimmed === '') found.name = 'Bitte einen Namen eintragen.';
    else if (trimmed !== account.name) patch.name = trimmed;
    if (type !== account.type) {
      patch.type = type;
      patch.onBudget = onBudget;
    } else if (onBudget !== account.onBudget) patch.onBudget = onBudget;

    /** Empty clears the term (null); a non-negative amount sets it. */
    const money = (
      text: string,
      key: keyof Errors,
      prev: number | null,
      field:
        | 'creditLimitCents'
        | 'overdraftLimitCents'
        | 'monthlyFeeCents'
        | 'installmentCents'
        | 'originalAmountCents',
    ) => {
      if (text.trim() === '') {
        if (prev !== null) patch[field] = null;
        return;
      }
      const parsed = parseAmount(text);
      if (!parsed.ok) found[key] = 'Das lässt sich nicht ausrechnen.';
      else if (parsed.cents < 0) found[key] = 'Der Betrag darf nicht negativ sein.';
      else if (parsed.cents !== prev) patch[field] = parsed.cents;
    };
    if (hasCreditLimit(type)) money(limit, 'limit', account.creditLimitCents, 'creditLimitCents');
    if (purposeHasOverdraft(type, purpose))
      money(overdraft, 'overdraft', account.overdraftLimitCents, 'overdraftLimitCents');
    else if (
      account.overdraftLimitCents !== null &&
      (type !== account.type || purpose !== accountPurpose(account))
    )
      patch.overdraftLimitCents = null;
    if (hasFee(type)) money(fee, 'fee', account.monthlyFeeCents, 'monthlyFeeCents');
    if (hasRate(type)) {
      const bp = percentToBp(rate);
      if (Number.isNaN(bp)) found.rate = 'Zinssatz in Prozent, z. B. 3,5.';
      else if (bp !== account.interestRateBp) patch.interestRateBp = bp;
    }
    if (isLoan(type)) {
      if ((kind || null) !== account.interestKind) patch.interestKind = kind || null;
      money(installment, 'installment', account.installmentCents, 'installmentCents');
      money(original, 'original', account.originalAmountCents, 'originalAmountCents');
      if (termStart !== '' && !DAY.test(termStart)) found.termStart = 'Bitte ein Datum wählen.';
      else if ((termStart || null) !== account.termStart) patch.termStart = termStart || null;
      if (termEnd !== '' && !DAY.test(termEnd)) found.termEnd = 'Bitte ein Datum wählen.';
      else if ((termEnd || null) !== account.termEnd) patch.termEnd = termEnd || null;
      if (termStart && termEnd && DAY.test(termStart) && DAY.test(termEnd) && termEnd < termStart)
        found.termEnd = 'Das Laufzeitende liegt vor dem Beginn.';
    }
    setErrors(found);
    setFormError(undefined);
    if (Object.keys(found).length > 0) return;
    if (Object.keys(patch).length === 0) {
      onDone();
      return;
    }
    setBusy(true);
    try {
      if (REDESIGN_ENABLED) {
        const list = await fetchAccounts();
        const latest = list.accounts.find((entry) => entry.id === account.id);
        if (!latest || accountMetadata(latest) !== accountMetadata(account)) {
          queryClient.setQueryData(accountsQuery().queryKey, list);
          setFormError(
            'Das Konto wurde inzwischen geändert. Dein Entwurf bleibt erhalten. Schließe den Dialog und öffne den aktuellen Stand erneut.',
          );
          return;
        }
      }
      const result = await write(
        () => patchAccount(account.id, patch),
        () => `Konto „${patch.name ?? account.name}“ gespeichert.`,
      );
      if (result) onDone();
    } catch (error) {
      setFormError(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const close = async (force: boolean) => {
    setBusy(true);
    setFormError(undefined);
    try {
      await closeAccount(account.id, force).then(async (result) => {
        // Reuse the write helper's toast and refresh for the already completed call.
        await write(
          () => Promise.resolve(result),
          () => `Konto „${account.name}“ geschlossen.`,
        );
        onDone();
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'account_not_empty')
        setConfirmClose(
          'Das Konto hat noch einen Saldo, vorgemerkte oder geplante Buchungen. Trotzdem schließen? Die Buchungen bleiben erhalten, das Konto verschwindet aus den Listen.',
        );
      else setFormError(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="kform" onSubmit={(e) => void submit(e)} noValidate>
      {stale && (
        <p role="alert">
          Das Konto wurde inzwischen geändert. Bitte den aktuellen Stand erneut öffnen; dein Entwurf
          bleibt bis dahin erhalten.
        </p>
      )}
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
      <Field label="Kontotyp" hint={`Gruppe in Seitenleiste und Übersicht: ${group.title}.`}>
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
      {(type === 'brokerage' ||
        type === 'crypto' ||
        (type === account.type && account.referenceAccountId != null)) && (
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
              {accounts
                .filter(
                  (a) =>
                    a.id !== account.id &&
                    (a.id === account.referenceAccountId ||
                      (!a.closedAt &&
                        a.currency === account.currency &&
                        ['checking', 'cash', 'savings'].includes(a.type))),
                )
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} · {ACCOUNT_TYPE_LABEL[a.type]}
                    {a.closedAt ? ' · geschlossen' : ''}
                    {a.currency !== account.currency ? ` · ${a.currency}` : ''}
                  </option>
                ))}
            </Select>
          )}
        </Field>
      )}
      {group.id === 'investments' ? (
        <Field label="Anlageklasse" hint="P2P und Cash-Positionen werden dieser Klasse zugeordnet.">
          {({ id }) => (
            <Select
              id={id}
              value={allocationClass}
              disabled={classes.isPending || classes.isError}
              onChange={(e) => setAllocationClass(e.target.value)}
            >
              <option value="">Ohne Anlageklasse</option>
              {classes.data?.assetClasses
                .filter((c) => !c.isGroup)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </Select>
          )}
        </Field>
      ) : null}
      {classes.isError && (
        <ErrorNote
          what="Anlageklassen"
          error={classes.error}
          onRetry={() => void classes.refetch()}
        />
      )}
      <div className="kform-switch">
        <span id="settings-on-budget-label">
          Budget-Konto
          <small>
            {TRACKING_ONLY.has(type)
              ? 'Dieser Typ zählt nur zum Vermögen, nie zum verteilbaren Geld.'
              : 'Der Saldo zählt zu Zu verteilen.'}
          </small>
        </span>
        <Switch
          labelledBy="settings-on-budget-label"
          checked={onBudget}
          disabled={TRACKING_ONLY.has(type)}
          onChange={setOnBudget}
        />
      </div>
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
      {isLoan(type) && (
        <>
          <Field
            label="Zinsart"
            hint="Fix: Zinssatz gilt für die ganze Laufzeit. Variabel: der Satz kann sich ändern."
          >
            {({ id, describedBy }) => (
              <Select
                id={id}
                aria-describedby={describedBy}
                value={kind}
                onChange={(e) => setKind(e.target.value as '' | 'fixed' | 'variable')}
              >
                <option value="">keine Angabe</option>
                <option value="fixed">Fix</option>
                <option value="variable">Variabel</option>
              </Select>
            )}
          </Field>
          <AmountInput
            label="Monatsrate"
            value={installment}
            onChange={setInstallment}
            error={errors.installment}
          />
          <AmountInput
            label="Ursprünglicher Kreditbetrag"
            value={original}
            onChange={setOriginal}
            error={errors.original}
          />
          <div className="kform-pair">
            <Field label="Laufzeit ab" error={errors.termStart}>
              {({ id, describedBy, invalid }) => (
                <TextInput
                  id={id}
                  type="date"
                  value={termStart}
                  aria-invalid={invalid}
                  aria-describedby={describedBy}
                  onChange={(e) => setTermStart(e.target.value)}
                />
              )}
            </Field>
            <Field label="Laufzeit bis" error={errors.termEnd}>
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
          </div>
        </>
      )}
      {hasFee(type) && (
        <AmountInput label="Monatliche Gebühr" value={fee} onChange={setFee} error={errors.fee} />
      )}
      {formError && (
        <p className="field-error" role="alert">
          {maskMoneyText(formError)}
        </p>
      )}
      <div className="panel-actions">
        <Button variant="primary" type="submit" disabled={busy || stale}>
          {busy ? 'Speichert …' : 'Speichern'}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          Abbrechen
        </Button>
        {!REDESIGN_ENABLED && !account.closedAt && (
          <Button variant="ghost" onClick={() => void close(false)} disabled={busy}>
            Konto schließen
          </Button>
        )}
      </div>
      {REDESIGN_ENABLED && (
        <div className="settings-destructive-actions">
          {!account.closedAt && (
            <Button variant="ghost" onClick={() => void close(false)} disabled={busy}>
              Konto schließen
            </Button>
          )}
        </div>
      )}
      {confirmClose && (
        <div className="settings-confirm" role="alert">
          <p>{confirmClose}</p>
          <Button variant="ghost" onClick={() => setConfirmClose(undefined)}>
            Abbrechen
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setConfirmClose(undefined);
              void close(true);
            }}
          >
            Trotzdem schließen
          </Button>
        </div>
      )}
    </form>
  );
}

/** Only editable metadata; a new booking/balance must never invalidate an account-name draft. */
function accountMetadata(account: AccountRow) {
  return JSON.stringify([
    account.name,
    account.type,
    account.purpose ?? null,
    account.onBudget,
    account.currency,
    account.closedAt,
    account.allocationAssetClassId ?? null,
    account.referenceAccountId ?? null,
    account.creditLimitCents,
    account.overdraftLimitCents,
    account.monthlyFeeCents,
    account.interestRateBp,
    account.interestKind,
    account.installmentCents,
    account.originalAmountCents,
    account.termStart,
    account.termEnd,
  ]);
}
