import type { ContactMovement, OpenContactOutlay } from '@budget/domain';

export interface SettleStatement {
  contact: { id: string; name: string };
  balanceCents: number;
  movements: ContactMovement[];
  outlays: OpenContactOutlay[];
  creditChoices?: { receiptSplitId: string; remainingCents: number; categoryId: string | null }[];
}

export interface SettleState {
  /** Open outlays, newest first: the order a payment settles them in. */
  open: OpenContactOutlay[];
  openCents: number;
  /** Free credit of the contact per receipt (not earmarked for a category). */
  credits: { receiptSplitId: string; remainingCents: number }[];
  creditCents: number;
  /** The last real payment of the contact, if any. */
  lastPayment: { date: string; amountCents: number } | null;
  /** The last payment came after an outlay that is still open: it did not cover everything. */
  short: boolean;
}

/** Read-only view of the statement for the settlement card; no allocation logic of its own. */
export function settleState(statement: Omit<SettleStatement, 'contact'>): SettleState {
  const open = statement.outlays
    .filter((o) => o.remainingCents > 0 && !o.creditSourceSplitId)
    .sort((a, b) => b.date.localeCompare(a.date));
  const credits = (statement.creditChoices ?? [])
    .filter((c) => c.remainingCents > 0 && !c.categoryId)
    .map(({ receiptSplitId, remainingCents }) => ({ receiptSplitId, remainingCents }));
  const payments = statement.movements.filter(
    (m) => m.amountCents > 0 && !m.creditOnly && (m.bookingAmountCents ?? m.amountCents) > 0,
  );
  const last = payments.reduce<ContactMovement | null>(
    (latest, m) => (latest === null || m.date >= latest.date ? m : latest),
    null,
  );
  return {
    open,
    openCents: open.reduce((sum, o) => sum + o.remainingCents, 0),
    credits,
    creditCents: credits.reduce((sum, c) => sum + c.remainingCents, 0),
    lastPayment: last ? { date: last.date, amountCents: last.amountCents } : null,
    short: last !== null && open.some((o) => o.date <= last.date),
  };
}
