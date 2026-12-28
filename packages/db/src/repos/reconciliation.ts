import {
  formatScaled,
  isLargeDifference,
  isSettledDepot,
  todayInVienna,
  UNITS_REASON_LABEL,
  unitsReasonsFor,
  type UnitsReason,
} from '@budget/domain';
import {
  and,
  asc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
  type AnyColumn,
} from 'drizzle-orm';
import {
  account,
  accountReconciliation,
  accountReconciliationUnit,
  auditLog,
  booking,
  bookingSplit,
  payee,
  security,
  SYSTEM_PAYEE_IDS,
} from '../schema';
import {
  insertManyTracked,
  insertTracked,
  updateTracked,
  withGroup,
  type AuditContext,
  type GroupedContext,
} from './audit';
import { bookingReviewedOn } from './booking-review';
import { createBooking, deleteBooking, updateBooking } from './bookings';
import {
  BookingInvariantError,
  ConflictError,
  EntityNotFoundError,
  ReconciledLockedError,
} from './errors';
import { accountUnitsAsOf } from './portfolio';
import { createTrade } from './trades';
import { runInTransaction, type Executor } from './types';

/**
 * Kontostand prüfen (Kontoprüfung): the owner enters the bank balance of a day, the app compares it
 * with its own booked balance (`confirmed` and `reconciled` bookings up to that day, pending ones do
 * not count), explains a difference ("doppelt": the same booking twice; "fehlt": a booking is
 * missing or a pending one is already booked at the bank) and on confirmation stamps the bookings
 * `reconciled`, stores a snapshot and optionally books the Ausgleich.
 */

export interface DuplicateCandidate {
  /** The booking to remove and the one that stays. */
  removeId: string;
  keepId: string;
  date: string;
  payeeName: string | null;
  amountCents: number;
  /** Removing it makes the balances agree. */
  explainsDifference: boolean;
}

export interface PendingMatch {
  bookingIds: string[];
  sumCents: number;
}

/** A booking of the checked period, with what the dialog needs to name it. */
export interface ReconcileRow {
  id: string;
  date: string;
  payeeName: string | null;
  /** Set for a transfer (whole booking or part): the account on the other side. */
  transferId: string | null;
  transferAccountName: string | null;
  memo: string | null;
  amountCents: number;
}

/** Newest confirmed rows sent along for the explanation of a difference; keeps the answer small. */
const CONFIRMED_ROWS = 300;

export interface ReconciliationPreview {
  accountId: string;
  date: string;
  statementBalanceCents: number;
  /** Opening balance plus `confirmed` and `reconciled` bookings up to `date`. */
  bookedBalanceCents: number;
  /** Pending bookings up to `date` (not part of the check). */
  pendingCents: number;
  /** `statement − booked`. Negative: the app is too high. */
  differenceCents: number;
  /** Confirmed bookings that a successful check will stamp as `reconciled`. */
  toReconcileCount: number;
  duplicates: DuplicateCandidate[];
  /**
   * Every pending booking up to `date`. `blocked`: the single status change refuses it (already
   * accepted in Prüfen), so it is shown but cannot be selected.
   */
  pendingBookings: (ReconcileRow & { blocked: 'reviewed' | null })[];
  /** Confirmed bookings not checked yet (the newest ones); they only explain a difference. */
  confirmedBookings: ReconcileRow[];
  /** Sets of pending bookings whose sum is the difference: the bank has booked them already. */
  pendingMatches: PendingMatch[];
  /** Neither a duplicate nor a pending set explains it: a booking is missing. */
  missing: { kind: 'expense' | 'income'; amountCents: number } | null;
}

function liveAccount(db: Executor, accountId: string) {
  const row = db
    .select()
    .from(account)
    .where(and(eq(account.id, accountId), isNull(account.deletedAt)))
    .get();
  if (!row) throw new EntityNotFoundError('account', accountId);
  return row;
}

const isDay = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

/**
 * A check is about a bank balance that exists: its day is today (Europe/Vienna) at the latest, so
 * a booking dated in the future is never stamped `reconciled`.
 */
function assertNotFuture(date: string, today: string): void {
  if (date > today)
    throw new BookingInvariantError(
      `Date "${date}" is in the future; check up to today (${today})`,
    );
}

/** Booked (cleared) balance of `accountId` on `date`, by the one opening-date rule. */
export function bookedBalance(db: Executor, accountId: string, date: string): number {
  const acct = liveAccount(db, accountId);
  if (date < acct.openingDate) return 0;
  const row = db
    .select({ total: sql<number>`COALESCE(SUM(${booking.amountCents}), 0)`.mapWith(Number) })
    .from(booking)
    .where(
      and(
        eq(booking.accountId, accountId),
        isNull(booking.deletedAt),
        inArray(booking.status, ['confirmed', 'reconciled']),
        gte(booking.date, acct.openingDate),
        lte(booking.date, date),
      ),
    )
    .get();
  return acct.openingBalanceCents + (row?.total ?? 0);
}

