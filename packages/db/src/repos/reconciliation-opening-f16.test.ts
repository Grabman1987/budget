import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestDatabase, type OpenedDatabase } from '../client';
import { undo } from './audit';
import { createBooking, updateBooking } from './bookings';
import { accounts } from './entities';
import { readInbox, reconciliationWarning } from './inbox';
import { reconcileAccount, reconciliationChangesSince } from './reconciliation';

const TODAY = '2026-10-19';
let opened: OpenedDatabase;
let checkId: string;
const ctx = (groupId?: string) => ({ actor: 'synthetic-f16', ...(groupId ? { groupId } : {}) });
const pause = () => new Promise((r) => setTimeout(r, 15));
const book = (date: string, amountCents: number, accountId = 'a') =>
  createBooking(
    opened.db,
    {
      accountId,
      date,
      status: 'confirmed',
      amountCents,
      splits: [{ amountCents, categoryId: null }],
    },
    ctx(),
  );
const patch = (values: Record<string, unknown>, groupId?: string) =>
  accounts.update(opened.db, 'a', values, ctx(groupId));
const changes = () => reconciliationChangesSince(opened.db, checkId)!;
const warning = (id = 'a') => reconciliationWarning(opened.db, id, TODAY);
const day = () =>
  new Date().toLocaleDateString('de-AT', {
    timeZone: 'Europe/Vienna',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
/** Plain spaces instead of the no-break space of the money format. */
const plain = (text: string | null) => text?.replace(/\u00a0/g, ' ') ?? null;

beforeEach(async () => {
  opened = createTestDatabase();
  for (const id of ['a', 'b'])
    accounts.create(
      opened.db,
      {
        id,
        name: `Synthetisches Konto ${id}`,
        type: 'checking',
        onBudget: true,
        openingDate: '2026-01-01',
        openingBalanceCents: 10000,
        role: 'budget',
      },
      ctx(),
    );
  book('2026-02-10', -500);
  book('2026-08-20', -100);
  checkId = reconcileAccount(
    opened.db,
    { accountId: 'a', date: '2026-09-01', statementBalanceCents: 9400, today: TODAY },
    ctx(),
  ).reconciliationId;
  await pause();
});
afterEach(() => opened.close());

it('says nothing while the balance agrees', () => {
  book('2026-09-15', -999); // after the checked day
  patch({ name: 'Umbenannt' });
  expect(warning()).toBeNull();
  expect(changes()).toMatchObject({ openingChanges: [], unexplainedCents: 0 });
  // Two changes that cancel each other out leave no difference and so no warning.
  patch({ openingBalanceCents: 10300 });
  book('2026-08-01', -300);
  expect(warning()).toBeNull();
});

it('names a changed opening balance with amount and date, and undo removes the warning', () => {
  patch({ openingBalanceCents: 15000 }, 'opening');
  expect(changes()).toMatchObject({
    explainedCents: 5000,
    unexplainedCents: 0,
    changes: [],
    openingChanges: [{ field: 'balance', before: 10000, after: 15000, effectCents: 5000 }],
  });
  expect(plain(warning())).toBe(
    `Abgleich vom 01.09.2026: bestätigt 94,00 €, jetzt gebucht 144,00 € (Differenz −50,00 €). ` +
      `Ursache: Startsaldo am ${day()} von 100,00 € auf 150,00 € geändert.`,
  );
  const inbox = readInbox(opened.db, TODAY).entries.find(
    (e) => e.type === 'stored' && e.refType === 'account-reconciliation',
  );
  expect(inbox).toMatchObject({ refId: 'a', detail: warning() });
  expect(warning('b')).toBeNull();
  undo(opened.db, { groupId: 'opening' }, ctx());
  expect(warning()).toBeNull();
  expect(changes().explainedCents).toBe(0);
});

it('measures a changed opening date by the bookings it takes out', () => {
  patch({ openingDate: '2026-03-01' });
  expect(changes()).toMatchObject({
    currentBalanceCents: 9900,
    unexplainedCents: 0,
    openingChanges: [
      { field: 'date', before: '2026-01-01', after: '2026-03-01', effectCents: 500 },
    ],
  });
  expect(plain(warning())).toContain(
    `Ursache: Stichtag des Startsaldos am ${day()} von 01.01.2026 auf 01.03.2026 geändert.`,
  );
});

it('counts nothing once the opening date lies after the checked day', () => {
  patch({ openingDate: '2026-09-10', openingBalanceCents: 20000 });
  expect(changes()).toMatchObject({
    currentBalanceCents: 0,
    explainedCents: -9400,
    unexplainedCents: 0,
  });
});

it('adds balance, date and booking changes up to the cent, whatever their order', () => {
  const early = book('2026-02-20', -40); // counts now, taken out by the date change below
  patch({ openingBalanceCents: 10700, openingDate: '2026-03-01' });
  updateBooking(
    opened.db,
    early,
    { amountCents: -90, splits: [{ amountCents: -90, categoryId: null }] },
    ctx(),
  ); // no longer counts, so it has no effect
  book('2026-08-25', -250);
  patch({ openingBalanceCents: 10600 });
  patch({ openingDate: '2026-02-15' }); // brings the changed booking back
  const result = changes();
  expect(result.currentBalanceCents).toBe(10600 - 90 - 100 - 250);
  expect(result.openingChanges.map((c) => [c.field, c.effectCents])).toEqual([
    ['balance', 700],
    ['date', 540],
    ['balance', -100],
    ['date', -90],
  ]);
  expect(result.changes.map((c) => c.effectCents)).toEqual([-40, 0, -250]);
  expect(result.explainedCents).toBe(result.currentBalanceCents - 9400);
  expect(result.unexplainedCents).toBe(0);
  expect(plain(warning())).toMatch(
    /Ursache: Startsaldo .* von 100,00 € auf 106,00 € geändert \(\+6,00 €\); Stichtag .* \(\+4,50 €\); Buchungen im geprüften Zeitraum geändert \(−2,90 €\)\.$/,
  );
});

it('shows a change without a log entry as such, next to what is logged', () => {
  opened.sqlite.exec("UPDATE account SET opening_balance_cents = 10123 WHERE id = 'a'");
  expect(changes()).toMatchObject({ explainedCents: 0, unexplainedCents: 123 });
  expect(plain(warning())).toMatch(/Ursache: nicht protokollierte Änderung\.$/);
  book('2026-08-25', -250);
  expect(changes()).toMatchObject({ explainedCents: -250, unexplainedCents: 123 });
  expect(plain(warning())).toMatch(
    /Ursache: Buchungen im geprüften Zeitraum geändert \(−2,50 €\); nicht protokollierte Änderung \(\+1,23 €\)\.$/,
  );
});

it('looks at the latest check only and leaves checks by quantity alone', async () => {
  patch({ openingBalanceCents: 15000 });
  reconcileAccount(
    opened.db,
    { accountId: 'a', date: '2026-09-02', statementBalanceCents: 14400, today: TODAY },
    ctx(),
  );
  expect(warning()).toBeNull();
  opened.sqlite.exec("UPDATE account_reconciliation SET kind = 'units'");
  await pause();
  patch({ openingBalanceCents: 16000 });
  expect(warning()).toBeNull();
  expect(changes()).toBeNull();
});
