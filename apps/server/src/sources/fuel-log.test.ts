import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  createTestDatabase,
  createBooking,
  createTransfer,
  getBooking,
  deleteBooking,
  updateBooking,
  schema,
  undo,
  type OpenedDatabase,
} from '@budget/db';
import { seedBasics } from '../../../../packages/db/src/repos/test-helpers';
import { spritmonitorRoutes } from '../api/spritmonitor';
import { reviewFuelLog } from './fuel-log';

const csv = `Datum;Kilometerstand;Liter;Gesamtpreis;Währung;Sorte;Bemerkung
01.03.2025;100;40,25;70,00;EUR;Diesel;Probe
04.03.2025;500;30;60,00;EUR;Diesel;
07.03.2025;800;20,5;40,00;EUR;Diesel;
11.03.2025;950;10;20,00;EUR;Diesel;`;
let opened: OpenedDatabase;
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
});
afterEach(() => opened.close());
const ctx = { actor: 'owner' };
function expense(date: string, amountCents: number, accountId = 'giro', categoryId = 'essen') {
  return createBooking(
    opened.db,
    { date, accountId, amountCents, payeeId: 'p1', splits: [{ categoryId, amountCents }] },
    ctx,
  );
}
const review = (token?: string) => reviewFuelLog(opened.db, 'giro', csv, token);
const live = () =>
  opened.db
    .select()
    .from(schema.booking)
    .all()
    .filter((b) => !b.deletedAt);
const audit = () => opened.db.select().from(schema.auditLog).all();
it('previews live account candidates and imports only missing expenses in one undoable group', () => {
  expense('2025-02-28', -6790);
  expense('2025-03-03', -6000);
  expense('2025-03-05', -5999, 'giro', 'reise');
  expense('2025-03-07', -4000, 'spar');
  deleteBooking(opened.db, expense('2025-03-11', -2000), ctx);
  const before = audit();
  const preview = review();
  expect(preview.rows.map((r) => r.verdict)).toEqual(['booked', 'ambiguous', 'new', 'new']);
  expect(audit()).toEqual(before);
  const { groupId } = review(preview.token);
  expect(groupId).toBeTruthy();
  const imported = live().filter((b) => b.importKey);
  expect(imported).toMatchObject([
    {
      accountId: 'giro',
      date: '2025-03-07',
      amountCents: -4000,
      payeeId: 'p1',
      source: 'manual',
      status: 'pending',
      memo: '20,5l',
    },
    {
      accountId: 'giro',
      date: '2025-03-11',
      amountCents: -2000,
      payeeId: 'p1',
      source: 'manual',
      status: 'pending',
      memo: '10l',
    },
  ]);
  expect(
    opened.db
      .select()
      .from(schema.bookingSplit)
      .all()
      .filter((s) => imported.some((b) => b.id === s.bookingId)),
  ).toMatchObject([
    { categoryId: 'reise', amountCents: -4000 },
    { categoryId: 'reise', amountCents: -2000 },
  ]);
  const after = audit();
  expect(review(review().token).groupId).toBeNull();
  expect(audit()).toEqual(after);
  undo(opened.db, { groupId: groupId! }, ctx);
  expect(live()).toHaveLength(4);
  expect(review().rows.map((r) => r.removed)).toEqual([false, false, true, true]);
  expect(review(review().token).groupId).toBeNull();
  expect(live()).toHaveLength(4);
});
it('refuses a stale confirmation and invalid destinations without a partial import', () => {
  const preview = review();
  expense('2025-03-01', -7000);
  expect(() => review(preview.token)).toThrow(/Vorschau/);
  expect(() => reviewFuelLog(opened.db, 'usd', csv)).toThrow(/Eurokonto/);
  expect(live()).toHaveLength(1);
});

it('guards confirmation and keeps the row key when an owner edits the imported booking', async () => {
  let allowed = false;
  const app = spritmonitorRoutes(opened.db, async (c, next) =>
    allowed ? next() : c.body(null, 403),
  );
  const post = (route: string, token?: string) =>
    app.request('/csv/' + route, {
      method: 'POST',
      body: JSON.stringify({ csv, accountId: 'giro', token }),
    });
  const { token } = (await (await post('preview')).json()) as { token: string };
  expect((await post('confirm', token)).status).toBe(403);
  expect(live()).toHaveLength(0);
  allowed = true;
  expect((await post('confirm', token)).status).toBe(200);
  expect(live()).toHaveLength(4);
  const original = live().find((b) => b.date === '2025-03-01')!;
  updateBooking(opened.db, original.id, { date: '2025-02-01' }, ctx);
  expect(review().rows[0]?.matches).toEqual([
    { id: original.id, date: '2025-02-01', amountCents: -7000 },
  ]);
  expect(review(review().token).groupId).toBeNull();
  expect(live()).toHaveLength(4);
});

it('skips credits, transfers and split expenses and prefers a previous fuel import', () => {
  expense('2025-02-01', -1000, 'giro', 'reise');
  createBooking(
    opened.db,
    {
      accountId: 'giro',
      date: '2025-02-02',
      amountCents: -200,
      splits: [
        { categoryId: 'essen', amountCents: -100 },
        { categoryId: 'miete', amountCents: -100 },
      ],
    },
    ctx,
  );
  createTransfer(
    opened.db,
    { fromAccountId: 'giro', toAccountId: 'spar', date: '2025-02-03', amountCents: 300 },
    ctx,
  );
  expense('2025-02-04', 500);
  review(review().token);
  expense('2025-03-15', -1000);
  const next = csv.replace('01.03.2025', '20.03.2025');
  reviewFuelLog(opened.db, 'giro', next, reviewFuelLog(opened.db, 'giro', next).token);
  const imports = live().filter((b) => b.importKey);
  expect(imports).toHaveLength(5);
  for (const b of imports)
    expect(getBooking(opened.db, b.id)).toMatchObject({
      payeeId: 'p1',
      splits: [{ categoryId: 'reise' }],
    });
});

it('keeps distinct same-day occurrences across corrected exports and booking edits', () => {
  const line = '01.03.2025;100;40,25;70,00;EUR;Diesel;Probe';
  const twice = csv.split('\n')[0] + '\n' + line + '\n' + line;
  const run = (data: string, token?: string) => reviewFuelLog(opened.db, 'giro', data, token);
  run(twice, run(twice).token);
  expect(live()).toHaveLength(2);
  updateBooking(opened.db, live()[0]!.id, { date: '2025-02-01' }, ctx);
  const corrected = twice.replaceAll('100;40,25', '110;41');
  const preview = run(corrected);
  expect(preview.rows.map((r) => r.verdict)).toEqual(['booked', 'booked']);
  expect(new Set(preview.rows.flatMap((r) => r.matches.map((b) => b.id))).size).toBe(2);
  expect(run(corrected, preview.token).groupId).toBeNull();
});