export interface ReconciliationChange {
  bookingId: string;
  /** Audit timestamp of the change. */
  at: string;
  change: 'created' | 'changed' | 'deleted' | 'restored';
  date: string;
  payeeName: string | null;
  amountBeforeCents: number | null;
  amountAfterCents: number | null;
  /** Effect of this single change on the booked balance of the checked day. */
  effectCents: number;
}
/** A logged change of the opening balance or opening date after the check. */
export type OpeningChange = {
  /** Audit timestamp of the change. */
  at: string;
  /** Effect of this single change on the booked balance of the checked day. */
  effectCents: number;
} & (
  | { field: 'balance'; before: number; after: number }
  | { field: 'date'; before: string; after: string }
);
export interface ReconciliationChanges {
  checkId: string;
  accountId: string;
  date: string;
  statementBalanceCents: number;
  currentBalanceCents: number;
  /** Sum of the listed effects; equals the difference when nothing else changed the balance. */
  explainedCents: number;
  /** `current - statement - explained`: a change that nobody logged (e.g. direct SQL). */
  unexplainedCents: number;
  openingChanges: OpeningChange[];
  changes: ReconciliationChange[];
}
type AccountSnapshot = { opening_balance_cents?: number; opening_date?: string };
type BookingSnapshot = {
  account_id?: string;
  date?: string;
  amount_cents?: number;
  status?: string;
  deleted_at?: string | null;
  payee_id?: string | null;
};
const parseSnapshot = <T = BookingSnapshot>(json: string | null): T | null => {
  if (!json) return null;
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
};
/**
 * What changed the balance of the checked day after a Kontoprüfung: bookings created, changed or
 * deleted inside its period (same account, date up to the checked day), and the account's opening
 * balance and opening date. Derived from the audit log, so it explains the difference to the cent
 * without storing anything. Read-only; nothing is booked or adjusted.
 *
 * The log is walked backwards from the current state, because the opening date decides which
 * bookings count: every effect is measured with the opening date and bookings of its own moment,
 * so the effects add up exactly.
 */
