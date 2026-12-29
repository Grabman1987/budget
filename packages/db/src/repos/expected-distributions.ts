import { and, eq, gte, inArray, isNull } from 'drizzle-orm';
import { addDays, expectedDistribution, type DistributionMonths } from '@budget/domain';
import { account, booking, bookingSplit, INCOME_TYPES, security, trade } from '../schema';
import { accountUnitsAsOf } from './portfolio';
import type { Executor } from './types';

/** A distribution that should have arrived: computed on every read, never stored or booked. */
export interface DistributionProposal {
  type: 'distribution';
  id: string;
  kind: 'revision';
  urgent: false;
  securityId: string;
  securityName: string;
  accountId: string;
  accountName: string;
  /** The expected day. */
  date: string;
  lastDate: string;
  months: DistributionMonths;
}

/** Longest look back for income near an expected day: 45 days shown plus 20 days tolerance. */
const INCOME_WINDOW_DAYS = 65;

/**
 * Expected distributions (F26) from the recorded ones. Three reads for all depots together; units
 * are summed only for a depot with a due candidate.
 */
export function distributionProposals(db: Executor, today: string): DistributionProposal[] {
  const dividends = db
    .select({
      accountId: trade.accountId,
      accountName: account.name,
      referenceAccountId: account.referenceAccountId,
      closed: account.closedAt,
      accountDeleted: account.deletedAt,
      securityId: trade.securityId,
      securityName: security.name,
      securityKind: security.kind,
      date: trade.date,
    })
    .from(trade)
    .innerJoin(account, eq(account.id, trade.accountId))
    .innerJoin(security, eq(security.id, trade.securityId))
    .where(and(eq(trade.kind, 'dividend'), isNull(trade.deletedAt), isNull(security.deletedAt)))
    .orderBy(trade.date, trade.id)
    .all();
  if (dividends.length === 0) return [];
  const arrived = new Map<string, string[]>();
  const positions = new Map<string, { row: (typeof dividends)[number]; days: string[] }>();
  for (const row of dividends) {
    arrived.set(row.securityId, [...(arrived.get(row.securityId) ?? []), row.date]);
    if (row.closed || row.accountDeleted) continue;
    const key = JSON.stringify([row.accountId, row.securityId]);
    const position = positions.get(key) ?? { row, days: [] };
    position.days.push(row.date);
    positions.set(key, position);
  }
  const cashAccounts = [
    ...new Set(
      [...positions.values()].flatMap(({ row }) =>
        row.referenceAccountId ? [row.accountId, row.referenceAccountId] : [row.accountId],
      ),
    ),
  ];
  // The money of a recorded trade belongs to that trade's own security, so it proves nothing here.
  const income = db
    .select({ accountId: booking.accountId, date: booking.date })
    .from(booking)
    .innerJoin(bookingSplit, eq(bookingSplit.bookingId, booking.id))
    .leftJoin(trade, and(eq(trade.bookingId, booking.id), isNull(trade.deletedAt)))
    .where(
      and(
        inArray(booking.accountId, cashAccounts),
        gte(booking.date, addDays(today, -INCOME_WINDOW_DAYS)),
        gte(booking.amountCents, 1),
        isNull(booking.deletedAt),
        eq(bookingSplit.incomeTypeId, INCOME_TYPES.capital.id),
        isNull(trade.id),
      ),
    )
    .all();
  const units = new Map<string, Map<string, number>>();
  const unitsOf = (accountId: string, securityId: string) => {
    let held = units.get(accountId);
    if (!held) units.set(accountId, (held = accountUnitsAsOf(db, accountId, today)));
    return held.get(securityId) ?? 0;
  };
  return [...positions.values()].flatMap(({ row, days }): DistributionProposal[] => {
    const expected = expectedDistribution(
      {
        securityKind: row.securityKind,
        unitsE8: () => unitsOf(row.accountId, row.securityId),
        dividendDays: days,
        arrivedDays: arrived.get(row.securityId)!,
        incomeDays: income
          .filter((b) => b.accountId === row.accountId || b.accountId === row.referenceAccountId)
          .map((b) => b.date),
      },
      today,
    );
    return expected
      ? [
          {
            type: 'distribution',
            id: `distribution:${row.accountId}:${row.securityId}:${expected.expectedDay}`,
            kind: 'revision',
            urgent: false,
            securityId: row.securityId,
            securityName: row.securityName,
            accountId: row.accountId,
            accountName: row.accountName,
            date: expected.expectedDay,
            lastDate: expected.lastDay,
            months: expected.months,
          },
        ]
      : [];
  });
}
