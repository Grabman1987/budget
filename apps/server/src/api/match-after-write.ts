import { matchOccurrences, sqliteOf, type Db } from '@budget/db';
import type { MiddlewareHandler } from 'hono';

// The account before the change counts too: a moved booking no longer pays there.
const TOUCHED = `WITH changed AS (
   SELECT entity_type, entity_id, before_json, group_id FROM audit_log
   WHERE rowid > ? AND entity_type IN ('booking', 'booking_split', 'statement_settlement')
 )
 SELECT b.id AS booking, b.account_id AS account, c.group_id AS grouped
   FROM changed c JOIN booking b ON b.id = c.entity_id WHERE c.entity_type = 'booking'
 UNION
 SELECT b.id, b.account_id, c.group_id FROM changed c JOIN booking_split s ON s.id = c.entity_id
   JOIN booking b ON b.id = s.booking_id WHERE c.entity_type = 'booking_split'
 UNION
 SELECT NULL, t.card_account_id, NULL FROM changed c
   JOIN statement_settlement t ON t.id = c.entity_id WHERE c.entity_type = 'statement_settlement'
 UNION
 SELECT NULL, json_extract(before_json, '$.account_id'), NULL FROM changed
   WHERE entity_type = 'booking' AND before_json IS NOT NULL`;

/**
 * Runs the payment matcher right after a write that touched bookings (#1499): only for the
 * accounts of those bookings, before the answer goes out, so the refetch of the page already sees
 * the link. Undo is a write as well: a removed booking gives its planned date free again. The
 * six-hourly run (`expected-match-timer.ts`) stays as the safety net and closes overdue dates.
 */
export function matchAfterWrite(db: Db, today: () => string): MiddlewareHandler {
  const sqlite = sqliteOf(db);
  return async (c, next) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD') return next();
    const before = sqlite
      .prepare('SELECT COALESCE(MAX(rowid), 0) FROM audit_log')
      .pluck()
      .get() as number;
    await next();
    if (c.res.status < 200 || c.res.status > 299) return;
    const touched = sqlite.prepare(TOUCHED).all(before) as {
      booking: string | null;
      account: string | null;
      grouped: string | null;
    }[];
    const accountIds = [...new Set(touched.flatMap((row) => row.account ?? []))];
    if (accountIds.length === 0) return;
    // Undoing the booking takes its automatic link along.
    const groupOfBooking = new Map(
      touched.flatMap((row) =>
        row.booking && row.grouped ? [[row.booking, row.grouped] as const] : [],
      ),
    );
    try {
      matchOccurrences(db, today(), undefined, { accountIds, groupOfBooking });
    } catch (error) {
      // The booking is stored; the timer tries again.
      console.error(
        `Matching planned payments after a write failed: ${error instanceof Error ? error.name : 'error'}`,
      );
    }
  };
}
