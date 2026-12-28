import { sql } from 'drizzle-orm';
import { runInTransaction, type Executor } from './repos/types';

/**
 * Balance guard: a change that must not move money is compared before its commit. Used for schema
 * migrations (`migrateDatabase`) and operator commands; docs/ops.md §11.
 */

/** Per account its own facts, then per month `all|cleared` sums of the bookings that count. */
export type BalanceFingerprint = ReadonlyMap<string, ReadonlyMap<string, string>>;

/** Comment line in a migration's SQL file that declares: this migration changes balances on purpose. */
export const BALANCE_CHANGE_MARKER = '-- balance-guard: changes balances';

/** The deploy workflow looks for this message in the machine log (scripts/ci/deploy-return.mjs). */
export class BalanceGuardError extends Error {
  override name = 'BalanceGuardError';
  constructor(accountIds: readonly string[], deviations: number) {
    // Ids and a number only: logs may be read elsewhere, so no amounts and no names.
    super(
      `BALANCE_GUARD: ${deviations} deviation(s), everything rolled back; accounts: ${accountIds.join(', ')}`,
    );
  }
}

const NEEDED = {
  account: ['id', 'opening_balance_cents', 'opening_date', 'deleted_at'],
  booking: ['account_id', 'date', 'amount_cents', 'status', 'deleted_at'],
};

/** `null` for a fresh database or one older than the needed columns. */
export function balanceFingerprint(db: Executor): BalanceFingerprint | null {
  for (const [table, columns] of Object.entries(NEEDED)) {
    const found = new Set(
      db
        .all<{ name: string }>(sql`SELECT name FROM pragma_table_info(${table})`)
        .map((column) => column.name),
    );
    if (!columns.every((column) => found.has(column))) return null;
  }
  const result = new Map<string, Map<string, string>>();
  for (const row of db.all<{ id: string; cents: number; date: string; deleted: number }>(
    sql`SELECT id, opening_balance_cents AS cents, opening_date AS date, deleted_at IS NOT NULL AS deleted FROM account`,
  ))
    result.set(
      row.id,
      new Map([
        ['opening balance', String(row.cents)],
        ['opening date', row.date],
        ['deleted', String(row.deleted)],
      ]),
    );
  for (const row of db.all<{ id: string; month: string; total: number; cleared: number }>(
    sql`SELECT a.id AS id, substr(b.date, 1, 7) AS month, SUM(b.amount_cents) AS total,
          SUM(CASE WHEN b.status IN ('confirmed', 'reconciled') THEN b.amount_cents ELSE 0 END) AS cleared
        FROM account a JOIN booking b ON b.account_id = a.id
        WHERE b.deleted_at IS NULL AND b.date >= a.opening_date
        GROUP BY a.id, month HAVING total <> 0 OR cleared <> 0`,
  ))
    result.get(row.id)!.set(row.month, `${row.total}|${row.cleared}`);
  return result;
}

/** Throws `BalanceGuardError` on any deviation; a new account without any money is none. */
export function assertSameBalances(
  before: BalanceFingerprint | null,
  after: BalanceFingerprint | null,
): void {
  if (!before) return;
  const accounts = new Set<string>();
  let deviations = 0;
  for (const id of new Set([...before.keys(), ...(after?.keys() ?? [])])) {
    const [was, is] = [before.get(id), after?.get(id)];
    if (!was && is!.size === 3 && is!.get('opening balance') === '0') continue;
    const differing =
      was && is
        ? [...new Set([...was.keys(), ...is.keys()])].filter((k) => was.get(k) !== is.get(k))
        : [id];
    if (differing.length === 0) continue;
    accounts.add(id);
    deviations += differing.length;
  }
  if (deviations > 0) throw new BalanceGuardError([...accounts], deviations);
}

/** Run a change that must not move a balance: on a deviation all of it is rolled back. */
export function withUnchangedBalances<T>(db: Executor, change: (tx: Executor) => T): T {
  return runInTransaction(db, (tx) => {
    const before = balanceFingerprint(tx);
    const result = change(tx);
    assertSameBalances(before, balanceFingerprint(tx));
    return result;
  });
}
