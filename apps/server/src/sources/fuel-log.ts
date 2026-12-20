import { createHash, randomUUID } from 'node:crypto';
import { and, desc, eq, isNull, like, or } from 'drizzle-orm';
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
        payeeId: booking.payeeId,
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
    const live = bookings.filter((b) => !b.deletedAt);
    const latest = live[0];
    const splits = latest
      ? tx
          .select({ categoryId: bookingSplit.categoryId })
          .from(bookingSplit)
          .where(eq(bookingSplit.bookingId, latest.id))
          .all()
      : [];
    const template = {
      payeeId: latest?.payeeId ?? null,
      categoryId: splits.length === 1 ? splits[0]!.categoryId : null,
    };
    const keyed = new Map(bookings.filter((b) => b.importKey).map((b) => [b.importKey, b]));
    const facts = live.map(({ id, date, amountCents }) => ({ id, date, amountCents }));
    const keys = refuels.map((r) => prefix + hash(r));
    const rows: FuelPreview['rows'] = matchFuelLog(refuels, facts).map((row, i) => {
      const previous = keyed.get(keys[i]!);
      // An owner edit can move the original outside the matching window.
      if (previous && !previous.deletedAt && !row.matches.some((b) => b.id === previous.id)) {
        const { id, date, amountCents } = previous;
        row.matches.push({ id, date, amountCents });
        row.verdict = row.matches.length > 1 ? 'ambiguous' : 'booked';
      }
      return { ...row, removed: Boolean(previous?.deletedAt) };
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