export function reconciliationChangesSince(
  db: Executor,
  checkId: string,
): ReconciliationChanges | null {
  const check = db
    .select()
    .from(accountReconciliation)
    .where(and(eq(accountReconciliation.id, checkId), isNull(accountReconciliation.deletedAt)))
    .get();
  // A check by quantity has no statement balance to explain.
  if (!check || check.kind === 'units') return null;
  const acct = liveAccount(db, check.accountId);
  const opening = { cents: acct.openingBalanceCents, date: acct.openingDate };
  const amountOf = (b: BookingSnapshot | null) =>
    b &&
    b.account_id === check.accountId &&
    !b.deleted_at &&
    (b.status === 'confirmed' || b.status === 'reconciled') &&
    (b.date ?? '') >= opening.date &&
    (b.date ?? '') <= check.date
      ? (b.amount_cents ?? 0)
      : 0;
  const inPeriod = (b: BookingSnapshot | null) =>
    Boolean(b && b.account_id === check.accountId && (b.date ?? '') <= check.date);
  const ofAccount = (json: AnyColumn) =>
    sql`json_extract(${json}, '$.account_id') = ${check.accountId}`;
  const rows = db
    .select()
    .from(auditLog)
    .where(
      and(
        gt(auditLog.ts, check.createdAt),
        or(
          and(eq(auditLog.entityType, 'account'), eq(auditLog.entityId, check.accountId)),
          and(
            eq(auditLog.entityType, 'booking'),
            or(ofAccount(auditLog.beforeJson), ofAccount(auditLog.afterJson)),
          ),
        ),
      ),
    )
    .orderBy(asc(auditLog.ts), sql`${auditLog}.rowid`)
    .all();
  // The account's bookings at the moment the walk has reached; only an opening-date change reads it.
  const bookings = new Map<string, BookingSnapshot>(
    db
      .select({
        id: booking.id,
        account_id: booking.accountId,
        date: booking.date,
        amount_cents: booking.amountCents,
        status: booking.status,
        deleted_at: booking.deletedAt,
      })
      .from(booking)
      .where(eq(booking.accountId, check.accountId))
      .all()
      .map((row) => [row.id, row]),
  );
  const balance = () =>
    check.date < opening.date
      ? 0
      : [...bookings.values()].reduce((sum, b) => sum + amountOf(b), opening.cents);
  const changes: ReconciliationChange[] = [];
  const openingChanges: OpeningChange[] = [];
  for (const row of rows.reverse()) {
    if (row.entityType === 'account') {
      const before = parseSnapshot<AccountSnapshot>(row.beforeJson),
        after = parseSnapshot<AccountSnapshot>(row.afterJson);
      if (!before || !after) continue;
      // One entry can change both; the date is taken back first, then the balance.
      if (before.opening_date && after.opening_date && before.opening_date !== after.opening_date) {
        opening.cents = after.opening_balance_cents ?? opening.cents;
        opening.date = after.opening_date;
        const later = balance();
        opening.date = before.opening_date;
        openingChanges.push({
          at: row.ts,
          field: 'date',
          before: before.opening_date,
          after: after.opening_date,
          effectCents: later - balance(),
        });
      }
      const [from, to] = [before.opening_balance_cents, after.opening_balance_cents];
      if (from !== undefined && to !== undefined && from !== to) {
        opening.cents = from;
        openingChanges.push({
          at: row.ts,
          field: 'balance',
          before: from,
          after: to,
          effectCents: check.date < opening.date ? 0 : to - from,
        });
      }
      continue;
    }
    const before = parseSnapshot(row.beforeJson),
      after = parseSnapshot(row.afterJson);
    if (before) bookings.set(row.entityId, before);
    else bookings.delete(row.entityId);
    if (!inPeriod(before) && !inPeriod(after)) continue;
    const effectCents = amountOf(after) - amountOf(before);
    const amountMoved = before?.amount_cents !== after?.amount_cents;
    const dateMoved = before?.date !== after?.date;
    if (effectCents === 0 && !amountMoved && !dateMoved && before && after) continue;
    const shown = inPeriod(after) ? after : before;
    const payeeId = shown?.payee_id ?? null;
    const payeeName = payeeId
      ? (db.select({ name: payee.name }).from(payee).where(eq(payee.id, payeeId)).get()?.name ??
        null)
      : null;
    changes.push({
      bookingId: row.entityId,
      at: row.ts,
      change:
        !before || (before.deleted_at && !after?.deleted_at)
          ? before
            ? 'restored'
            : 'created'
          : !after || after.deleted_at
            ? 'deleted'
            : 'changed',
      date: shown?.date ?? check.date,
      payeeName,
      amountBeforeCents: before?.amount_cents ?? null,
      amountAfterCents: after?.amount_cents ?? null,
      effectCents,
    });
  }
  changes.reverse();
  openingChanges.reverse();
  const currentBalanceCents = bookedBalance(db, check.accountId, check.date);
  const explainedCents = [...changes, ...openingChanges].reduce((sum, c) => sum + c.effectCents, 0);
  return {
    checkId: check.id,
    accountId: check.accountId,
    date: check.date,
    statementBalanceCents: check.statementBalanceCents,
    currentBalanceCents,
    explainedCents,
    unexplainedCents: currentBalanceCents - check.statementBalanceCents - explainedCents,
    openingChanges,
    changes,
  };
}

const deDay = (day: string) => day.split('-').reverse().join('.');

/**
 * Why the balance of the checked day differs, as one German sentence. `amount` formats cents in
 * the account currency. Each cause carries its own effect as soon as there is more than one.
 */
export function reconciliationCause(
  result: ReconciliationChanges,
  amount: (cents: number) => string,
): string {
  const causes: { text: string; cents: number }[] = [];
  const add = (text: string, cents: number) => {
    if (cents !== 0) causes.push({ text, cents });
  };
  const sum = (list: readonly { effectCents: number }[]) =>
    list.reduce((total, c) => total + c.effectCents, 0);
  for (const field of ['balance', 'date'] as const) {
    const list = result.openingChanges.filter((c) => c.field === field);
    const [first, last] = [list[0], list.at(-1)];
    if (!first || !last) continue;
    const text = (value: number | string) =>
      typeof value === 'number' ? amount(value) : deDay(value);
    add(
      `${field === 'balance' ? 'Startsaldo' : 'Stichtag des Startsaldos'} am ${deDay(todayInVienna(new Date(last.at)))} von ${text(first.before)} auf ${text(last.after)} geändert`,
      sum(list),
    );
  }
  add('Buchungen im geprüften Zeitraum geändert', sum(result.changes));
  add('nicht protokollierte Änderung', result.unexplainedCents);
  return `Ursache: ${causes
    .map((c) =>
      causes.length > 1 ? `${c.text} (${c.cents > 0 ? '+' : ''}${amount(c.cents)})` : c.text,
    )
    .join('; ')}.`;
}

