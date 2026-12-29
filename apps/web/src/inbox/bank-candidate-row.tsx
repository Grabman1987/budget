import { readableBankPayee } from '@budget/domain';
import { ASTRA_PREVIEW } from '../shell/astra-preview';
import { Select, useAmountPrivacy } from '@budget/ui';
import { useQuery } from '@tanstack/react-query';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { request } from '../api/http';
import { candidateAssignmentQuery } from '../assignment/api';
import { useBudgetWrite } from '../budget/use-category-writes';
import { pickableCategories } from '../ledger/capture-model';
import { nativeCurrency, shortDay } from '../ledger/format';
import {
  accountsQuery,
  bookingsQuery,
  LEDGER_KEY,
  lookupsQuery,
  payeesQuery,
} from '../ledger/queries';
import type { InboxStored } from './api';
import {
  BankCandidate,
  openBankCandidateReview,
  type PreparedBankSuggestion,
} from './bank-candidate';
import {
  BankInlineEditor,
  BankRowConfirm,
  bankAccountOptions,
  bankIncomeOptions,
  incomeOptionPrefix,
  isBankRowBackground,
  transferOptionPrefix,
} from './bank-inline-editor';
import { bankTransferTargets } from '../ledger/bank-transfer';
import { bankRowMissing } from './bank-row-model';

type Match = {
  id: string;
  accountId?: string;
  accountName: string;
  date: string;
};
type Matches = { merge: Match[]; link?: Match[]; transfers: Match[] };
type Draft = {
  payeeId?: string | undefined;
  categoryId?: string | undefined;
  ruleId?: string | null | undefined;
  incomeTypeId?: string | undefined;
  revision: string;
  target?: string | undefined;
  /** Owner-picked own account for a transfer without a counter-booking (confirm path as for rules). */
  transferAccountId?: string | undefined;
};

