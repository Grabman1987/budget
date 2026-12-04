import type { AllocationReason, ContactMovement } from '@budget/domain';
import { monthName } from '../ledger/format';
import { receivableDelta } from './contact-balance';

/** Memo of the booking that `waiveContactOutlay` creates; it is the only marker of a gift. */
export const GIFT_MEMO = 'Geschenk an Kontakt';

interface StatementLike {
  movements: ContactMovement[];
  receipts: {
    receiptSplitId: string;
    allocations: { outlaySplitId: string; amountCents: number }[];
  }[];
}

/** Read-only derivation from the existing statement; no allocation or balance logic of its own. */
export function giftInfo(statement: StatementLike) {
  const memoBySplit = new Map(statement.movements.map((m) => [m.splitId, m.memo?.trim()]));
  const receiptIds = new Set<string>();
  const giftedByOutlay = new Map<string, number>();
  for (const receipt of statement.receipts) {
    if (memoBySplit.get(receipt.receiptSplitId) !== GIFT_MEMO) continue;
    receiptIds.add(receipt.receiptSplitId);
    for (const a of receipt.allocations)
      giftedByOutlay.set(
        a.outlaySplitId,
        (giftedByOutlay.get(a.outlaySplitId) ?? 0) + a.amountCents,
      );
  }
  return { giftReceiptIds: receiptIds, giftedByOutlay };
}

const monthKey = (day: string) => day.slice(0, 7);
export const monthTitle = (day: string) => `${monthName(day)} ${day.slice(0, 4)}`;

/** Running receivable balance (positive = contact owes) after each movement, in statement order. */
export function runningBalances(movements: readonly ContactMovement[]) {
  const after = new Map<string, number>();
  const monthEnd = new Map<string, number>();
  let balance = 0;
  for (const m of movements) {
    balance += receivableDelta(m.amountCents);
    after.set(m.splitId, balance);
    monthEnd.set(monthKey(m.date), balance);
  }
  return { after, monthEnd };
}

/** First index of the "current" stretch: after the last zero balance, never past an open outlay. */
export function currentStretchStart(
  movements: readonly ContactMovement[],
  openSplitIds: ReadonlySet<string>,
): number {
  const { after } = runningBalances(movements);
  let start = 0;
  movements.forEach((m, i) => {
    if (after.get(m.splitId) === 0) start = i + 1;
  });
  const firstOpen = movements.findIndex((m) => openSplitIds.has(m.splitId));
  return firstOpen >= 0 ? Math.min(start, firstOpen) : start;
}

export interface MonthGroup<T extends ContactMovement> {
  key: string;
  title: string;
  rows: T[];
  endBalanceCents: number;
}

/** Month groups of the given rows; the end balance comes from the complete statement. */
export function groupByMonth<T extends ContactMovement>(
  rows: readonly T[],
  monthEnd: ReadonlyMap<string, number>,
): MonthGroup<T>[] {
  const groups: MonthGroup<T>[] = [];
  for (const row of rows) {
    const key = monthKey(row.date);
    let group = groups.find((g) => g.key === key);
    if (!group) {
      group = {
        key,
        title: monthTitle(row.date),
        rows: [],
        endBalanceCents: monthEnd.get(key) ?? 0,
      };
      groups.push(group);
    }
    group.rows.push(row);
  }
  return groups;
}

interface SettlementStatementLike extends StatementLike {
  outlays: { splitId: string; amountCents: number; remainingCents: number }[];
  receipts: {
    receiptSplitId: string;
    allocations: { outlaySplitId: string; amountCents: number }[];
    creditCents: number;
  }[];
  credits?: { receiptSplitId: string; remainingCents: number }[] | undefined;
  creditUses?: { receiptSplitId: string; outlaySplitId: string; amountCents: number }[] | undefined;
}

export type OutlaySettlementState = 'open' | 'partial' | 'settled';

/**
 * Settlement state of one outlay, derived from the replayed statement (no logic of its own):
 * paid and remaining cents plus the repayments (not gifts) allocated to it, oldest first.
 */