/** Up to `max` subsets (smallest first) of `items` whose amounts add up to `target`. */
function subsetsSumming(
  items: readonly { id: string; cents: number }[],
  target: number,
  max = 3,
): string[][] {
  const found: string[][] = [];
  const pool = items.slice(0, 18); // exhaustive search stays cheap
  const walk = (start: number, chosen: string[], sum: number, size: number): void => {
    if (chosen.length === size) {
      if (sum === target) found.push([...chosen]);
      return;
    }
    for (let i = start; i < pool.length && found.length < 50; i++) {
      const item = pool[i] as { id: string; cents: number };
      chosen.push(item.id);
      walk(i + 1, chosen, sum + item.cents, size);
      chosen.pop();
    }
  };
  for (let size = 1; size <= Math.min(4, pool.length) && found.length < max; size++) {
    walk(0, [], 0, size);
  }
  return found.slice(0, max);
}

/** The other account of every transfer among `rows`, whole bookings and transfer parts alike. */
function transferSides(
  db: Executor,
  accountId: string,
  rows: readonly { id: string; transferId: string | null }[],
): Map<string, { transferId: string; accountName: string }> {
  const ids = rows.map((r) => r.id);
  const own = new Map<string, string>();
  if (ids.length > 0)
    for (const part of db
      .select({ bookingId: bookingSplit.bookingId, transferId: bookingSplit.transferId })
      .from(bookingSplit)
      .where(and(inArray(bookingSplit.bookingId, ids), isNotNull(bookingSplit.transferId)))
      .all())
      own.set(part.bookingId, part.transferId!);
  for (const row of rows) if (row.transferId) own.set(row.id, row.transferId);
  const transferIds = [...new Set(own.values())];
  if (transferIds.length === 0) return new Map();
  const side = { accountId: booking.accountId, accountName: account.name };
  const sides = [
    ...db
      .select({ transferId: booking.transferId, ...side })
      .from(booking)
      .innerJoin(account, eq(account.id, booking.accountId))
      .where(and(isNull(booking.deletedAt), inArray(booking.transferId, transferIds)))
      .all(),
    ...db
      .select({ transferId: bookingSplit.transferId, ...side })
      .from(bookingSplit)
      .innerJoin(booking, eq(booking.id, bookingSplit.bookingId))
      .innerJoin(account, eq(account.id, booking.accountId))
      .where(and(isNull(booking.deletedAt), inArray(bookingSplit.transferId, transferIds)))
      .all(),
  ];
  return new Map(
    [...own].flatMap(([id, transferId]) => {
      const other = sides.find((s) => s.transferId === transferId && s.accountId !== accountId);
      return other ? [[id, { transferId, accountName: other.accountName }] as const] : [];
    }),
  );
}

