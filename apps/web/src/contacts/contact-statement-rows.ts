import type { AllocationReason, ContactMovement } from '@budget/domain';
import { monthName } from '../ledger/format';
import { receivableDelta } from './contact-balance';

/** Memo of the booking that `waiveContactOutlay` creates; it is the only marker of a gift. */
export const GIFT_MEMO = 'Geschenk an Kontakt';
/** Memo of the booking `chooseContactCredit` creates when the owner keeps a contact's surplus. */
export const GIFT_RECEIVED_MEMO = 'Geschenk erhalten';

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

export interface StatementRow {
  splitId: string;
  /** What the contact owes more because of this row (Ausgelegt). */
  ausgelegtCents: number;
  /** What the contact owes less because of this row (Zurück). */
  zurueckCents: number;
  /** Gift amount carried by this row; never part of the balance. */
  geschenkCents: number;
  /** `given`: owner took an outlay over as a gift; `received`: owner kept the contact's surplus. */
  geschenkKind: 'given' | 'received' | null;
  /** Receivable balance after this row, derived from the columns only (positive = contact owes). */
  balanceCents: number;
  /** Not a row of its own: gift counter-receipt (merged into its outlay) or earmark debit half. */
  merged: boolean;
}

/**
 * Row model of the statement table. Every movement becomes one row with Ausgelegt / Zurück /
 * Geschenk columns and a running balance that is the plain sum of those columns, so visible rows
 * always add up: opening + Σ Ausgelegt − Σ Zurück = Stand.
 *
 * - An outlay taken over as a gift shows once: the gifted part moves to Geschenk, the owed rest
 *   stays in Ausgelegt; its counter-receipt ("Geschenk an Kontakt") is merged away.
 * - A kept surplus ("Geschenk erhalten") shows once in Geschenk; the repayment that created the
 *   surplus shows only the part that was not kept (Zurück).
 * - An earmark pair is one row without money columns (it moves nothing).
 * The gift effect sits on the row of the outlay/repayment, i.e. from the day of that row, even if
 * the owner decided the gift later; the domain balance differs only in that in-between period.
 */