/** Local choices only: confirmation and rejection retain the audited writers and grouped Undo. */
export const BankCandidateRow = memo(function BankCandidateRow({
  item,
  selected,
  onSelect,
  onPrepared,
  onConfirmed,
  onResolve,
  busy,
}: {
  item: InboxStored;
  selected: boolean;
  onSelect: ((checked: boolean) => void) | undefined;
  onPrepared: (id: string, suggestion: PreparedBankSuggestion | undefined) => void;
  onConfirmed: (id: string, transfer?: boolean) => void;
  onResolve: () => void;
  busy: boolean;
}) {
  useAmountPrivacy();
  const id = item.refId!;
  const [active, setActive] = useState(false);
  const preparation = item.bankCandidate?.preparation;
  const loadLookups = active || Boolean(preparation);
  const review = useQuery({ ...candidateAssignmentQuery(id), enabled: active, subscribed: active });
  const matches = useQuery({
    queryKey: [...LEDGER_KEY, 'bank-matches', id],
    queryFn: () =>
      request<Matches>('GET', `/api/bank-sync/candidates/${encodeURIComponent(id)}/matches`),
    enabled: active,
    subscribed: active,
  });
  const lookups = useQuery({ ...lookupsQuery(), enabled: loadLookups, subscribed: loadLookups });
  const payees = useQuery({ ...payeesQuery(), enabled: loadLookups, subscribed: loadLookups });
  const accounts = useQuery({ ...accountsQuery(), enabled: loadLookups, subscribed: loadLookups });
  const [draft, setDraft] = useState<Draft>();
  const [editing, setEditing] = useState<'payee' | 'category'>();
  const [saving, setSaving] = useState(false);
  const [formPrepared, setFormPrepared] = useState<{
    suggestion: PreparedBankSuggestion | undefined;
  } | null>(null);
  const row = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    if (active || preparation || !row.current || typeof IntersectionObserver === 'undefined')
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setActive(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(row.current);
    return () => observer.disconnect();
  }, [active, preparation]);
  const write = useBudgetWrite();
  const prepareForm = useCallback(
    (suggestion: PreparedBankSuggestion | undefined) => setFormPrepared({ suggestion }),
    [],
  );
  // The list is a read snapshot; editing opts into fresh per-row guarded choices.
  const data = (active ? review.data : undefined) ?? preparation?.assignment;
  const matchData = (active ? matches.data : undefined) ?? preparation?.matches;
  const suggestions = data?.suggestions ?? [];
  const availableRules = suggestions.filter((suggestion) => !suggestion.unavailable);
  const transferRules = availableRules.filter((suggestion) => suggestion.actions.transferAccountId);
  const transferTargets = new Set(transferRules.map((entry) => entry.actions.transferAccountId));
  const first = transferTargets.size === 1 ? transferRules[0] : availableRules[0];
  const ruleId = draft?.ruleId === undefined ? first?.id : draft.ruleId;
  const rule = suggestions.find((suggestion) => suggestion.id === ruleId);
  const targets = useMemo(
    () => [
      ...(matchData?.merge ?? []).map((match) => ({ ...match, action: 'merge' as const })),
      ...(matchData?.link ?? []).map((match) => ({ ...match, action: 'merge' as const })),
      ...(matchData?.transfers ?? []).map((match) => ({
        ...match,
        action: 'transfer' as const,
      })),
    ],
    [matchData],
  );
  const payeeId = draft?.payeeId ?? rule?.actions.payeeId ?? data?.cleanup.payeeId ?? '';
  const payee = payees.data?.payees.find((payee) => payee.id === payeeId);
  const transferId =
    draft?.transferAccountId ??
    rule?.actions.transferAccountId ??
    (!rule && !draft && transferTargets.size === 0 ? data?.recurringTransferAccountId : undefined);
  const preparedCategory =
    payeeId === preparation?.assignment.cleanup.payeeId ? preparation?.category : undefined;
  const needsHistory =
    !transferId &&
    active &&
    payees.isSuccess &&
    Boolean(payeeId) &&
    !payee?.defaultCategoryId &&
    !preparedCategory &&
    draft?.categoryId === undefined &&
    !rule;
  const history = useQuery({
    ...bookingsQuery({ payeeId, sort: 'date', direction: 'desc' }, undefined, 1),
    enabled: needsHistory,
    subscribed: active,
  });
  const latestSplits = history.data?.items[0]?.splits;
  const ruleTarget = Boolean(
    rule?.actions.transferAccountId || rule?.actions.splits || rule?.actions.incomeTypeId,
  );
  const categoryId =
    draft?.categoryId ??
    rule?.actions.categoryId ??
    (!ruleTarget
      ? (preparedCategory?.categoryId ??
        payee?.defaultCategoryId ??
        (latestSplits?.length === 1 ? latestSplits[0]?.categoryId : undefined))
      : undefined) ??
    '';
  const categories = pickableCategories(undefined, lookups.data).filter(
    (category) =>
      !lookups.data?.categories.find((entry) => entry.id === category.id)?.hiddenAt &&
      ((item.bankCandidate?.amountCents ?? 0) >= 0 || category.kind !== 'income'),
  );
  const category = categories.find((category) => category.id === categoryId);
  const counterAccount = accounts.data?.accounts.find((account) => account.id === transferId);
  const matchingCounterparts = counterAccount
    ? targets.filter(
        (match) => match.action === 'transfer' && match.accountId === counterAccount.id,
      )
    : [];
  const target = draft?.target
    ? targets.find((match) => `${match.action}:${match.id}` === draft.target)
    : draft?.transferAccountId && matchingCounterparts.length === 1
      ? matchingCounterparts[0]
      : !draft && targets.length === 1
        ? targets[0]
        : undefined;
  const transferChoices = bankTransferTargets(
    accounts.data?.accounts ?? [],
    data?.candidate.accountId,
    item.bankCandidate?.currency ?? '',
  );
  const transferring = Boolean(
    counterAccount || target?.action === 'transfer' || data?.existingTransfer,
  );
  const isIncome = draft?.incomeTypeId !== undefined;
  const incomeTypes =
    (item.bankCandidate?.amountCents ?? 0) > 0
      ? bankIncomeOptions(lookups.data?.incomeTypes ?? [])
      : [];
  const ready =
    (active
      ? review.isSuccess && matches.isSuccess && !review.isFetching && !matches.isFetching
      : Boolean(preparation)) &&
    lookups.isSuccess &&
    payees.isSuccess &&
    accounts.isSuccess &&
    (!needsHistory || history.isSuccess);
  const hasMatches = Boolean(
    matchData && (matchData.merge.length || matchData.link?.length || matchData.transfers.length),
  );
  const blocked =
    review.isError ||
    matches.isError ||
    lookups.isError ||
    payees.isError ||
    accounts.isError ||
    (needsHistory && history.isError)
      ? 'Vorschläge konnten nicht geladen werden. Bitte im Formular erneut prüfen.'
      : draft && draft.revision !== data?.candidateRevision
        ? 'Bankumsatz hat sich geändert. Bitte im Formular erneut prüfen.'
        : (draft?.target && !target) ||
            (!draft && !target && targets.length > 1) ||
            (matchingCounterparts.length > 1 && !target)
          ? 'Gegenbuchung wählen, um zu bestätigen.'
          : rule?.unavailable
            ? 'Regelvorschlag ist nicht verfügbar.'
            : undefined;
  const missing = bankRowMissing({
    ready: ready || Boolean(blocked),
    blocked,
    account: Boolean(data?.candidate.accountId),
    payee: Boolean(payee),
    category: Boolean(
      category || draft?.incomeTypeId || rule?.actions.splits?.length || rule?.actions.incomeTypeId,
    ),
    transfer: Boolean((transferId && counterAccount) || target || data?.existingTransfer),
    knownRule: Boolean(
      rule && (rule.actions.categoryId || rule.actions.splits?.length || rule.actions.incomeTypeId),
    ),
  });
  const locked = busy || saving;
  const missingReason = missing?.reason;
  const ruleOverrides = Boolean(
    rule &&
    ((draft?.payeeId !== undefined && draft.payeeId !== rule.actions.payeeId) ||
      (categoryId && !ruleTarget && categoryId !== rule.actions.categoryId)),
  );
  const safeRule =
    ready &&
    !missing &&
    !data?.existingTransfer &&
    !hasMatches &&
    !ruleOverrides &&
    rule?.automatic &&
    !rule.actions.transferAccountId &&
    suggestions.filter((suggestion) => suggestion.automatic && !suggestion.unavailable).length === 1
      ? rule
      : undefined;
  useEffect(() => {
    onPrepared(
      item.id,
      formPrepared && !draft
        ? ready && formPrepared.suggestion?.candidateRevision === data?.candidateRevision
          ? formPrepared.suggestion
          : undefined
        : target?.action === 'merge' && data && ready && !missingReason
          ? {
              action: 'merge',
              bookingId: target.id,
              candidateRevision: data.candidateRevision,
              label: `Mit Buchung ${shortDay(target.date)} zusammenführen`,
            }
          : safeRule && data
            ? {
                action: 'rule',
                ruleId: safeRule.id,
                revision: safeRule.revision,
                candidateRevision: data.candidateRevision,
                label: safeRule.name,
                bulkSafe: true,
              }
            : undefined,
    );
  }, [onPrepared, item.id, safeRule, data, target, ready, missingReason, formPrepared, draft]);
  useEffect(() => {
    if (editing)
      row.current
        ?.querySelector<HTMLInputElement | HTMLSelectElement>(
          '.bank-row-editor input, .bank-row-editor select',
        )
        ?.focus();
  }, [editing]);
  const choose = (changes: Partial<Omit<Draft, 'revision'>>) => {
    if (!data) return;
    setFormPrepared(null);
    setDraft((current) => ({ revision: data!.candidateRevision, ...current, ...changes }));
    setEditing(undefined);
    row.current?.focus();
  };
  const openFullForm = () => {
    if (!locked) {
      row.current?.focus();
      setActive(true);
      setEditing(undefined);
      openBankCandidateReview(id);
    }
  };
  const navigate = (event: KeyboardEvent<HTMLTableRowElement>) => {
    if (
      !row.current?.contains(event.target as Node) ||
      (event.target as HTMLElement).closest('dialog')
    )
      return;
    if (event.key === 'Enter' && event.target === event.currentTarget) {
      event.preventDefault();
      openFullForm();
      return;
    }
    if (editing) return;
    if (
      (event.key === 'ArrowDown' || event.key === 'ArrowUp') &&
      (event.target === event.currentTarget || (event.target as HTMLElement).tagName === 'BUTTON')
    ) {
      const rows = [
        ...event.currentTarget
          .closest('tbody')!
          .querySelectorAll<HTMLTableRowElement>('.bank-v1-row'),
      ];
      const next = rows[rows.indexOf(event.currentTarget) + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next) {
        event.preventDefault();
        next.focus();
      }
    }
  };
  const confirm = () => {
    if (!data || missing || locked) return;
    setSaving(true);
    void write(
      () =>
        request<{ groupId: string; bookingId?: string }>(
          'POST',
          `/api/bank-sync/candidates/${encodeURIComponent(id)}/${data.existingTransfer ? 'confirm' : (target?.action ?? 'confirm')}`,
          data.existingTransfer
            ? { categoryId: null, candidateRevision: data.candidateRevision }
            : target
              ? {
                  bookingId: target.id,
                  candidateRevision: data.candidateRevision,
                }
              : rule
                ? {
                    categoryId: null,
                    candidateRevision: data.candidateRevision,
                    ...(counterAccount && { verifyNewTransfer: true }),
                    ...(ruleOverrides
                      ? {
                          actions: {
                            ...rule.actions,
                            ...(draft?.payeeId !== undefined ? { payeeId } : {}),
                            ...(categoryId && !ruleTarget ? { categoryId } : {}),
                          },
                        }
                      : { ruleId: rule.id, revision: rule.revision }),
                  }
                : counterAccount
                  ? {
                      categoryId: null,
                      candidateRevision: data.candidateRevision,
                      verifyNewTransfer: true,
                      actions: { transferAccountId: counterAccount.id },
                    }
                  : {
                      categoryId: categoryId || null,
                      candidateRevision: data.candidateRevision,
                      actions: {
                        categoryId: categoryId || null,
                        payeeId,
                        ...(isIncome ? { incomeTypeId: draft.incomeTypeId } : {}),
                      },
                    },
        ),
      () => 'Bankumsatz als Buchung bestätigt.',
    )
      .then((result) => {
        if (result?.bookingId && !target && !data.existingTransfer) {
          if (counterAccount) onConfirmed(result.bookingId, true);
          else if (categoryId || isIncome || rule?.actions.splits || rule?.actions.incomeTypeId)
            onConfirmed(result.bookingId);
        }
      })
      .finally(() => setSaving(false));
  };
  const rawName = item.bankCandidate?.payeeName || item.bankCandidate?.memo || item.title;
  const shownName = readableBankPayee(rawName);
  const matchOptions = targets.map((match) => ({
    id: `${match.action}:${match.id}`,
    label: `${match.action === 'transfer' ? 'Umbuchung verbinden' : 'Mit Buchung zusammenführen'}: ${match.accountName} · ${shortDay(match.date)}`,
    ...(match.action === 'transfer' ? { group: 'Konten' } : {}),
  }));
  const ruleIncome = rule?.actions.incomeTypeId;
  const value =
    (data?.existingTransfer ? 'Bestehende Umbuchung ergänzen' : undefined) ??
    matchOptions.find((entry) => entry.id === `${target?.action}:${target?.id}`)?.label ??
    counterAccount?.name ??
    (isIncome || ruleIncome
      ? (incomeTypes.find(
          (entry) => entry.id === incomeOptionPrefix + (draft?.incomeTypeId ?? ruleIncome ?? ''),
        )?.label ?? 'Zu verteilen')
      : undefined) ??
    category?.name ??
    rule?.name ??
    '';
  const hint = target
    ? 'Passende eigene Buchung'
    : rule
      ? `Regel: ${rule.name}`
      : !draft && transferId
        ? 'Wiederkehrende Umbuchung'
        : !draft && category && preparedCategory
          ? preparedCategory.basis
          : !draft && category && payee
            ? payee.defaultCategoryId
              ? `Standardkategorie für ${payee.name}`
              : `Wie zuletzt bei ${payee.name}`
            : undefined;
  const openEditor = (cell: 'payee' | 'category') => {
    setActive(true);
    setEditing(cell);
  };
  const chooseAssignment = (id: string) => {
    const next = {
      categoryId: '',
      incomeTypeId: undefined,
      ruleId: null,
      target: undefined,
      transferAccountId: undefined,
    };
    if (id.startsWith(transferOptionPrefix))
      choose({ ...next, transferAccountId: id.slice(transferOptionPrefix.length) });
    else if (id.startsWith(incomeOptionPrefix))
      choose({ ...next, incomeTypeId: id.slice(incomeOptionPrefix.length) });
    else if (id.startsWith('rule:')) {
      const ruleId = id.slice('rule:'.length);
      const selectedRule = availableRules.find((entry) => entry.id === ruleId);
      choose({
        ...next,
        categoryId: undefined,
        ...(selectedRule?.actions.payeeId || selectedRule?.actions.transferAccountId
          ? { payeeId: undefined }
          : {}),
        ruleId,
      });
    } else if (matchOptions.some((entry) => entry.id === id)) choose({ ...next, target: id });
    else choose({ ...next, categoryId: id });
  };
  return (
    <tr
      ref={row}
      tabIndex={0}
      className="rev-row bank-inbox-row bank-v1-row bank-editable-row"
      data-testid="inbox-row"
      data-bank-candidate-id={item.refId}
      onFocus={() => {
        if (!preparation) setActive(true);
      }}
      onKeyDown={navigate}
      onKeyDownCapture={(event) => {
        if (
          !row.current?.contains(event.target as Node) ||
          (event.target as HTMLElement).closest('dialog')
        )
          return;
        if (editing && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setEditing(undefined);
          row.current?.focus();
        }
      }}
      onClick={(event) => {
        if (isBankRowBackground(event)) openFullForm();
      }}
    >
      <td className="bank-v1-select">
        {onSelect && (
          <label className="bank-select">
            <input
              type="checkbox"
              checked={selected}
              disabled={locked}
              aria-label={`Bankzeile auswählen: ${item.bankCandidate?.payeeName ?? item.id}`}
              onChange={(event) => onSelect(event.target.checked)}
            />
          </label>
        )}
      </td>
      <td className="bank-v1-payee">
        {transferring ? (
          <strong>{shownName}</strong>
        ) : editing === 'payee' && !locked ? (
          <div className="bank-row-editor">
            <Select
              aria-label="Empfänger"
              value=""
              onChange={(event) =>
                choose({
                  payeeId: event.target.value,
                  ruleId: draft?.ruleId ?? null,
                  target: undefined,
                  transferAccountId: undefined,
                })
              }
            >
              <option value="" disabled hidden>
                Empfänger wählen
              </option>
              {payee && <option value={payee.id}>{payee.name} · Vorschlag</option>}
              {payees.data?.payees
                .filter((entry) => !entry.systemKind && entry.id !== payeeId)
                .map((payee) => (
                  <option key={payee.id} value={payee.id}>
                    {payee.name}
                  </option>
                ))}
            </Select>
          </div>
        ) : (
          <button
            type="button"
            className="bank-payee-btn"
            aria-label={
              payee ? `Empfänger ändern: ${payee.name}` : `Empfänger wählen: ${shownName}`
            }
            title={missing?.cell === 'payee' ? missing.reason : (payee?.name ?? 'Empfänger wählen')}
            disabled={locked}
            onClick={() => openEditor('payee')}
          >
            <strong>{payee?.name ?? shownName}</strong>
          </button>
        )}
        <div className="bank-v1-meta">
          <span>{item.bankCandidate ? shortDay(item.bankCandidate.date) : ''}</span>
          {(rawName !== shownName ||
            (!transferring && (payee ? rawName !== payee.name : editing === 'payee'))) && (
            <small className="bank-v1-raw" title={rawName}>
              {rawName}
            </small>
          )}
          <small className="bank-v1-phone-source">
            {item.bankCandidate?.accountName} · Bank-Sync
          </small>
        </div>
      </td>
      <td className="bank-v1-source" data-missing={missing?.cell === 'source' || undefined}>
        <span title={ASTRA_PREVIEW ? (item.bankCandidate?.accountName ?? undefined) : undefined}>
          {item.bankCandidate?.accountName ?? 'Konto fehlt'}
        </span>
        <small>Bank-Sync</small>
      </td>
      <td className="bank-v1-suggestion">
        <BankInlineEditor
          value={value}
          hint={hint}
          editing={editing === 'category'}
          disabled={locked || Boolean(data?.existingTransfer)}
          categories={categories}
          options={[
            ...incomeTypes,
            ...bankAccountOptions(transferChoices),
            ...matchOptions,
            ...availableRules.map((entry) => ({
              id: 'rule:' + entry.id,
              label: entry.name,
              group: 'Vorschläge',
            })),
          ]}
          onOpen={() => openEditor('category')}
          onSelect={chooseAssignment}
        />
        <BankCandidate
          id={id}
          hideTrigger
          initialDraft={
            draft
              ? {
                  payeeId,
                  categoryId,
                  ruleId: ruleId ?? null,
                  ...(isIncome ? { incomeTypeId: draft.incomeTypeId } : {}),
                }
              : undefined
          }
          description={
            item.bankCandidate
              ? `${item.bankCandidate.payeeName || item.bankCandidate.memo} · ${nativeCurrency(item.bankCandidate.amountCents, item.bankCandidate.currency)} · ${item.bankCandidate.accountName}`
              : item.title
          }
          onConfirmed={onConfirmed}
          onPrepared={prepareForm}
          onDismiss={onResolve}
        />
      </td>
      <td className="bank-v1-amount num">
        {item.bankCandidate
          ? nativeCurrency(item.bankCandidate.amountCents, item.bankCandidate.currency)
          : '—'}
      </td>
      <td className="bank-v1-action">
        <BankRowConfirm
          payee={payee?.name ?? shownName}
          amount={
            item.bankCandidate
              ? nativeCurrency(item.bankCandidate.amountCents, item.bankCandidate.currency)
              : '—'
          }
          locked={locked}
          reason={missingReason}
          onConfirm={confirm}
        />
      </td>
    </tr>
  );
});
