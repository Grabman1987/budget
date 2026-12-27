import { maskMoneyText, useAmountPrivacy } from '@budget/ui';
import { TriangleAlert } from 'lucide-react';
import { nativeCurrency, shortDay } from '../ledger/format';
import type { AccountLimitNote } from '../ledger/types';
import './account-liquidity.css';

/**
 * One line about an account that dips below zero: a warning when it leaves its credit line (or has
 * none), a plain statement while it stays inside. Same wording on Heute and the account page.
 */
export function AccountLimitLine({
  name,
  note,
  currency = 'EUR',
  suffix = '',
}: {
  name: string;
  note: AccountLimitNote;
  currency?: string;
  suffix?: string;
}) {
  useAmountPrivacy();
  const money = (cents: number) => nativeCurrency(cents, currency);
  if (note.kind === 'overdraft')
    return (
      <p className="account-limit-line">
        Konto {maskMoneyText(name)} · tiefster Stand {money(note.cents)} am {shortDay(note.day)} ·
        im Dispo bis {money(-note.limitCents)}
      </p>
    );
  return (
    <p className="account-limit-line is-breach">
      <TriangleAlert size={16} aria-hidden="true" />
      Konto {maskMoneyText(name)} rutscht am {shortDay(note.day)} auf {money(note.cents)}
      {note.limitCents > 0 && ` · Limit ${money(-note.limitCents)}`}
      {suffix}
    </p>
  );
}
