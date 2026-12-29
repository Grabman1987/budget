import { readableBankPayee } from '@budget/domain';
import { ASTRA_PREVIEW } from '../shell/astra-preview';
import { QueuedChangeStatus } from './queued-change-status';
import { Select, useAmountPrivacy } from '@budget/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { request } from '../api/http';
import {
  BankInlineEditor,
  BankRowConfirm,
  bankAccountOptions,
  bankIncomeOptions,
  incomeOptionPrefix,
  isBankRowBackground,
  transferOptionPrefix,
} from './bank-inline-editor';
import { bookingAssignmentQuery } from '../assignment/api';
import { useBudgetWrite } from '../budget/use-category-writes';
import { pickableCategories } from '../ledger/capture-model';
import { nativeCurrency, shortDay } from '../ledger/format';
import { accountsQuery, lookupsQuery, payeesQuery } from '../ledger/queries';
import { bankTransferTargets, CounterpartPicker, useBankTransfer } from '../ledger/bank-transfer';
import type { BookingPatch } from '../ledger/api';
import type { InboxBooking } from './api';
import {
  bankBookingMatchesQuery,
  invoiceSettlementLabel,
  type PreparedBankSuggestion,
} from './bank-candidate';

/** The row's current payee/category choice, handed to the full booking form. */
export type BookingPrefill = {
  payeeId: string | null;
  payeeName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  incomeTypeId?: string | null;
};

type Draft = {
  payeeId?: string;
  payeeName?: string;
  assignment?: string;
};

/**
 * A bank booking that is still unclassified: payee and category are proposed by the server
 * (read-only) and can be corrected and confirmed in the row with ONE booking patch.
 */
