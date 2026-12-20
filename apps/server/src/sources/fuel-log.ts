import { createHash, randomUUID } from 'node:crypto';
import { and, count, desc, eq, isNull, like, lt, or, sql } from 'drizzle-orm';
import { account, booking, bookingSplit, getEntity, importBooking, type Db } from '@budget/db';
import { matchFuelLog, parseFuelLog, type FuelPreview } from '@budget/domain/fuel-log';
import { ApiError, ACTOR } from '../api/http';

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const prefix = 'fuel-log:';

function readLog(csv: string) {
  try {
    return parseFuelLog(csv);
  } catch {
    throw new ApiError(
      422,
      'invalid_fuel_log',
      'Bitte prüfe die Spalten, das Datum, die Liter und die Gesamtkosten in Euro.',
    );
  }
}

export function reviewFuelLog(db: Db, accountId: string, csv: string, confirmation?: string) {
  const refuels = readLog(csv);
  return db.transaction((tx) => {
    const destination = getEntity(tx, account, accountId);
    if (!destination || destination.closedAt || destination.currency !== 'EUR')
      throw new ApiError(422, 'fuel_account', 'Bitte wähle ein offenes Eurokonto.');
    const bookings = tx
      .select({
        id: booking.id,
        date: booking.date,
        amountCents: booking.amountCents,
        importKey: booking.importKey,
        deletedAt: booking.deletedAt,
      })
      .from(booking)
      .where(
        and(
          eq(booking.accountId, accountId),
          or(isNull(booking.deletedAt), like(booking.importKey, prefix + '%')),
        ),
      )
      .orderBy(desc(booking.date), desc(booking.createdAt), desc(booking.id))
      .all();
    const latest = tx
      .select({ payeeId: booking.payeeId, categoryId: bookingSplit.categoryId })
      .from(booking)
      .innerJoin(bookingSplit, eq(bookingSplit.bookingId, booking.id))
      .where(
        and(
          eq(booking.accountId, accountId),
          isNull(booking.deletedAt),
          lt(booking.amountCents, 0),
          isNull(booking.transferId),
        ),
      )
      .groupBy(booking.id)
      .having(
        and(
          eq(count(), 1),
          eq(count(bookingSplit.categoryId), 1),
          eq(count(bookingSplit.transferId), 0),
        ),
      )
      .orderBy(
        desc(sql`case when ${like(booking.importKey, prefix + '%')} then 1 else 0 end`),
        desc(booking.date),
        desc(booking.createdAt),
        desc(booking.id),
      )
      .get();
    const template = latest ?? { payeeId: null, categoryId: null };
    const counts = new Map<string, number>();
    const keys = refuels.map(({ date, amountCents }) => {
      const pair = date + ':' + amountCents;
      const occurrence = (counts.get(pair) ?? 0) + 1;
      counts.set(pair, occurrence);
      return prefix + hash([date, amountCents, occurrence]);
    });
    // Reserve keyed bookings first, even if an owner moved one outside the date window.
    const requested = new Set(keys);
    const keyed = new Map<string, (typeof bookings)[number]>();
    const facts = [];
    for (const b of bookings) {
      if (b.importKey && requested.has(b.importKey)) keyed.set(b.importKey, b);
      else if (!b.deletedAt) facts.push({ id: b.id, date: b.date, amountCents: b.amountCents });
    }
    const unmatched = refuels.filter((_, i) => !keyed.has(keys[i]!));
    const reviews = matchFuelLog(unmatched, facts);
    let next = 0;
    const rows: FuelPreview['rows'] = refuels.map((row, i) => {
      const previous = keyed.get(keys[i]!);
      if (!previous) return { ...reviews[next++]!, removed: false };
      const { id, date, amountCents, deletedAt } = previous;
      return deletedAt
        ? { ...row, matches: [], verdict: 'new', removed: true }
        : { ...row, matches: [{ id, date, amountCents }], verdict: 'booked', removed: false };
    });
    const token = hash({ accountId, template, rows });
    if (confirmation === undefined) return { token, rows, groupId: null };
    if (token !== confirmation)
      throw new ApiError(
        409,
        'fuel_changed',
        'Die Buchungen haben sich geändert. Bitte prüfe die Vorschau erneut.',
      );
    const ctx = { actor: ACTOR, groupId: randomUUID() };
    let groupId: string | null = null;
    for (const [i, row] of rows.entries()) {
      if (row.verdict !== 'new' || row.removed) continue;
      const result = importBooking(
        tx,
        {
          accountId,
          date: row.date,
          amountCents: row.amountCents,
          payeeId: template.payeeId,
          status: 'pending',
          source: 'manual',
          importKey: keys[i]!,
          memo: row.litres + 'l',
          splits: [{ categoryId: template.categoryId, amountCents: row.amountCents }],
        },
        ctx,
      );
      if (result.created) groupId = ctx.groupId;
    }
    return { token, rows, groupId };
  });
}
