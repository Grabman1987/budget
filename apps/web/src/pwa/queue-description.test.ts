import { expect, it } from 'vitest';
import { emptyDraft } from '../ledger/booking-model';
import type { ListedBooking } from '../ledger/types';
import { describeQueuedBooking, queuedChangeDiffers } from './queue-description';
import { LEGACY_LOCK_REASON, type QueuedBooking } from './queue-store';

const names = {
  accounts: [
    { id: 'current', name: 'Musterkonto' },
    { id: 'savings', name: 'Mustersparkonto' },
  ],
  categories: [{ id: 'household', name: 'Haushalt' }],
};
const date = '2026-11-20';
const item: QueuedBooking = {
  id: 'synthetic-intent',
  createdAt: 1,
  uncertain: false,
  input: { type: 'booking', accountId: 'current', date, amountCents: -1599, splits: [] },
  draft: { ...emptyDraft('current', date), payee: 'Musterladen' },
};
const booking: ListedBooking = {
  id: 'synthetic-booking',
  accountId: 'current',
  accountName: 'Musterkonto',
  date,
  amountCents: -1599,
  payeeId: null,
  payeeName: null,
  memo: 'Mustertext vom Kontoauszug',
  status: 'pending',
  flag: null,
  transferId: null,
  transferAccountId: null,
  transferAccountName: null,
  projectId: null,
  currency: 'EUR',
  originalAmountCents: null,
  originalCurrency: null,
  splits: [],
  balanceAfterCents: null,
};
const queuedPatch = (patch: NonNullable<QueuedBooking['change']>['patch']): QueuedBooking => ({
  ...item,
  draft: emptyDraft('', ''),
  input: { type: 'change', bookingId: booking.id },
  change: { bookingId: booking.id, patch },
});

it('describes a new expense with the actual signed amount, payee, account and date', () => {
  expect(describeQueuedBooking(item, names)).toMatchObject({
    title: 'Musterladen',
    date,
    account: 'Musterkonto',
    amountCents: -1599,
    change: 'Neue Buchung',
  });
});

it('describes income from input even when the cached draft is missing its payee', () => {
  const income: QueuedBooking = {
    ...item,
    draft: emptyDraft('current', date),
    input: {
      type: 'booking',
      accountId: 'current',
      date,
      amountCents: 1599,
      payeeName: 'Musterverein',
      splits: [{ categoryId: null, amountCents: 1599 }],
    },
  };
  expect(describeQueuedBooking(income, names)).toMatchObject({
    title: 'Musterverein',
    amountCents: 1599,
    change: 'Neue Buchung · Zu verteilen',
  });
});

it('names both accounts of a transfer and shows the debit from the source account', () => {
  const transfer: QueuedBooking = {
    ...item,
    draft: emptyDraft('current', date),
    input: {
      type: 'transfer',
      fromAccountId: 'current',
      toAccountId: 'savings',
      date,
      amountCents: 2300,
    },
  };
  expect(describeQueuedBooking(transfer, names)).toMatchObject({
    account: 'Musterkonto',
    amountCents: -2300,
    change: 'Neue Buchung · Umbuchung auf Mustersparkonto',
  });
});

it('describes a category change with the new category and the cached bank text', () => {
  const description = describeQueuedBooking(
    queuedPatch({ splits: [{ categoryId: 'household', amountCents: -1599 }] }),
    names,
    booking,
  );
  expect(description).toMatchObject({
    title: 'Mustertext vom Kontoauszug',
    date,
    account: 'Musterkonto',
    amountCents: -1599,
    change: 'Kategorie → Haushalt',
  });
  expect(JSON.stringify(description)).not.toContain(booking.id);
});

it('describes confirmation without requiring a capture draft', () => {
  expect(describeQueuedBooking(queuedPatch({ status: 'confirmed' }), names, booking).change).toBe(
    'Bestätigt',
  );
});

it.each(['month_locked', 'month_closed'])('names the refused month for %s', (rejectionCode) => {
  const rejected: QueuedBooking = {
    ...queuedPatch({ status: 'confirmed' }),
    rejected: true,
    reason: LEGACY_LOCK_REASON,
    ...(rejectionCode ? { rejectionCode } : {}),
  };
  expect(describeQueuedBooking(rejected, names, booking)).toMatchObject({
    reason: 'November 2026 ist abgeschlossen.',
    lockedMonth: '2026-11',
  });
});

it('keeps the affected month open-ended on a date change spanning two months', () => {
  const rejected: QueuedBooking = {
    ...queuedPatch({ date: '2026-12-01' }),
    rejected: true,
    rejectionCode: 'month_closed',
  };
  expect(describeQueuedBooking(rejected, names, booking)).toMatchObject({
    reason: 'Ein betroffener Monat ist abgeschlossen.',
    lockedMonth: undefined,
  });
});

it('does not infer a closed month from the old generic lock text', () => {
  expect(
    describeQueuedBooking(
      {
        ...queuedPatch({ status: 'confirmed' }),
        rejected: true,
        reason: LEGACY_LOCK_REASON,
      },
      names,
      booking,
    ),
  ).toMatchObject({
    reason: 'Die Buchung ist für diese Änderung gesperrt.',
    lockedMonth: undefined,
  });
});

it('only reports an unapplied confirmation when the server still shows a pending booking', () => {
  const change = queuedPatch({ status: 'confirmed' });
  expect(queuedChangeDiffers(change, booking)).toBe(true);
  expect(queuedChangeDiffers(change, { ...booking, status: 'confirmed' })).toBe(false);
  expect(queuedChangeDiffers(change, { ...booking, status: 'reconciled' })).toBe(false);
});
