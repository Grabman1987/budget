import { Button, Field, TextInput, maskMoneyText, useAmountPrivacy } from '@budget/ui';
import { cents, formatDecimal, parseAmount } from '@budget/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { AccountFormDialog } from './account-form-dialog';
import { saveValuations } from './api';
import { longDay, nativeCurrency } from './format';
import { errorText } from './labels';
import { manualDayReason, manualValueReason } from './manual-value';
import { useLedgerWrites } from './mutations';
import { LEDGER_KEY } from './queries';
import type { AccountRow } from './types';
import './value-table.css';

const pluralValues = (count: number) => (count === 1 ? '1 Wert' : `${count} Werte`);

/** An open account whose value the owner types in: no closing balance, no priced holdings. */
export const isManuallyValued = (
  account: Pick<AccountRow, 'type' | 'closedAt' | 'hasHoldings' | 'openingDate'>,
  today: string,
): boolean =>
  (account.type === 'p2p' || account.type === 'other_asset') &&
  !account.closedAt &&
  !account.hasHoldings &&
  account.openingDate <= today;

/** "Werte aktualisieren" (F25): the values of several accounts on one day, all or none. */
export function ValueTableDialog({
  accounts,
  today,
  focusId,
  onClose,
}: {
  accounts: readonly AccountRow[];
  today: string;
  /** The account whose field takes the focus first. */
  focusId?: string | undefined;
  onClose: () => void;
}) {
  return (
    <AccountFormDialog open onClose={onClose} title="Werte aktualisieren">
      <ValueTable accounts={accounts} today={today} focusId={focusId} onDone={onClose} />
    </AccountFormDialog>
  );
}

function ValueTable({
  accounts,
  today,
  focusId,
  onDone,
}: {
  accounts: readonly AccountRow[];
  today: string;
  focusId: string | undefined;
  onDone: () => void;
}) {
  useAmountPrivacy();
  const qc = useQueryClient();
  const writes = useLedgerWrites();
  const [date, setDate] = useState(today);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!focusId) return;
    // The dialog itself opens after this effect and would take the focus back.
    const frame = requestAnimationFrame(() =>
      list.current?.querySelector<HTMLInputElement>(`[data-account="${focusId}"] input`)?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, [focusId]);

  const rows = accounts
    .filter((account) => isManuallyValued(account, today))
    .map((account) => {
      const text = texts[account.id] ?? '';
      const reason =
        text.trim() === ''
          ? null
          : (manualDayReason(date, today, account) ?? manualValueReason(text));
      const amount = parseAmount(text);
      const next = text.trim() !== '' && amount.ok && !reason ? amount.cents : null;
      return { account, text, reason, next, previous: account.manualValueCents ?? null };
    });
  const filled = rows.filter((row) => row.text.trim() !== '');
  const problem = filled.find((row) => row.reason);
  const save = useMutation({
    mutationFn: () =>
      saveValuations({
        date,
        values: filled.map((row) => ({
          accountId: row.account.id,
          valueCents: row.next!,
          previousValueCents: row.previous!,
          previousDate: row.account.lastValuedOn ?? null,
        })),
      }),
    onSuccess: (result) => {
      writes.offerUndo(`${pluralValues(result.count)} aktualisiert.`, result.groupId);
      onDone();
    },
    // Also after a refusal: the values on screen were outdated.
    onSettled: () => void qc.invalidateQueries({ queryKey: LEDGER_KEY }),
  });
  const ready =
    filled.length > 0 && filled.every((row) => row.next !== null && row.previous !== null);

  return (
    <form
      className="kform value-table"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !save.isPending) save.mutate();
      }}
    >
      <Field label="Stichtag">
        {({ id }) => (
          <TextInput
            id={id}
            type="date"
            value={date}
            max={today}
            required
            onChange={(event) => setDate(event.target.value)}
          />
        )}
      </Field>
      <div>
        <div className="value-row value-head" aria-hidden="true">
          <span>Konto</span>
          <span>Bisher</span>
          <span>Vom</span>
          <span>Neuer Wert</span>
          <span>Änderung</span>
        </div>
        <ul ref={list}>
          {rows.map(({ account, text, reason, next, previous }) => {
            const name = maskMoneyText(account.name);
            const change = next === null || previous === null ? null : cents(next - previous);
            return (
              <li className="value-row" key={account.id} data-account={account.id}>
                <strong title={name}>{name}</strong>
                <span>
                  <span className="sr-only">Bisher </span>
                  {previous === null ? '–' : nativeCurrency(previous, account.currency)}
                </span>
                <span>
                  <span className="sr-only">vom </span>
                  {account.lastValuedOn ? longDay(account.lastValuedOn) : '–'}
                </span>
                <TextInput
                  money
                  inputMode="decimal"
                  autoComplete="off"
                  aria-label={`Neuer Wert: ${name} in ${account.currency}`}
                  aria-invalid={reason !== null}
                  value={text}
                  onChange={(event) => setTexts({ ...texts, [account.id]: event.target.value })}
                  onBlur={() => {
                    if (next !== null) setTexts({ ...texts, [account.id]: formatDecimal(next) });
                  }}
                />
                <output>
                  {change === null ? '' : nativeCurrency(change, account.currency, change !== 0)}
                </output>
              </li>
            );
          })}
        </ul>
      </div>
      {problem && (
        <p role="status">
          {maskMoneyText(problem.account.name)}: {problem.reason}
        </p>
      )}
      {save.isError && (
        <p className="field-error" role="alert">
          {maskMoneyText(errorText(save.error))}
        </p>
      )}
      <div className="panel-actions">
        <Button variant="primary" type="submit" disabled={!ready || save.isPending}>
          {filled.length === 0 ? 'Werte speichern' : `${pluralValues(filled.length)} speichern`}
        </Button>
      </div>
    </form>
  );
}
