interface Movement {
  id: string;
  accountId: string | null;
  date: string;
  amountCents: number;
  currency: string;
}
interface ScheduledMovement extends Movement {
  paymentId: string;
  bookingId: string | null;
  status: string;
}

interface RegisterRow {
  id: string;
  date: string;
  amountCents: number;
}

/**
 * Order of the upcoming rows: an overdue row counts today; inside a day debits come before
 * credits, so the running balance shows the worst case, then the larger amount, then the id.
 */
export const registerOrder =
  (today: string) =>
  (a: RegisterRow, b: RegisterRow): number => {
    const day = (row: RegisterRow) => (row.date < today ? today : row.date);
    return (
      day(a).localeCompare(day(b)) ||
      Number(a.amountCents > 0) - Number(b.amountCents > 0) ||
      Math.abs(b.amountCents) - Math.abs(a.amountCents) ||
      a.id.localeCompare(b.id)
    );
  };

/**
 * Native account projections; an unconvertible schedule makes subsequent balances unknown. Every
 * open occurrence counts, also one that is due today or overdue (the caller decides which are open).
 */
export function projectUpcomingRegister(
  bookings: readonly Movement[],
  schedules: readonly ScheduledMovement[],
  accounts: readonly { id: string; balanceCents: number; currency: string }[],
  today: string,
): { id: string; kind: 'booking' | 'schedule'; date: string; balanceAfterCents: number | null }[] {
  const rows = [
    ...bookings.filter((b) => b.date > today).map((b) => ({ ...b, kind: 'booking' as const })),
    ...schedules
      .filter((s) => s.status === 'expected' && !s.bookingId && s.accountId)
      .map((s) => ({ ...s, kind: 'schedule' as const })),
  ].sort(registerOrder(today));
  const balances = new Map(accounts.map((a) => [a.id, a.balanceCents as number | null]));
  const currencies = new Map(accounts.map((a) => [a.id, a.currency]));
  return rows.map((r) => {
    if (!Number.isSafeInteger(r.amountCents)) throw new RangeError('Amounts must be integer cents');
    const before = r.accountId ? balances.get(r.accountId) : null;
    const balanceAfterCents =
      before == null || currencies.get(r.accountId!) !== r.currency ? null : before + r.amountCents;
    if (r.accountId) balances.set(r.accountId, balanceAfterCents);
    return { id: r.id, kind: r.kind, date: r.date, balanceAfterCents };
  });
}
