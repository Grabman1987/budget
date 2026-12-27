import { userText } from '../api/error-text';
import { bookingCounterparty } from '../ledger/booking-counterparty';
import { amountOf } from '../ledger/booking-model';
import type { ListedBooking } from '../ledger/types';
import { isMonth, monthLabel } from '../nav/month';
import { LEGACY_LOCK_REASON } from './queue-store';

import type { QueuedBooking } from './queue-store';

export interface QueueNames {
  accounts: { id: string; name: string }[];
  categories: { id: string; name: string }[];
}

export function describeQueuedBooking(
  item: QueuedBooking,
  names: QueueNames,
  booking?: ListedBooking,
) {
  const { input, draft, change } = item;
  const patch = change?.patch;
  const isChange = Boolean(change) || input.type === 'change';
  const date = patch?.date || (input.type !== 'change' ? input.date : draft.date) || booking?.date;
  const draftAmount = amountOf(draft.amount);
  const amountCents =
    patch?.amountCents ??
    (input.type === 'transfer'
      ? -input.amountCents
      : input.type === 'booking'
        ? input.amountCents
        : (booking?.amountCents ??
          (draftAmount === undefined
            ? undefined
            : draft.kind === 'income'
              ? draftAmount
              : -draftAmount)));
  const accountId =
    patch?.accountId ??
    (input.type === 'transfer'
      ? input.fromAccountId
      : input.type === 'booking'
        ? input.accountId
        : draft.accountId || booking?.accountId);
  const accountName = (id: string | null | undefined) =>
    names.accounts.find((account) => account.id === id)?.name ??
    (id === booking?.accountId ? booking?.accountName : undefined) ??
    (id === booking?.transferAccountId ? booking?.transferAccountName : undefined);
  const transferAccountId = input.type === 'transfer' ? input.toAccountId : draft.toAccountId;
  const destination = accountName(transferAccountId);
  const transfer = input.type === 'transfer' || draft.kind === 'transfer';
  const payee =
    patch?.payeeId === null
      ? null
      : draft.payee ||
        (input.type === 'booking' ? input.payeeName : undefined) ||
        booking?.payeeName;
  const memo =
    patch?.memo !== undefined
      ? patch.memo
      : draft.memo || (input.type !== 'change' ? input.memo : undefined) || booking?.memo;
  const title = bookingCounterparty({
    payeeName: payee ?? null,
    memo: memo ?? null,
    amountCents: amountCents ?? 0,
    transferId: booking?.transferId ?? (transfer ? 'transfer' : null),
    transferAccountName: booking?.transferAccountName ?? destination ?? null,
  });

  const changes = isChange ? [] : ['Neue Buchung'];
  if (transfer && !isChange)
    changes.push(destination ? `Umbuchung auf ${destination}` : 'Umbuchung');
  const splits =
    patch?.splits ?? (input.type === 'booking' && !isChange ? input.splits : undefined);
  if (splits?.length === 1 && !splits[0]?.transferAccountId) {
    const id = splits[0]?.categoryId;
    const category =
      names.categories.find((entry) => entry.id === id)?.name ??
      booking?.splits.find((split) => split.categoryId === id)?.categoryName;
    changes.push(
      category
        ? `Kategorie → ${category}`
        : id
          ? 'Kategorie geändert'
          : splits[0]?.incomeTypeId || (amountCents && amountCents > 0)
            ? 'Zu verteilen'
            : 'Ohne Kategorie',
    );
  } else if (patch?.splits) {
    changes.push('Aufteilung geändert');
  }
  if (patch?.status === 'confirmed') changes.push('Bestätigt');
  if (patch?.status === 'pending') changes.push('Als offen markiert');
  if (patch?.date !== undefined) changes.push('Datum geändert');
  if (patch?.amountCents !== undefined) changes.push('Betrag geändert');
  if (patch?.accountId !== undefined) changes.push('Konto geändert');
  if (patch?.payeeId !== undefined) changes.push('Empfänger geändert');
  if (patch?.memo !== undefined) changes.push('Notiz geändert');
  if (patch?.flag !== undefined) changes.push('Markierung geändert');
  if (patch?.projectId !== undefined) changes.push('Projekt geändert');
  if (patch?.repeat !== undefined) changes.push('Wiederholung geändert');
  if (patch?.incomeNextMonth !== undefined) changes.push('Budgetmonat geändert');

  const monthLock = item.rejectionCode === 'month_locked' || item.rejectionCode === 'month_closed';
  const legacyLock = !item.rejectionCode && item.reason === LEGACY_LOCK_REASON;
  const month = (booking?.date ?? date)?.slice(0, 7);
  const lockedMonth =
    item.rejected && monthLock && isMonth(month) && (!patch?.date || patch.date.startsWith(month))
      ? month
      : undefined;
  const reason = lockedMonth
    ? `${monthLabel(lockedMonth)} ist abgeschlossen.`
    : monthLock
      ? 'Ein betroffener Monat ist abgeschlossen.'
      : userText(
          legacyLock ? 'Die Buchung ist für diese Änderung gesperrt.' : item.reason,
          item.rejected ? 'Diese Änderung konnte nicht gespeichert werden.' : '',
        );

  return {
    title,
    date,
    account: accountName(accountId),
    amountCents,
    currency: booking?.currency ?? 'EUR',
    memo: memo?.trim() === title ? undefined : memo,
    change: changes.join(' · ') || 'Buchung geändert',
    reason,
    lockedMonth,
  };
}

/** Only assert a missing change when a fresh row differs in a field this patch sets. */
export function queuedChangeDiffers(item: QueuedBooking, booking: ListedBooking): boolean {
  const patch = item.change?.patch;
  if (!patch) return false;
  const fields = [
    'accountId',
    'date',
    'amountCents',
    'payeeId',
    'memo',
    'flag',
    'projectId',
  ] as const;
  if (fields.some((key) => patch[key] !== undefined && patch[key] !== booking[key])) return true;
  if (
    patch.status !== undefined &&
    patch.status !== (booking.status === 'reconciled' ? 'confirmed' : booking.status)
  )
    return true;
  return (
    patch.splits?.some((split, index) => {
      const saved = booking.splits[index];
      return (
        !saved || split.categoryId !== saved.categoryId || split.amountCents !== saved.amountCents
      );
    }) === true ||
    (patch.splits !== undefined && patch.splits.length !== booking.splits.length)
  );
}