export function statementRows(statement: StatementLike) {
  const movements = statement.movements;
  const { giftReceiptIds, giftedByOutlay } = giftInfo(statement);
  const { collapsedDebitIds, labels } = earmarkPairs(movements);
  const keptBySource = new Map<string, number>();
  const receivedIds = new Set<string>();
  const byId = new Map(movements.map((m) => [m.splitId, m]));
  /**
   * Credit kept out of an earmark comes from the repayment behind that earmark (#1477): the
   * earmark row has no money columns, so the kept part must leave the Zurück of that repayment.
   */
  const repaymentBehind = (splitId: string) => {
    for (let hops = 0; hops < movements.length; hops++) {
      const pair = labels.get(splitId);
      const source = pair && byId.get(pair.debitSplitId)?.creditSourceSplitId;
      if (!source) break;
      splitId = source;
    }
    return splitId;
  };
  for (const m of movements)
    if (m.amountCents < 0 && m.creditSourceSplitId && m.memo?.trim() === GIFT_RECEIVED_MEMO) {
      receivedIds.add(m.splitId);
      const source = repaymentBehind(m.creditSourceSplitId);
      keptBySource.set(source, (keptBySource.get(source) ?? 0) - m.amountCents);
    }
  const rows: StatementRow[] = [];
  const bySplit = new Map<string, StatementRow>();
  const monthEnd = new Map<string, number>();
  let balance = 0;
  for (const m of movements) {
    let ausgelegt = m.amountCents < 0 ? -m.amountCents : 0;
    let zurueck = m.amountCents > 0 ? m.amountCents : 0;
    let geschenk = 0;
    let geschenkKind: StatementRow['geschenkKind'] = null;
    const merged = giftReceiptIds.has(m.splitId) || collapsedDebitIds.has(m.splitId);
    if (giftReceiptIds.has(m.splitId)) zurueck = 0;
    else if (collapsedDebitIds.has(m.splitId)) ausgelegt = 0;
    else if (labels.has(m.splitId))
      zurueck = 0; // earmark: moves no money
    else if (receivedIds.has(m.splitId)) {
      geschenk = ausgelegt;
      ausgelegt = 0;
      geschenkKind = 'received';
    } else {
      if (ausgelegt > 0 && (giftedByOutlay.get(m.splitId) ?? 0) > 0) {
        geschenk = Math.min(ausgelegt, giftedByOutlay.get(m.splitId)!);
        ausgelegt -= geschenk;
        geschenkKind = 'given';
      }
      if (zurueck > 0) zurueck = Math.max(0, zurueck - (keptBySource.get(m.splitId) ?? 0));
    }
    balance += ausgelegt - zurueck;
    const row = {
      splitId: m.splitId,
      ausgelegtCents: ausgelegt,
      zurueckCents: zurueck,
      geschenkCents: geschenk,
      geschenkKind,
      balanceCents: balance,
      merged,
    };
    rows.push(row);
    bySplit.set(m.splitId, row);
    monthEnd.set(monthKey(m.date), balance);
  }
  /** Balance before the given month starts (0 before the first movement). */
  const balanceBeforeMonth = (key: string) => {
    let before = 0;
    movements.forEach((m, i) => {
      if (monthKey(m.date) < key) before = rows[i]!.balanceCents;
    });
    return before;
  };
  return { rows, bySplit, monthEnd, balanceBeforeMonth };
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
 * Settled rows hidden by default, as a closed set (greatest fixpoint) so that the hidden rows net
 * to exactly zero in the row model:
 * - an outlay with nothing remaining is hidden only if every repayment, credit use or gift that
 *   settled it is hidden too (credit from an earmark counts as its source repayment);
 * - a repayment is hidden only if it keeps no credit and all its cents went to hidden outlays
 *   (never into an earmark, which has no money columns of its own);
 * - an earmark pair whose credit is used up is hidden (it carries no amounts).
 * Display only: totals and balances are always computed over the full statement.
 */
export function settledSplitIds(statement: SettlementStatementLike): Set<string> {
  const lotOpen = (receiptSplitId: string) =>
    statement.credits
      ? statement.credits.some((c) => c.receiptSplitId === receiptSplitId && c.remainingCents > 0)
      : (statement.receipts.find((r) => r.receiptSplitId === receiptSplitId)?.creditCents ?? 0) > 0;
  const paired = new Set<string>();
  const pairedDebits = new Set<string>();
  const earmarkSource = new Map<string, string>();
  const hidden = new Set<string>();
  for (const credit of statement.movements) {
    if (!credit.creditOnly || credit.bookingAmountCents !== 0) continue;
    const debit = statement.movements.find(
      (m) => m.bookingId === credit.bookingId && m.creditSourceSplitId && m.amountCents < 0,
    );
    if (!debit) continue;
    paired.add(credit.splitId).add(debit.splitId);
    pairedDebits.add(debit.splitId);
    earmarkSource.set(credit.splitId, debit.creditSourceSplitId!);
    if (!lotOpen(credit.splitId)) hidden.add(credit.splitId).add(debit.splitId);
  }
  const origin = (id: string) => {
    let current = id;
    for (let i = 0; i < 20 && earmarkSource.has(current); i += 1)
      current = earmarkSource.get(current)!;
    return current;
  };
  // settlers: outlay -> repayments that paid it; targets: repayment -> outlays it paid.
  const settlers = new Map<string, Set<string>>();
  const targets = new Map<string, Set<string>>();
  const link = (receiptId: string, outlayId: string) => {
    const receipt = origin(receiptId);
    (settlers.get(outlayId) ?? settlers.set(outlayId, new Set()).get(outlayId)!).add(receipt);
    (targets.get(receipt) ?? targets.set(receipt, new Set()).get(receipt)!).add(outlayId);
  };
  for (const r of statement.receipts)
    for (const a of r.allocations) if (a.amountCents > 0) link(r.receiptSplitId, a.outlaySplitId);
  for (const u of statement.creditUses ?? [])
    if (u.amountCents > 0) link(u.receiptSplitId, u.outlaySplitId);
  const candidates = new Set<string>();
  for (const o of statement.outlays)
    if (o.remainingCents === 0 && !paired.has(o.splitId)) candidates.add(o.splitId);
  for (const r of statement.receipts) {
    const reach = targets.get(r.receiptSplitId);
    if (paired.has(r.receiptSplitId) || lotOpen(r.receiptSplitId) || !reach?.size) continue;
    if ([...reach].some((id) => pairedDebits.has(id))) continue;
    candidates.add(r.receiptSplitId);
  }
  for (const id of candidates) hidden.add(id);
  for (let changed = true; changed;) {
    changed = false;
    for (const id of candidates) {
      if (!hidden.has(id)) continue;
      const others = settlers.get(id) ?? targets.get(id) ?? new Set<string>();
      if ([...others].some((other) => !hidden.has(other))) {
        hidden.delete(id);
        changed = true;
      }
    }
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