export function BankBookingRow({
  item,
  selected,
  onSelect,
  onPrepared,
  onEdit,
  onConfirmed,
  onConfirmInline,
  busy,
}: {
  item: InboxBooking;
  selected: boolean;
  onSelect: ((checked: boolean) => void) | undefined;
  onPrepared: (id: string, suggestion: PreparedBankSuggestion | undefined) => void;
  onEdit: (id: string, prefill?: BookingPrefill) => void;
  onConfirmed: (id: string, transfer?: boolean) => void;
  onConfirmInline: (id: string, patch: BookingPatch) => void;
  busy: boolean;
}) {
  useAmountPrivacy();
  const row = useRef<HTMLTableRowElement>(null);
  const [active, setActive] = useState(false);
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined');
  const [draft, setDraft] = useState<Draft>({});
  const [editing, setEditing] = useState<'payee' | 'category'>();
  const suggestion = item.suggestion;
  const write = useBudgetWrite();
  const [transferBusy, setTransferBusy] = useState(false);
  const transfer = suggestion?.transfer;
  const bankTransfer = useBankTransfer(item.bookingId);
  const [counterpartId, setCounterpartId] = useState('');
  const accounts = useQuery({ ...accountsQuery(), enabled: active, subscribed: active });
  // Lookups are fetched only once somebody edits the row.
  const lookups = useQuery({ ...lookupsQuery(), enabled: active, subscribed: active });
  const payees = useQuery({ ...payeesQuery(), enabled: active, subscribed: active });
  useEffect(() => {
    if (visible || !row.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(row.current);
    return () => observer.disconnect();
  }, [visible]);
  const rules = useQuery({
    ...bookingAssignmentQuery(item.bookingId),
    enabled: visible,
    subscribed: visible,
  });
  const matches = useQuery({
    ...bankBookingMatchesQuery(item.bookingId),
    enabled: visible && item.status === 'pending',
    subscribed: visible,
  });
  useEffect(() => {
    if (editing)
      row.current
        ?.querySelector<HTMLInputElement | HTMLSelectElement>(
          '.bank-row-editor input, .bank-row-editor select',
        )
        ?.focus();
  }, [editing]);

  const payeeChanged = draft.payeeId !== undefined;
  const payeeId = draft.payeeId ?? suggestion?.payeeId ?? '';
  const payeeName = draft.payeeName ?? suggestion?.payeeName ?? item.payeeName ?? '';
  const chosenPayee = payees.data?.payees.find((entry) => entry.id === payeeId);
  // A different payee drops the history-based category; its own default may apply.
  const categories = pickableCategories(undefined, lookups.data).filter(
    (entry) =>
      !lookups.data?.categories.find((c) => c.id === entry.id)?.hiddenAt &&
      (item.amountCents >= 0 || entry.kind !== 'income'),
  );
  const targets =
    item.status === 'reconciled' || rules.data?.reviewedOn
      ? []
      : bankTransferTargets(accounts.data?.accounts ?? [], item.accountId, item.currency);
  const incomeOptions =
    item.amountCents > 0 ? bankIncomeOptions(lookups.data?.incomeTypes ?? []) : [];
  const matchesAvailable = item.status === 'pending' && !matches.isError && !matches.isFetching;
  const mergeMatches = matchesAvailable ? (matches.data?.merge ?? []) : [];
  const transferMatches = matchesAvailable ? (matches.data?.transfers ?? []) : [];
  const links = [
    ...(['merge', 'transfer'] as const).flatMap((action) =>
      (action === 'merge' ? mergeMatches : transferMatches).map((match) => ({
        action,
        invoice: false,
        bookingId: match.id,
        id: `${action}:${match.id}`,
        label: `${action === 'merge' ? 'Mit Buchung zusammenführen' : 'Umbuchung verbinden'}: ${match.accountName} · ${shortDay(match.date)}`,
      })),
    ),
    // F8: an own pending invoice the bank paid later, less what was refunded. Never preselected.
    ...(matchesAvailable ? (matches.data?.invoices ?? []) : []).map((match) => ({
      action: 'merge' as const,
      invoice: true,
      bookingId: match.id,
      id: `merge:${match.id}`,
      label: invoiceSettlementLabel(match),
    })),
  ];
  const ruleOptions =
    rules.data?.reviewedOn || item.status === 'reconciled'
      ? []
      : (rules.data?.suggestions ?? []).filter(
          ({ unavailable, actions }) =>
            !unavailable &&
            Boolean(
              actions.categoryId ||
              actions.incomeTypeId ||
              actions.transferAccountId ||
              actions.splits?.length,
            ),
        );
  const defaultRule =
    ruleOptions.length === 1 &&
    (!suggestion?.categoryId || suggestion.ruleId === ruleOptions[0]?.id)
      ? ruleOptions[0]
      : undefined;
  const manualCategory = payeeChanged ? chosenPayee?.defaultCategoryId : suggestion?.categoryId;
  const sureLinks = links.filter((option) => !option.invoice);
  const defaultLink = sureLinks.length === 1 ? sureLinks[0] : undefined;
  const proposedAssignment = transfer
    ? 'rule:' + transfer.ruleId
    : (defaultLink?.id ?? (defaultRule ? 'rule:' + defaultRule.id : undefined));
  const assignment =
    draft.assignment ?? ((!payeeChanged && proposedAssignment) || manualCategory || '');
  const link = links.find((option) => option.id === assignment);
  const rule = ruleOptions.find((option) => 'rule:' + option.id === assignment);
  const card = transfer && assignment === 'rule:' + transfer.ruleId ? transfer : undefined;
  const targetId = assignment.startsWith(transferOptionPrefix)
    ? assignment.slice(transferOptionPrefix.length)
    : '';
  const isIncome = assignment.startsWith(incomeOptionPrefix);
  const incomeTypeId = isIncome ? assignment.slice(incomeOptionPrefix.length) || null : null;
  const categoryId =
    targetId || isIncome || /^(merge|transfer|rule):/.test(assignment)
      ? (rule?.actions.categoryId ?? '')
      : assignment;
  const categoryName =
    categories.find((entry) => entry.id === categoryId)?.name ??
    (categoryId === suggestion?.categoryId ? suggestion.categoryName : null) ??
    '';
  const value =
    card?.label ??
    link?.label ??
    targets.find((account) => account.id === (targetId || rule?.actions.transferAccountId))?.name ??
    incomeOptions.find((option) => option.id === assignment)?.label ??
    (categoryName || rule?.name || '');
  const basis = rule
    ? `Regel: ${rule.name}`
    : (card?.label ??
      (link
        ? 'Passende eigene Buchung'
        : !payeeChanged && draft.assignment === undefined
          ? (suggestion?.basis ?? undefined)
          : undefined));
  // An invoice settlement is the owner's single decision; it never joins a prepared bulk step.
  const mergeId = link?.action === 'merge' && !link.invoice ? link.bookingId : undefined;
  const mergeLabel = mergeId ? link?.label : undefined;
  useEffect(() => {
    const prepared: PreparedBankSuggestion | undefined =
      mergeId && mergeLabel
        ? { action: 'merge', bookingId: mergeId, label: mergeLabel }
        : rule && !payeeChanged
          ? { action: 'rule', ruleId: rule.id, revision: rule.revision, label: rule.name }
          : undefined;
    onPrepared(item.id, prepared);
  }, [onPrepared, item.id, mergeId, mergeLabel, rule, payeeChanged]);
  const locked = busy || transferBusy;
  const reason =
    bankTransfer.candidates.length && !counterpartId
      ? 'Gegenbuchung wählen, um zu bestätigen.'
      : targetId && !targets.some((account) => account.id === targetId)
        ? 'Zielkonto nicht verfügbar.'
        : link || card || rule || targetId
          ? undefined
          : !categoryId && !incomeTypeId
            ? 'Kategorie wählen, um zu bestätigen.'
            : !suggestion?.singleSplit
              ? 'Mehrere Teilbuchungen. Bitte im Formular bearbeiten.'
              : undefined;
  const openFullForm = () => {
    if (locked) return;
    setEditing(undefined);
    row.current?.focus();
    onEdit(item.bookingId, {
      payeeId: payeeId || null,
      payeeName: payeeName || null,
      categoryId: categoryId || null,
      categoryName: categoryName || null,
      ...(isIncome ? { incomeTypeId } : {}),
    });
  };
  const confirm = async () => {
    if (reason || locked) return;
    if (link || card || rule || targetId) {
      setTransferBusy(true);
      try {
        if (targetId) {
          if (
            await bankTransfer.submit({
              targetAccountId: targetId,
              ...(counterpartId ? { counterpartId } : {}),
            })
          )
            onConfirmed(item.bookingId, true);
        } else if (link) {
          await write(
            () =>
              request<{ groupId: string }>(
                'POST',
                `/api/bank-sync/bookings/${encodeURIComponent(item.bookingId)}/${link.action}`,
                { bookingId: link.bookingId },
              ),
            () =>
              link.invoice
                ? 'Rechnung beglichen.'
                : link.action === 'merge'
                  ? 'Mit eigener Buchung zusammengeführt.'
                  : 'Als Umbuchung verbunden.',
          );
        } else {
          const selectedRule = card ?? rule!;
          const result = await write(
            () =>
              request<{ groupId: string }>(
                'POST',
                `/api/assignment-rules/bookings/${encodeURIComponent(item.bookingId)}/apply`,
                {
                  ruleId: 'ruleId' in selectedRule ? selectedRule.ruleId : selectedRule.id,
                  revision: selectedRule.revision,
                  confirm: true,
                },
              ),
            () => 'Buchung bestätigt.',
          );
          if (result && (card || rule?.actions.transferAccountId))
            onConfirmed(item.bookingId, true);
        }
      } finally {
        setTransferBusy(false);
      }
      return;
    }
    onConfirmInline(item.bookingId, {
      ...(item.status === 'pending' ? { status: 'confirmed', acceptInReview: true } : {}),
      // Confirmed in review earlier but still open here (no category): the owner's check is the
      // explicit release, otherwise the row could never be completed. Reconciled rows stay locked.
      ...(rules.data?.reviewedOn && item.status !== 'reconciled' ? { unlockReconciled: true } : {}),
      ...(payeeId ? { payeeId } : {}),
      splits: [
        {
          amountCents: item.amountCents,
          categoryId: categoryId || null,
          ...(isIncome ? { incomeTypeId } : {}),
        },
      ],
    });
  };
  const choose = (id: string) => {
    bankTransfer.reset();
    setCounterpartId('');
    setDraft((current) => ({ ...current, assignment: id }));
    setEditing(undefined);
    row.current?.focus();
  };
  const keys = (event: KeyboardEvent<HTMLTableRowElement>) => {
    if (event.key === 'Enter' && event.target === event.currentTarget) openFullForm();
    if (event.key === 'Escape' && editing && row.current?.contains(event.target as Node)) {
      event.preventDefault();
      event.stopPropagation();
      setEditing(undefined);
      row.current?.focus();
    }
  };
  const openEditor = (cell: 'payee' | 'category') => {
    setActive(true);
    setEditing(cell);
  };
  // Without a payee the bank text is already the card title.
  const shownName = readableBankPayee(payeeName || item.memo || 'Bankbuchung');
  const rawText =
    item.memo &&
    (payeeName || shownName !== item.memo ? item.memo !== shownName : editing === 'payee')
      ? item.memo
      : null;
  const select = (
    <label className="bank-select">
      <input
        type="checkbox"
        checked={selected}
        disabled={locked}
        aria-label={`Bankzeile auswählen: ${item.payeeName ?? item.memo ?? item.id}`}
        onChange={(event) => onSelect?.(event.target.checked)}
      />
    </label>
  );
  return (
    <tr
      ref={row}
      className="rev-row bank-inbox-row bank-v1-row bank-editable-row bank-booking-row"
      data-testid="inbox-row"
      tabIndex={0}
      onKeyDownCapture={keys}
      onClick={(event) => {
        if (isBankRowBackground(event)) openFullForm();
      }}
    >
      <td className="bank-v1-select">{onSelect && select}</td>
      <td className="bank-v1-payee">
        {editing === 'payee' && !locked ? (
          <div className="bank-row-editor">
            <Select
              aria-label="Empfänger"
              value=""
              onChange={(event) => {
                const picked = payees.data?.payees.find((p) => p.id === event.target.value);
                if (!picked) return;
                setDraft((current) => ({
                  ...current,
                  payeeId: picked.id,
                  payeeName: picked.name,
                  ...(current.assignment?.startsWith('rule:') && categoryId
                    ? { assignment: categoryId }
                    : {}),
                }));
                setEditing(undefined);
                row.current?.focus();
              }}
            >
              <option value="" disabled hidden>
                Empfänger wählen
              </option>
              {payeeId && <option value={payeeId}>{payeeName} · Vorschlag</option>}
              {payees.data?.payees
                .filter((entry) => !entry.systemKind && entry.id !== payeeId)
                .map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
            </Select>
          </div>
        ) : (
          <button
            type="button"
            className="bank-payee-btn"
            aria-label={
              payeeName ? `Empfänger ändern: ${shownName}` : `Empfänger wählen: ${shownName}`
            }
            title={payeeName ? shownName : 'Empfänger wählen'}
            disabled={locked}
            onClick={() => openEditor('payee')}
          >
            <strong>{shownName}</strong>
          </button>
        )}
        <div className="bank-v1-meta">
          <span>{shortDay(item.date)}</span>
          {rawText && (
            <small className="bank-v1-raw" title={rawText}>
              {rawText}
            </small>
          )}
          <small className="bank-v1-phone-source">{item.accountName} · Bankbuchung</small>
        </div>
        <QueuedChangeStatus bookingId={item.bookingId} />
      </td>
      <td className="bank-v1-source">
        <span title={ASTRA_PREVIEW ? item.accountName : undefined}>{item.accountName}</span>
        <small>Bankbuchung</small>
      </td>
      <td className="bank-v1-suggestion">
        <BankInlineEditor
          value={value}
          hint={basis}
          editing={editing === 'category'}
          disabled={locked}
          categories={categories}
          options={[
            ...incomeOptions,
            ...bankAccountOptions(targets),
            ...links,
            ...ruleOptions.map((entry) => ({
              id: 'rule:' + entry.id,
              label: entry.name,
              group: 'Vorschläge',
            })),
          ]}
          onOpen={() => openEditor('category')}
          onSelect={choose}
        />
        {bankTransfer.candidates.length > 0 && !locked && (
          <CounterpartPicker
            candidates={bankTransfer.candidates}
            value={counterpartId}
            onChange={setCounterpartId}
          />
        )}
      </td>
      <td className="bank-v1-amount num">{nativeCurrency(item.amountCents, item.currency)}</td>
      <td className="bank-v1-action">
        <BankRowConfirm
          payee={shownName}
          amount={nativeCurrency(item.amountCents, item.currency)}
          locked={locked}
          reason={reason}
          onConfirm={() => void confirm()}
        />
      </td>
    </tr>
  );
}