export function outlaySettlement(statement: SettlementStatementLike, outlaySplitId: string) {
  const outlay = statement.outlays.find((o) => o.splitId === outlaySplitId);
  if (!outlay) return null;
  const { giftReceiptIds } = giftInfo(statement);
  const total = -(
    statement.movements.find((m) => m.splitId === outlaySplitId)?.amountCents ?? outlay.amountCents
  );
  const paidCents = total - outlay.remainingCents;
  const state: OutlaySettlementState =
    outlay.remainingCents === 0 ? 'settled' : paidCents > 0 ? 'partial' : 'open';
  const payers = statement.receipts
    .filter((r) => !giftReceiptIds.has(r.receiptSplitId))
    .flatMap((r) => {
      const amountCents = r.allocations
        .filter((a) => a.outlaySplitId === outlaySplitId)
        .reduce((sum, a) => sum + a.amountCents, 0);
      const movement = statement.movements.find((m) => m.splitId === r.receiptSplitId);
      return amountCents > 0 && movement
        ? [{ splitId: movement.splitId, date: movement.date, amountCents }]
        : [];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
  return { state, totalCents: total, paidCents, remainingCents: outlay.remainingCents, payers };
}

/**
 * The ±0 booking of `chooseContactCredit` with a category is one earmark: a debit half that uses
 * a credit lot and a credit half bound to the category. It is shown as one row (the credit half);
 * the debit half is collapsed. A source lot that was an earmark itself makes it a re-purposing.
 */
export function earmarkPairs(movements: readonly ContactMovement[]) {
  const collapsedDebitIds = new Set<string>();
  const labels = new Map<string, { label: string; debitSplitId: string }>();
  for (const credit of movements) {
    if (!credit.creditOnly || !credit.creditCategoryId || credit.bookingAmountCents !== 0) continue;
    const debit = movements.find(
      (m) => m.bookingId === credit.bookingId && m.creditSourceSplitId && m.amountCents < 0,
    );
    if (!debit) continue;
    const source = movements.find((m) => m.splitId === debit.creditSourceSplitId);
    const name = (credit.categoryName ?? '').replace(/^Vorgemerkt:\s*/, '').trim();
    const repurposed = !!source?.creditOnly && !!source.creditCategoryId;
    collapsedDebitIds.add(debit.splitId);
    labels.set(credit.splitId, {
      label: `${repurposed ? 'umgewidmet für' : 'Guthaben vorgemerkt für'} ${name || 'Kategorie'}`,
      debitSplitId: debit.splitId,
    });
  }
  return { collapsedDebitIds, labels };
}

/**
 * Settled rows hidden by default: outlays with nothing remaining, repayments whose allocations
 * only touch such outlays and that keep no credit, and earmark bookings whose credit is used up.
 * Display only: totals and balances are always computed over the full statement.
 */
export function settledSplitIds(statement: SettlementStatementLike): Set<string> {
  const hidden = new Set<string>();
  const lotOpen = (receiptSplitId: string) =>
    statement.credits
      ? statement.credits.some((c) => c.receiptSplitId === receiptSplitId && c.remainingCents > 0)
      : (statement.receipts.find((r) => r.receiptSplitId === receiptSplitId)?.creditCents ?? 0) > 0;
  const paired = new Set<string>();
  for (const credit of statement.movements) {
    if (!credit.creditOnly || credit.bookingAmountCents !== 0) continue;
    const debit = statement.movements.find(
      (m) => m.bookingId === credit.bookingId && m.creditSourceSplitId && m.amountCents < 0,
    );
    if (!debit) continue;
    paired.add(credit.splitId).add(debit.splitId);
    if (!lotOpen(credit.splitId)) hidden.add(credit.splitId).add(debit.splitId);
  }
  for (const o of statement.outlays)
    if (o.remainingCents === 0 && !paired.has(o.splitId)) hidden.add(o.splitId);
  for (const r of statement.receipts) {
    if (paired.has(r.receiptSplitId) || lotOpen(r.receiptSplitId)) continue;
    const targets = [
      ...r.allocations.map((a) => a.outlaySplitId),
      ...(statement.creditUses ?? [])
        .filter((u) => u.receiptSplitId === r.receiptSplitId)
        .map((u) => u.outlaySplitId),
    ];
    if (targets.length > 0 && targets.every((id) => hidden.has(id))) hidden.add(r.receiptSplitId);
  }
  return hidden;
}

/** Short chip text for why an outlay was proposed for a repayment. */
export function allocationReasonText(reason: AllocationReason): string {
  switch (reason.kind) {
    case 'amount':
      return 'gleicher Betrag';
    case 'keyword':
      return `Stichwort ${reason.keyword.charAt(0).toUpperCase()}${reason.keyword.slice(1)}`;
    case 'date':
      return 'nächstes Datum';
    default:
      return 'ältester offener Posten';
  }
}
