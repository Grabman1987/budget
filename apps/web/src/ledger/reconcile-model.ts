import { bookingCounterparty } from './booking-counterparty';
import type { DuplicateCandidate, ReconcileRow } from './types';

/** A transfer is always named by the other account; the server resolves both kinds of legs. */
export const reconcileRowName = (row: ReconcileRow): string =>
  bookingCounterparty(row.transferAccountName ? { ...row, payeeName: null } : row);

const sumOf = (rows: readonly ReconcileRow[]) =>
  rows.reduce((sum, row) => sum + row.amountCents, 0);

/**
 * App minus bank: the confirmed balance plus the selected pending bookings against the bank.
 * Positive means the app has more. `null` until a bank balance is entered.
 */
export function reconcileDifference(
  bookedCents: number,
  selected: readonly ReconcileRow[],
  bankCents: number | null,
): { selectedCents: number; differenceCents: number | null } {
  const selectedCents = sumOf(selected);
  return {
    selectedCents,
    differenceCents: bankCents === null ? null : bookedCents + selectedCents - bankCents,
  };
}

export type Explanation =
  /** One booking of exactly this amount: selected, left out, or already confirmed. */
  | { kind: 'selected' | 'left' | 'confirmed'; rows: ReconcileRow[] }
  | { kind: 'duplicate'; rows: DuplicateCandidate[] }
  /** The difference is twice this booking: it was probably booked with the wrong sign. */
  | { kind: 'sign'; rows: ReconcileRow[] }
  | { kind: 'last-check'; text: string }
  | { kind: 'none' };

/**
 * What explains a difference, first match wins. All matches of one kind are returned, so an
 * ambiguous one is shown as such; nothing is selected or changed here.
 */
export function explainDifference(input: {
  differenceCents: number;
  selected: readonly ReconcileRow[];
  left: readonly ReconcileRow[];
  confirmed: readonly ReconcileRow[];
  duplicates: readonly DuplicateCandidate[];
  lastCheck: string | null;
}): Explanation | null {
  const { differenceCents: difference, selected, left, confirmed } = input;
  if (difference === 0) return null;
  const of = <T extends { amountCents: number }>(rows: readonly T[], cents: number) =>
    rows.filter((row) => row.amountCents === cents);
  const tooMuch = of(selected, difference);
  if (tooMuch.length) return { kind: 'selected', rows: tooMuch };
  const missing = of(left, -difference);
  if (missing.length) return { kind: 'left', rows: missing };
  const twice = of(input.duplicates, difference);
  if (twice.length) return { kind: 'duplicate', rows: twice };
  const booked = of(confirmed, difference);
  if (booked.length) return { kind: 'confirmed', rows: booked };
  const swapped = [...selected, ...confirmed].filter((row) => row.amountCents * 2 === difference);
  if (swapped.length) return { kind: 'sign', rows: swapped };
  return input.lastCheck ? { kind: 'last-check', text: input.lastCheck } : { kind: 'none' };
}