export function previewReconciliation(
  db: Executor,
  input: {
    accountId: string;
    date: string;
    /** Omitted while the owner has not entered one: the booked balance, so no difference. */
    statementBalanceCents?: number | undefined;
    /** `YYYY-MM-DD`, Europe/Vienna by default; the check day must not be later. */
    today?: string;
  },
): ReconciliationPreview {
  if (!isDay(input.date)) throw new BookingInvariantError(`Date "${input.date}" is not valid`);
  assertNotFuture(input.date, input.today ?? todayInVienna());
  if (
    input.statementBalanceCents !== undefined &&
    !Number.isSafeInteger(input.statementBalanceCents)
  )
    throw new BookingInvariantError('The bank balance is an integer number of cents');
  const acct = liveAccount(db, input.accountId);
  const booked = bookedBalance(db, acct.id, input.date);
  const statement = input.statementBalanceCents ?? booked;
  const rows = db
    .select({ booking, payeeName: payee.name })
    .from(booking)
    .leftJoin(payee, eq(payee.id, booking.payeeId))
    .where(
      and(
        eq(booking.accountId, acct.id),
        isNull(booking.deletedAt),
        gte(booking.date, acct.openingDate),
        lte(booking.date, input.date),
      ),
    )
    .orderBy(asc(booking.date), asc(booking.createdAt), asc(booking.id))
    .all();
  const pending = rows.filter((r) => r.booking.status === 'pending');
  const pendingCents = pending.reduce((a, r) => a + r.booking.amountCents, 0);
  const difference = statement - booked;

  // "doppelt": same day, payee and amount twice among the booked bookings (plain, no transfer).
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    if (r.booking.status === 'pending' || r.booking.transferId) continue;
    const key = `${r.booking.date}|${r.booking.payeeId ?? ''}|${r.booking.amountCents}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const duplicates: DuplicateCandidate[] = [];
  for (const list of groups.values()) {
    const [keep, ...extra] = list;
    if (!keep) continue;
    for (const r of extra) {
      if (r.booking.status === 'reconciled') continue; // a locked booking is not proposed for removal
      duplicates.push({
        removeId: r.booking.id,
        keepId: keep.booking.id,
        date: r.booking.date,
        payeeName: r.payeeName,
        amountCents: r.booking.amountCents,
        explainsDifference: r.booking.amountCents === -difference,
      });
    }
  }
  duplicates.sort((a, b) => Number(b.explainsDifference) - Number(a.explainsDifference));

  const pendingMatches =
    difference === 0
      ? []
      : subsetsSumming(
          pending.map((r) => ({ id: r.booking.id, cents: r.booking.amountCents })),
          difference,
        ).map((ids) => ({
          bookingIds: ids,
          sumCents: ids.reduce(
            (a, id) => a + (pending.find((r) => r.booking.id === id)?.booking.amountCents ?? 0),
            0,
          ),
        }));

  const confirmed = rows.filter((r) => r.booking.status === 'confirmed').slice(-CONFIRMED_ROWS);
  const transfers = transferSides(
    db,
    acct.id,
    [...pending, ...confirmed].map((r) => r.booking),
  );
  const named = (r: (typeof rows)[number]): ReconcileRow => ({
    id: r.booking.id,
    date: r.booking.date,
    payeeName: r.payeeName,
    transferId: transfers.get(r.booking.id)?.transferId ?? r.booking.transferId,
    transferAccountName: transfers.get(r.booking.id)?.accountName ?? null,
    memo: r.booking.memo,
    amountCents: r.booking.amountCents,
  });

  const explained = duplicates.some((d) => d.explainsDifference) || pendingMatches.length > 0;
  return {
    accountId: acct.id,
    date: input.date,
    statementBalanceCents: statement,
    bookedBalanceCents: booked,
    pendingCents,
    differenceCents: difference,
    toReconcileCount: rows.filter((r) => r.booking.status === 'confirmed').length,
    duplicates,
    pendingBookings: pending.map((r) => ({
      ...named(r),
      blocked: bookingReviewedOn(db, r.booking.id) ? ('reviewed' as const) : null,
    })),
    confirmedBookings: confirmed.map(named),
    pendingMatches,
    missing:
      difference === 0 || explained
        ? null
        : { kind: difference < 0 ? 'expense' : 'income', amountCents: Math.abs(difference) },
  };
}

export interface ReconcileInput {
  accountId: string;
  date: string;
  statementBalanceCents: number;
  /** Duplicates to remove first (plain bookings, not reconciled). */
  removeBookingIds?: string[];
  /** Pending bookings the bank has booked: they become `confirmed` first. */
  confirmBookingIds?: string[];
  /** Book the remaining difference as Ausgleich (payee "Korrektur Kontoprüfung"). */
  adjust?: boolean;
  /** The Ausgleich the owner was shown (bank − app); another amount now is a `ConflictError`. */
  expectedAdjustmentCents?: number;
  /** The owner confirmed separately that a large difference (`isLargeDifference`) is booked off. */
  confirmLargeDifference?: boolean;
  /** Day of the Ausgleich (account opening to check day); defaults to the check day. */
  adjustDate?: string;
  categoryId?: string;
  /**
   * Allow `adjustDate` on or before the newest stored check of the account. Without it that is
   * `ReconciledLockedError`, because the Ausgleich would change a period the bank already confirmed.
   */
  unlockReconciled?: boolean;
  /** Stored with the check; also the memo of the Ausgleich. */
  note?: string | null;
  /** `YYYY-MM-DD`, Europe/Vienna by default; the check day must not be later. */
  today?: string;
}

export interface ReconcileResult {
  reconciliationId: string;
  groupId: string;
  /** Difference before the Ausgleich (after removals and confirmations). */
  differenceCents: number;
  adjustmentBookingId: string | null;
  reconciledCount: number;
}

/** Every confirmed booking of the account up to the day becomes `reconciled`; returns the count. */
function stampConfirmed(
  tx: Executor,
  acct: typeof account.$inferSelect,
  date: string,
  ctx: GroupedContext,
): number {
  const toStamp = tx
    .select({ id: booking.id })
    .from(booking)
    .where(
      and(
        eq(booking.accountId, acct.id),
        isNull(booking.deletedAt),
        eq(booking.status, 'confirmed'),
        gte(booking.date, acct.openingDate),
        lte(booking.date, date),
      ),
    )
    .all();
  for (const { id } of toStamp) updateTracked(tx, booking, [id], { status: 'reconciled' }, ctx);
  return toStamp.length;
}

/** Why a depot with a settlement account takes no cash check. */
export const UNITS_CHECK_ONLY =
  'Dieses Depot hat ein Verrechnungskonto und wird nach Stückzahlen geprüft.';

/**
 * Confirm a Kontostand prüfen in one transaction and one audit group (one undo): remove the
 * chosen duplicates, confirm the chosen pending bookings, book the Ausgleich if asked, stamp every
 * confirmed booking up to the day `reconciled` and store the snapshot. Without `adjust`, a
 * remaining difference is an error and nothing is written.
 */
export function reconcileAccount(
  db: Executor,
  input: ReconcileInput,
  ctx: AuditContext,
): ReconcileResult {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    const acct = liveAccount(tx, input.accountId);
    if (isSettledDepot(acct)) throw new ConflictError(UNITS_CHECK_ONLY);
    if (!isDay(input.date) || input.date < acct.openingDate)
      throw new BookingInvariantError(`Date "${input.date}" is not valid for this account`);
    assertNotFuture(input.date, input.today ?? todayInVienna());
    const adjustDate = input.adjustDate ?? input.date;
    if (!isDay(adjustDate) || adjustDate < acct.openingDate || adjustDate > input.date)
      throw new BookingInvariantError(
        'Adjustment date must be between account opening and statement date',
      );
    if (input.adjustDate !== undefined && input.unlockReconciled !== true) {
      const newest = listReconciliations(tx, acct.id)[0]?.date;
      if (newest !== undefined && adjustDate <= newest)
        throw new ReconciledLockedError(
          [],
          `Der Ausgleichstag liegt in einem bereits geprüften Zeitraum (bis ${newest}).`,
        );
    }
    const own = (id: string) => {
      const row = tx
        .select()
        .from(booking)
        .where(and(eq(booking.id, id), isNull(booking.deletedAt)))
        .get();
      if (!row || row.accountId !== acct.id || row.date > input.date)
        throw new BookingInvariantError(`Booking ${id} is not on this account up to the day`);
      return row;
    };
    for (const id of input.removeBookingIds ?? []) {
      if (own(id).transferId)
        throw new BookingInvariantError('Only plain bookings are removed as duplicates');
      deleteBooking(tx, id, grouped);
    }
    for (const id of input.confirmBookingIds ?? []) {
      const row = tx
        .select()
        .from(booking)
        .where(and(eq(booking.id, id), isNull(booking.deletedAt)))
        .get();
      if (row?.accountId !== acct.id || row.date > input.date || row.status !== 'pending')
        throw new ConflictError(
          'Eine ausgewählte Buchung hat sich inzwischen geändert. Es wurde nichts gespeichert.',
        );
      // The register's single status change with all its guards, inside this one group.
      updateBooking(tx, id, { status: 'confirmed' }, grouped);
    }

    const cleared = bookedBalance(tx, acct.id, input.date);
    const difference = input.statementBalanceCents - cleared;
    let adjustmentBookingId: string | null = null;
    if (difference !== 0) {
      if (!input.adjust) {
        throw new ConflictError(
          `The bank balance differs from the app by ${difference} cents; remove duplicates, confirm bookings or book the Ausgleich`,
        );
      }
      if (
        input.expectedAdjustmentCents !== undefined &&
        input.expectedAdjustmentCents !== difference
      )
        throw new ConflictError(
          'Die Differenz hat sich inzwischen geändert. Es wurde nichts gespeichert.',
        );
      if (
        isLargeDifference(difference, input.statementBalanceCents) &&
        input.confirmLargeDifference !== true
      )
        throw new ConflictError(
          'Diese große Differenz muss gesondert bestätigt werden. Es wurde nichts gespeichert.',
        );
      adjustmentBookingId = createBooking(
        tx,
        {
          accountId: acct.id,
          date: adjustDate,
          amountCents: difference,
          payeeId: SYSTEM_PAYEE_IDS.reconciliation_adjustment.id,
          memo: input.note?.trim() || 'Differenz zum Bank-Saldo',
          status: 'confirmed',
          source: 'system',
          splits: [{ amountCents: difference, categoryId: input.categoryId ?? null }],
        },
        grouped,
      );
    }

    const reconciledCount = stampConfirmed(tx, acct, input.date, grouped);

    if (bookedBalance(tx, acct.id, input.date) !== input.statementBalanceCents)
      throw new BookingInvariantError('The reconciled balance does not match the bank balance');
    const row = insertTracked(
      tx,
      accountReconciliation,
      {
        id: crypto.randomUUID(),
        accountId: acct.id,
        date: input.date,
        statementBalanceCents: input.statementBalanceCents,
        clearedBalanceCents: cleared,
        adjustmentBookingId,
        note: input.note ?? null,
      },
      grouped,
    );
    return {
      reconciliationId: row.id,
      groupId: grouped.groupId,
      differenceCents: difference,
      adjustmentBookingId,
      reconciledCount,
    };
  });
}

/** Account types with a closing balance; the others are valued, not reconciled. */
const RECONCILABLE = new Set<string>([
  'checking',
  'cash',
  'savings',
  'credit_card',
  'loan',
  'other_liability',
  'brokerage',
  'crypto',
]);

/** One account of "Alle Konten abgleichen": what the app has up to the day. */
export interface ReconcileOverviewRow {
  accountId: string;
  bookedBalanceCents: number;
  /** Pending bookings up to the day that a check would confirm; blocked ones are left out. */
  pendingIds: string[];
  pendingCents: number;
  /** Bookings up to the day that no check has locked yet, `pendingIds` included. */
  openCount: number;
}

/** Every open account whose balance can be checked on `date`. Read-only. */
export function reconcileOverview(db: Executor, date: string): ReconcileOverviewRow[] {
  return db
    .select()
    .from(account)
    .where(and(isNull(account.deletedAt), isNull(account.closedAt), lte(account.openingDate, date)))
    .all()
    .filter((row) => RECONCILABLE.has(row.type) && !isSettledDepot(row))
    .map((row) => {
      const open = db
        .select({ id: booking.id, status: booking.status, amountCents: booking.amountCents })
        .from(booking)
        .where(
          and(
            eq(booking.accountId, row.id),
            isNull(booking.deletedAt),
            lte(booking.date, date),
            ne(booking.status, 'reconciled'),
          ),
        )
        .all();
      const pending = open.filter((b) => b.status === 'pending' && !bookingReviewedOn(db, b.id));
      return {
        accountId: row.id,
        bookedBalanceCents: bookedBalance(db, row.id, date),
        pendingIds: pending.map((b) => b.id),
        pendingCents: pending.reduce((sum, b) => sum + b.amountCents, 0),
        openCount: open.filter((b) => b.status === 'confirmed').length + pending.length,
      };
    });
}

/**
 * Check several accounts without a difference in one transaction and one audit group (one undo).
 * Any refusal (a difference, a changed booking) rolls every account back; nothing is booked off.
 */
export function reconcileAccounts(
  db: Executor,
  date: string,
  items: readonly Pick<
    ReconcileInput,
    'accountId' | 'statementBalanceCents' | 'confirmBookingIds'
  >[],
  today: string,
  ctx: AuditContext,
): { groupId: string; accountCount: number; reconciledCount: number } {
  if (date !== today)
    throw new ConflictError('Der Tag hat gewechselt. Es wurde nichts gespeichert.');
  if (new Set(items.map((item) => item.accountId)).size !== items.length)
    throw new BookingInvariantError('An account is listed twice');
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    let reconciledCount = 0;
    for (const item of items)
      reconciledCount += reconcileAccount(tx, { ...item, date, today }, grouped).reconciledCount;
    return { groupId: grouped.groupId, accountCount: items.length, reconciledCount };
  });
}

export interface UnitsCheckInput {
  accountId: string;
  /** Today (Europe/Vienna); anything else means the quantities on screen are outdated. */
  date: string;
  today?: string;
  /** Units at the provider, one line per security. */
  units: readonly UnitsCheckLine[];
}

export interface UnitsCheckLine {
  securityId: string;
  unitsE8: number;
  /** Book the difference first, for this reason. `appUnitsE8`: the app quantity the owner saw. */
  adjust?: { reason: UnitsReason; appUnitsE8: number } | undefined;
}

export interface UnitsDifference {
  name: string;
  /** Checked at the provider; `null` when the provider list has no such line. */
  unitsE8: number | null;
  /** In the app; `null` when the app holds nothing. */
  appUnitsE8: number | null;
}

/** Every security whose quantity differs or that only one side has, by name. */
function unitsDifferences(
  db: Executor,
  checked: ReadonlyMap<string, number>,
  app: ReadonlyMap<string, number>,
): UnitsDifference[] {
  return [...new Set([...checked.keys(), ...app.keys()])]
    .filter((id) => checked.get(id) !== app.get(id))
    .map((id) => ({
      name:
        db.select({ name: security.name }).from(security).where(eq(security.id, id)).get()?.name ??
        'Unbekannter Wert',
      unitsE8: checked.get(id) ?? null,
      appUnitsE8: app.get(id) ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const unitsText = (value: number | null) => formatScaled(value ?? 0, 8);

/** Quantities of a stored `units` check that the app no longer shows for the checked day. */
export function unitsCheckDifferences(
  db: Executor,
  check: { id: string; accountId: string; date: string },
): UnitsDifference[] {
  const stored = db
    .select()
    .from(accountReconciliationUnit)
    .where(eq(accountReconciliationUnit.reconciliationId, check.id))
    .all();
  return unitsDifferences(
    db,
    new Map(stored.map((line) => [line.securityId, line.unitsE8])),
    accountUnitsAsOf(db, check.accountId, check.date),
  );
}

/**
 * Check a depot with a settlement account by quantity: the app quantities of today are recomputed
 * here, and any difference (or a security only one side has) refuses the check with nothing
 * written. When all agree, the check with its lines is stored and the confirmed bookings up to the
 * day are stamped `reconciled`, in one audit group (one undo). Cash is never compared or balanced:
 * the stored balances are the booked cash of the depot.
 *
 * A line with `adjust` books its difference before the comparison (F24): one delivery in or out over
 * exactly the difference, amount 0, dated on the check day, with the reason as note. No money moves
 * and there is no external flow, so a fee in kind lowers the return and a reward raises it.
 */
export function reconcileUnits(
  db: Executor,
  input: UnitsCheckInput,
  ctx: AuditContext,
): ReconcileResult {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    const acct = liveAccount(tx, input.accountId);
    if (!isSettledDepot(acct) || acct.closedAt)
      throw new BookingInvariantError(
        'Nach Stückzahlen wird nur ein offenes Depot mit Verrechnungskonto geprüft.',
      );
    if (input.date !== (input.today ?? todayInVienna()))
      throw new ConflictError('Der Tag hat gewechselt. Bitte die Stückzahlen neu vergleichen.');
    if (input.date < acct.openingDate)
      throw new BookingInvariantError('Das Depot ist noch nicht eröffnet.');
    const checked = new Map(input.units.map((line) => [line.securityId, line.unitsE8]));
    if (checked.size !== input.units.length)
      throw new ConflictError('Ein Wert ist doppelt angegeben. Es wurde nichts gespeichert.');
    const before = accountUnitsAsOf(tx, acct.id, input.date);
    for (const line of input.units) {
      if (!line.adjust) continue;
      const { reason, appUnitsE8 } = line.adjust;
      const held = before.get(line.securityId);
      if (held === undefined || held !== appUnitsE8 || held === line.unitsE8)
        throw new ConflictError(
          'Die Bestände der App haben sich inzwischen geändert. Es wurde nichts gespeichert.',
        );
      const unitsE8 = line.unitsE8 - held;
      if (line.unitsE8 < 0 || !unitsReasonsFor(unitsE8).includes(reason))
        throw new BookingInvariantError('Der Grund passt nicht zur Differenz.');
      createTrade(
        tx,
        {
          securityId: line.securityId,
          accountId: acct.id,
          date: input.date,
          kind: unitsE8 < 0 ? 'delivery_out' : 'delivery_in',
          unitsE8,
          amountCents: 0,
          note: UNITS_REASON_LABEL[reason],
        },
        grouped,
      );
      // Nothing left at the provider: the app holds nothing either, like a sold security.
      if (line.unitsE8 === 0) checked.delete(line.securityId);
    }
    const app = accountUnitsAsOf(tx, acct.id, input.date);
    const differences = unitsDifferences(tx, checked, app);
    if (differences.length > 0)
      throw new ConflictError(
        `Die Stückzahlen stimmen nicht überein: ${differences
          .map(
            (d) => `${d.name} (App ${unitsText(d.appUnitsE8)}, Anbieter ${unitsText(d.unitsE8)})`,
          )
          .join('; ')}. Es wurde nichts gespeichert.`,
      );
    const cash = bookedBalance(tx, acct.id, input.date);
    const reconciledCount = stampConfirmed(tx, acct, input.date, grouped);
    const row = insertTracked(
      tx,
      accountReconciliation,
      {
        id: crypto.randomUUID(),
        accountId: acct.id,
        date: input.date,
        statementBalanceCents: cash,
        clearedBalanceCents: cash,
        kind: 'units',
      },
      grouped,
    );
    insertManyTracked(
      tx,
      accountReconciliationUnit,
      [...checked].map(([securityId, unitsE8]) => ({
        reconciliationId: row.id,
        securityId,
        unitsE8,
        appUnitsE8: app.get(securityId)!,
      })),
      grouped,
    );
    return {
      reconciliationId: row.id,
      groupId: grouped.groupId,
      differenceCents: 0,
      adjustmentBookingId: null,
      reconciledCount,
    };
  });
}

/** The stored checks of an account, newest first. */
export function listReconciliations(db: Executor, accountId: string) {
  return db
    .select()
    .from(accountReconciliation)
    .where(
      and(eq(accountReconciliation.accountId, accountId), isNull(accountReconciliation.deletedAt)),
    )
    .orderBy(sql`${accountReconciliation.date} DESC`, sql`${accountReconciliation.createdAt} DESC`)
    .all();
}
