import { randomUUID } from 'node:crypto';
import {
  bankMatches,
  canLinkTransfer,
  addDays,
  withinBankWindow,
  todayInVienna,
  type MatchBooking,
  isSettledDepot,
} from '@budget/domain';
import { and, desc, eq, gt, inArray, isNull, lte, gte, notLike, or, sql } from 'drizzle-orm';
import {
  account,
  auditLog,
  bankSyncAccount,
  bankSyncCandidate,
  booking,
  bookingReceipt,
  bookingSplit,
  inboxItem,
  payee,
  transfer,
  expectedOccurrence,
} from '../schema';
import { insertTracked, updateTracked, withGroup, type AuditContext } from './audit';
import {
  createBooking,
  deleteBooking,
  getBooking,
  updateBooking,
  restoreBooking,
} from './bookings';
import { assertContactBookingWrite } from './contact-invariants';
import { bookingReviewedOn } from './booking-review';
import {
  assertLedgerInvariants,
  assertTradeSettlementBookingWrite,
  relatedTransferBookings,
} from './invariants';
import { expectedLinkPatches } from './expected-links';
import { ConflictError, EntityNotFoundError, ReconciledLockedError } from './errors';
import {
  bookedBalance,
  listReconciliations,
  reconcileAccount,
  UNITS_CHECK_ONLY,
} from './reconciliation';
import { runInTransaction, type Executor } from './types';

function openAccount(db: Executor, id: string) {
  const row = db.select().from(account).where(eq(account.id, id)).get();
  if (!row || row.deletedAt || row.closedAt) throw new ConflictError('Konto nicht verfügbar.');
  return row;
}

function openCandidate(db: Executor, id: string) {
  const row = db.select().from(bankSyncCandidate).where(eq(bankSyncCandidate.id, id)).get();
  const item = db.select().from(inboxItem).where(eq(inboxItem.id, id)).get();
  if (!row || !item) throw new EntityNotFoundError('bank_sync_candidate', id);
  if (item.resolvedAt) throw new ConflictError('Dieser Bankumsatz wurde bereits bearbeitet.');
  if (openAccount(db, row.accountId).currency !== row.currency)
    throw new ConflictError('Währung stimmt nicht überein.');
  return row;
}

function mergeable(db: Executor, id: string) {
  const row = getBooking(db, id);
  if (!row) throw new EntityNotFoundError('booking', id);
  openAccount(db, row.accountId);
  if (row.status === 'reconciled' || bookingReviewedOn(db, id))
    throw new ReconciledLockedError([id]);
  if (
    row.source !== 'manual' ||
    (row.importKey && !row.importKey.startsWith('fuel-log:')) ||
    row.bankSourceId ||
    row.bankRawText !== null ||
    row.originalCurrency
  )
    throw new ConflictError('Diese Buchung ist bereits mit einer Quelle verbunden.');
  assertContactBookingWrite(db, id, 'update', ['date', 'source', 'importKey']);
  assertTradeSettlementBookingWrite(db, id, 'update', ['date', 'source', 'importKey']);
  return row;
}

/** Eligibility excludes protected financial relationships, even from the suggestion list. */
function linkable(db: Executor, id: string) {
  const row = getBooking(db, id);
  if (!row) throw new EntityNotFoundError('booking', id);
  openAccount(db, row.accountId);
  if (row.status === 'reconciled' || bookingReviewedOn(db, id))
    throw new ReconciledLockedError([id]);
  if (row.transferId || row.splits.some((s) => s.transferId || s.contactId) || row.originalCurrency)
    throw new ConflictError('Diese Buchung ist bereits verbunden oder enthält geschützte Anteile.');
  assertContactBookingWrite(db, id, 'update', ['transferId']);
  assertTradeSettlementBookingWrite(db, id, 'update', ['transferId']);
  return row;
}

const BANK_KEY_PREFIX = 'bank-sync:';

/**
 * Live bookings of one account that no bank line is tied to yet: bookings made by bank sync or
 * confirmed from a bank line carry a reference, entries from the owner or a migration do not.
 */
export function unlinkedBankTargets(db: Executor, accountId: string, from: string, to: string) {
  return db
    .select()
    .from(booking)
    .where(
      and(
        isNull(booking.deletedAt),
        eq(booking.accountId, accountId),
        isNull(booking.bankSourceId),
        isNull(booking.bankRawText),
        or(isNull(booking.importKey), notLike(booking.importKey, BANK_KEY_PREFIX + '%')),
        gte(booking.date, from),
        lte(booking.date, to),
      ),
    )
    .all();
}

/**
 * The unique index on (account, import key) also covers soft-deleted rows. An undone bank booking
 * keeps its key (re-confirmation revives that row), so a different booking must not claim it:
 * the bank_source_id link alone identifies the match then.
 */
function bankKeyTaken(tx: Executor, accountId: string, importKey: string) {
  return !!tx
    .select({ id: booking.id })
    .from(booking)
    .where(and(eq(booking.accountId, accountId), eq(booking.importKey, importKey)))
    .get();
}

/**
 * Tie an existing booking to a bank line without touching what the owner entered: date, status,
 * category, splits and notes stay. Only the raw bank data and, when the booking has no import
 * key of its own, the bank key are added.
 */
export function linkBankReference(
  tx: Executor,
  bookingId: string,
  line: { memo: string; rawPayee: string | null; sourceId: string | null; dedupeKey: string },
  ctx: AuditContext,
) {
  const row = getBooking(tx, bookingId);
  if (!row) throw new EntityNotFoundError('booking', bookingId);
  updateTracked(
    tx,
    booking,
    [bookingId],
    {
      bankRawText: line.memo,
      bankRawPayee: line.rawPayee,
      bankSourceId: line.sourceId,
      ...(row.importKey || bankKeyTaken(tx, row.accountId, BANK_KEY_PREFIX + line.dedupeKey)
        ? {}
        : { importKey: BANK_KEY_PREFIX + line.dedupeKey }),
    },
    ctx,
  );
}

/** Manual bookings an incoming bank row can be merged into, closest date first. */
function mergeTargets(db: Executor, row: MatchBooking) {
  return bankMatches(
    row,
    db
      .select()
      .from(booking)
      .where(
        and(
          isNull(booking.deletedAt),
          eq(booking.accountId, row.accountId),
          eq(booking.amountCents, row.amountCents),
          eq(booking.source, 'manual'),
          gte(booking.date, addDays(row.date, -5)),
          lte(booking.date, addDays(row.date, 5)),
        ),
      )
      .all()
      .filter((b) => {
        try {
          mergeable(db, b.id);
          return relatedTransferBookings(db, b.id).every(
            (id) => id === b.id || withinBankWindow(row.date, getBooking(db, id)!.date),
          );
        } catch {
          return false;
        }
      })
      .map((b) => ({ ...b, accountName: openAccount(db, b.accountId).name })),
  );
}

/** How long an invoice entered ahead of its debit stays a settlement target. */
const OPEN_INVOICE_DAYS = 90;

/**
 * Invoices on account (F8): the owner entered the purchase as a pending booking; the bank debits
 * it later, often less what was refunded meanwhile. Targets are own pending expenses of the same
 * account that are larger than the bank row, or equal but older than the duplicate window. The
 * difference becomes a refund line of the invoice. Never automatic: the owner picks.
 */
function invoiceTargets(db: Executor, row: MatchBooking) {
  if (row.amountCents >= 0) return [];
  return db
    .select()
    .from(booking)
    .where(
      and(
        isNull(booking.deletedAt),
        eq(booking.accountId, row.accountId),
        eq(booking.currency, row.currency),
        eq(booking.source, 'manual'),
        eq(booking.status, 'pending'),
        isNull(booking.importKey),
        isNull(booking.transferId),
        lte(booking.amountCents, row.amountCents),
        gte(booking.date, addDays(row.date, -OPEN_INVOICE_DAYS)),
        lte(booking.date, addDays(row.date, 5)),
      ),
    )
    .all()
    .filter((b) => {
      // The same amount inside the duplicate window is an ordinary merge, not an invoice.
      if (b.amountCents === row.amountCents && withinBankWindow(row.date, b.date)) return false;
      try {
        return mergeable(db, b.id).splits.every((s) => !s.transferId && !s.contactId);
      } catch {
        return false;
      }
    })
    .sort(
      (a, b) =>
        Math.abs(Date.parse(a.date) - Date.parse(row.date)) -
          Math.abs(Date.parse(b.date) - Date.parse(row.date)) || a.id.localeCompare(b.id),
    )
    .map((b) => ({
      ...b,
      accountName: openAccount(db, b.accountId).name,
      payeeName: b.payeeId
        ? (db.select().from(payee).where(eq(payee.id, b.payeeId)).get()?.name ?? null)
        : null,
      refundCents: row.amountCents - b.amountCents,
      bookedRefundCents: bookedRefunds(db, b, row.date),
    }));
}

/**
 * Inflows from the invoice's payee since the invoice, booked as bookings of their own (#1477).
 * Settling adds the difference as a refund line, so such a booking would count the refund twice;
 * the owner is told before settling. Nothing is netted here.
 */
function bookedRefunds(
  db: Executor,
  invoice: { id: string; payeeId: string | null; date: string; currency: string },
  until: string,
): number {
  if (!invoice.payeeId) return 0;
  return db
    .select({ cents: booking.amountCents })
    .from(booking)
    .where(
      and(
        isNull(booking.deletedAt),
        eq(booking.payeeId, invoice.payeeId),
        eq(booking.currency, invoice.currency),
        isNull(booking.transferId),
        gt(booking.amountCents, 0),
        gte(booking.date, invoice.date),
        lte(booking.date, addDays(until, 5)),
      ),
    )
    .all()
    .reduce((sum, r) => sum + r.cents, 0);
}

/** A classified inflow may be a refund; keep it out of booked funding suggestions. */
function isFundingLeg(db: Executor, row: NonNullable<ReturnType<typeof getBooking>>) {
  const split = row.splits[0];
  return (
    row.splits.length === 1 &&
    split &&
    split.incomeTypeId === null &&
    (row.amountCents < 0 || split.categoryId === null) &&
    openAccount(db, row.accountId).onBudget
  );
}

function transferTargets(db: Executor, row: MatchBooking, fundingOnly = false) {
  const rows = db
    .select({ booking, accountName: account.name })
    .from(booking)
    .innerJoin(account, eq(account.id, booking.accountId))
    .where(
      and(
        isNull(booking.deletedAt),
        isNull(booking.transferId),
        eq(booking.currency, row.currency),
        gte(booking.date, addDays(row.date, -5)),
        lte(booking.date, addDays(row.date, 5)),
        eq(booking.amountCents, -row.amountCents),
        ...(fundingOnly ? [eq(account.onBudget, true)] : []),
      ),
    )
    .all();
  const matching = bankMatches(
    row,
    rows.map(({ booking, accountName }) => ({ ...booking, accountName })),
    true,
  ).filter((b) => {
    try {
      const target = linkable(db, b.id);
      return !fundingOnly || isFundingLeg(db, target);
    } catch {
      return false;
    }
  });
  return preferLatestConfirmed(db, row.date, matching);
}

export function candidateMatches(db: Executor, id: string) {
  const row = openCandidate(db, id);
  const merge = mergeTargets(db, row);
  const taken = new Set(merge.map((b) => b.id));
  /** Bookings that cannot take over the bank date (migrated, locked) can still be linked. */
  const link = bankMatches(
    row,
    unlinkedBankTargets(db, row.accountId, addDays(row.date, -5), addDays(row.date, 5))
      .filter(
        (b) => !taken.has(b.id) && b.currency === row.currency && b.amountCents === row.amountCents,
      )
      .map((b) => ({ ...b, accountName: openAccount(db, b.accountId).name })),
  );
  const matching = preferLatestConfirmed(db, row.date, [...merge, ...link]);
  return {
    merge,
    link,
    preferredBookingId: matching[0]?.id ?? null,
    alternativeCount: Math.max(0, matching.length - 1),
    transfers: transferTargets(db, row),
  };
}

function preferLatestConfirmed<
  T extends Pick<typeof booking.$inferSelect, 'id' | 'date' | 'status'>,
>(db: Executor, date: string, matching: T[]): T[] {
  const confirmed = new Map<string, string>();
  if (matching.length > 1) {
    const eligibleIds = matching
      .filter((b) => b.status === 'confirmed' || b.status === 'reconciled')
      .map(({ id }) => id);
    for (const entry of db
      .select({ id: auditLog.entityId, ts: auditLog.ts })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entityType, 'booking'),
          inArray(auditLog.entityId, eligibleIds),
          sql`json_extract(${auditLog.afterJson}, '$.status') in ('confirmed', 'reconciled')`,
          sql`coalesce(json_extract(${auditLog.beforeJson}, '$.status'), '') not in ('confirmed', 'reconciled')`,
        ),
      )
      .orderBy(desc(auditLog.ts))
      .all()) {
      if (!confirmed.has(entry.id)) confirmed.set(entry.id, entry.ts);
    }
    const gap = (day: string) => Math.abs(Date.parse(day) - Date.parse(date));
    matching.sort(
      (a, b) =>
        (confirmed.get(b.id) ?? '').localeCompare(confirmed.get(a.id) ?? '') ||
        gap(a.date) - gap(b.date) ||
        a.id.localeCompare(b.id),
    );
  }
  return matching;
}

/** The manual booking keeps its identity; it takes over the bank date, source and stable reference. */
function adoptBankReference(
  tx: Executor,
  target: NonNullable<ReturnType<typeof getBooking>>,
  date: string,
  importKey: string,
  grouped: AuditContext,
  bankFacts?: { memo: string; rawPayee: string | null; sourceId: string | null },
) {
  const patch = {
    date,
    source: 'bank' as const,
    ...(bankKeyTaken(tx, target.accountId, importKey) ? {} : { importKey }),
    status: 'confirmed' as const,
    ...(bankFacts && {
      bankRawText: bankFacts.memo,
      bankRawPayee: bankFacts.rawPayee,
      bankSourceId: bankFacts.sourceId,
    }),
  };
  if (target.transferId || target.splits.some((s) => s.transferId)) {
    updateTracked(tx, booking, [target.id], patch, grouped);
    const touched = relatedTransferBookings(tx, target.id);
    assertLedgerInvariants(tx, touched);
    for (const change of expectedLinkPatches(tx, touched))
      updateTracked(tx, expectedOccurrence, [change.id], change.patch, grouped);
  } else updateBooking(tx, target.id, patch, grouped);
}

/** Tie a bank line to a booking that keeps its own date, source and status (migrated or locked). */
function linkCandidate(
  tx: Executor,
  row: ReturnType<typeof openCandidate>,
  bookingId: string,
  ctx: AuditContext,
  now: string,
) {
  const target = getBooking(tx, bookingId);
  if (!target) throw new EntityNotFoundError('booking', bookingId);
  openAccount(tx, target.accountId);
  if (
    target.bankSourceId ||
    target.bankRawText !== null ||
    target.importKey?.startsWith(BANK_KEY_PREFIX) ||
    !bankMatches(row, [target]).length
  )
    throw new ConflictError('Die Buchung passt nicht mehr zu diesem Bankumsatz.');
  const grouped = withGroup(ctx);
  linkBankReference(tx, bookingId, row, grouped);
  updateTracked(
    tx,
    inboxItem,
    [row.id],
    { resolvedAt: now, resolution: 'Mit vorhandener Buchung verknüpft: ' + bookingId },
    grouped,
  );
  return { groupId: grouped.groupId, bookingId };
}

/** Keep identities, receipt links, memo and split allocations; attach the stable bank reference. */
export function mergeBankCandidate(
  db: Executor,
  id: string,
  bookingId: string,
  ctx: AuditContext,
  now: string,
) {
  return runInTransaction(db, (tx) => {
    const row = openCandidate(tx, id);
    let adoptable = true;
    try {
      mergeable(tx, bookingId);
    } catch {
      adoptable = false;
    }
    if (!adoptable) return linkCandidate(tx, row, bookingId, ctx, now);
    const target = mergeable(tx, bookingId);
    if (!bankMatches(row, [target]).length)
      throw new ConflictError('Die Buchung passt nicht mehr zu diesem Bankumsatz.');
    const grouped = withGroup(ctx);
    adoptBankReference(tx, target, row.date, 'bank-sync:' + row.dedupeKey, grouped, row);
    updateTracked(
      tx,
      inboxItem,
      [id],
      { resolvedAt: now, resolution: 'Zusammengeführt: ' + bookingId },
      grouped,
    );
    return { groupId: grouped.groupId, bookingId };
  });
}

/**
 * Decision 41 posts booked bank rows as unchecked bookings, so a duplicate of an earlier manual
 * entry is already counted. Only an unchecked, still bank-owned booking may be merged away.
 */
function mergeableBankBooking(db: Executor, id: string) {
  const row = getBooking(db, id);
  if (!row) throw new EntityNotFoundError('booking', id);
  openAccount(db, row.accountId);
  if (row.status === 'reconciled') throw new ReconciledLockedError([id]);
  if (
    row.source !== 'bank' ||
    !row.importKey?.startsWith('bank-sync:') ||
    row.status !== 'pending' ||
    row.transferId ||
    row.originalCurrency ||
    row.splits.some((s) => s.transferId || s.contactId)
  )
    throw new ConflictError('Nur ungeprüfte Bankbuchungen lassen sich zusammenführen.');
  if (
    db
      .select()
      .from(bookingReceipt)
      .where(and(eq(bookingReceipt.bookingId, id), isNull(bookingReceipt.deletedAt)))
      .get()
  )
    throw new ConflictError('Die Bankbuchung hat Belege und bleibt eigenständig.');
  assertContactBookingWrite(db, id, 'delete');
  assertTradeSettlementBookingWrite(db, id, 'delete');
  return row;
}

/** Suggestions for an unchecked bank booking; opening the review never writes. */
export function bankBookingMatches(db: Executor, id: string) {
  const row = mergeableBankBooking(db, id);
  const transfers =
    isFundingLeg(db, row) && !bookingReviewedOn(db, id) ? transferTargets(db, row, true) : [];
  return { merge: mergeTargets(db, row), transfers, invoices: invoiceTargets(db, row) };
}

/** Revalidate the suggestion before the existing grouped transfer write. */
export function linkBookedFunding(db: Executor, id: string, bookingId: string, ctx: AuditContext) {
  return runInTransaction(db, (tx) => {
    const row = mergeableBankBooking(tx, id);
    const target = linkable(tx, bookingId);
    if (!isFundingLeg(tx, row) || !isFundingLeg(tx, target))
      throw new ConflictError('Die Gegenbuchung passt nicht mehr.');
    return linkBookings(tx, [id, bookingId], ctx);
  });
}

/**
 * Merge an unchecked bank booking into the owner's earlier manual booking: the manual booking
 * keeps identity, notes, receipts and splits and takes the bank date and reference; the bank copy
 * is removed so the money is counted once. One audit group, so one undo.
 */
export function mergeBankBooking(
  db: Executor,
  bankBookingId: string,
  bookingId: string,
  ctx: AuditContext,
) {
  return runInTransaction(db, (tx) => {
    const bank = mergeableBankBooking(tx, bankBookingId);
    const target = mergeable(tx, bookingId);
    const invoice = invoiceTargets(tx, bank).find((b) => b.id === bookingId);
    if (
      target.id === bank.id ||
      (!invoice &&
        (!bankMatches(bank, [target]).length ||
          !relatedTransferBookings(tx, bookingId).every(
            (id) => id === bookingId || withinBankWindow(bank.date, getBooking(tx, id)!.date),
          )))
    )
      throw new ConflictError('Die Buchung passt nicht mehr zu diesem Bankumsatz.');
    const grouped = withGroup(ctx);
    if (invoice?.refundCents) {
      // The refund reduces the line that carries most of the invoice; the owner can move it.
      const largest = target.splits.reduce((a, b) => (b.amountCents < a.amountCents ? b : a));
      updateBooking(
        tx,
        target.id,
        {
          amountCents: bank.amountCents,
          splits: [
            ...target.splits.map((s) => ({
              amountCents: s.amountCents,
              categoryId: s.categoryId,
              memo: s.memo,
              purposeCategoryId: s.purposeCategoryId,
              incomeTypeId: s.incomeTypeId,
            })),
            {
              amountCents: invoice.refundCents,
              categoryId: largest.categoryId,
              memo: 'Erstattung',
            },
          ],
        },
        grouped,
      );
    }
    const importKey = bank.importKey!;
    // The key is unique per account even for deleted rows: release it before the manual row takes it.
    updateTracked(tx, booking, [bank.id], { importKey: null }, grouped);
    deleteBooking(tx, bank.id, grouped);
    adoptBankReference(
      tx,
      invoice ? getBooking(tx, target.id)! : target,
      bank.date,
      importKey,
      grouped,
    );
    const candidate = tx
      .select()
      .from(bankSyncCandidate)
      .where(
        and(
          eq(bankSyncCandidate.accountId, bank.accountId),
          eq(bankSyncCandidate.dedupeKey, importKey.slice('bank-sync:'.length)),
        ),
      )
      .get();
    if (candidate)
      updateTracked(
        tx,
        inboxItem,
        [candidate.id],
        { resolution: 'Zusammengeführt: ' + bookingId },
        grouped,
      );
    return { groupId: grouped.groupId, bookingId };
  });
}

/** One transfer, two original dates and identities; categories are removed explicitly. */
export function linkBookings(db: Executor, ids: readonly [string, string], ctx: AuditContext) {
  return runInTransaction(db, (tx) => {
    const rows = ids.map((id) => linkable(tx, id));
    if (!canLinkTransfer(rows[0]!, rows[1]!))
      throw new ConflictError('Für eine Umbuchung müssen Betrag, Währung und Zeitraum passen.');
    const grouped = withGroup(ctx);
    const transferId = randomUUID();
    // Structural rows follow createTransfer: unreferenced rows remain after undo.
    tx.insert(transfer).values({ id: transferId }).run();
    for (const row of rows) {
      for (const split of row.splits)
        updateTracked(
          tx,
          bookingSplit,
          [split.id],
          { categoryId: null, incomeTypeId: null },
          grouped,
        );
      updateTracked(tx, booking, [row.id], { transferId, payeeId: null, projectId: null }, grouped);
      // A categorized payment is no longer an expected payment after it becomes a transfer.
      for (const occurrence of tx
        .select()
        .from(expectedOccurrence)
        .where(eq(expectedOccurrence.bookingId, row.id))
        .all())
        updateTracked(
          tx,
          expectedOccurrence,
          [occurrence.id],
          { bookingId: null, status: 'expected' },
          grouped,
        );
    }
    assertLedgerInvariants(tx, ids);
    return { groupId: grouped.groupId, transferId };
  });
}

export function linkBankCandidate(
  db: Executor,
  id: string,
  bookingId: string,
  ctx: AuditContext,
  now: string,
) {
  return runInTransaction(db, (tx) => {
    const row = openCandidate(tx, id);
    const target = linkable(tx, bookingId);
    if (!canLinkTransfer(row, target))
      throw new ConflictError('Die Gegenbuchung passt nicht mehr.');
    const grouped = withGroup(ctx);
    const existing = tx
      .select()
      .from(booking)
      .where(
        and(
          eq(booking.accountId, row.accountId),
          eq(booking.importKey, 'bank-sync:' + row.dedupeKey),
        ),
      )
      .get();
    if (existing && !existing.deletedAt)
      throw new ConflictError('Dieser Bankumsatz ist bereits gebucht.');
    if (existing) {
      if (!tx.select().from(bookingSplit).where(eq(bookingSplit.bookingId, existing.id)).get())
        insertTracked(
          tx,
          bookingSplit,
          { id: randomUUID(), bookingId: existing.id, amountCents: row.amountCents },
          grouped,
        );
      restoreBooking(tx, existing.id, grouped);
    }
    const createdId =
      existing?.id ??
      createBooking(
        tx,
        {
          accountId: row.accountId,
          date: row.date,
          amountCents: row.amountCents,
          currency: row.currency,
          memo: row.memo,
          bankRawText: row.memo,
          bankRawPayee: row.rawPayee,
          bankSourceId: row.sourceId,
          source: 'bank',
          importKey: 'bank-sync:' + row.dedupeKey,
          status: 'confirmed',
          splits: [{ amountCents: row.amountCents }],
        },
        grouped,
      );
    linkBookings(tx, [createdId, bookingId], grouped);
    updateTracked(
      tx,
      inboxItem,
      [id],
      { resolvedAt: now, resolution: 'Umbuchung: ' + createdId },
      grouped,
    );
    return { groupId: grouped.groupId, bookingId: createdId };
  });
}

/** Lock only through the observed balance day, falling back to the Vienna fetch day. */
export function bankBalanceForAccount(db: Executor, accountId: string, today: string) {
  const row = db
    .select()
    .from(bankSyncAccount)
    .where(eq(bankSyncAccount.accountId, accountId))
    .orderBy(desc(bankSyncAccount.balanceFetchedAt))
    .get();
  if (!row) return null;
  const fetched = row.balanceFetchedAt ? new Date(row.balanceFetchedAt) : null;
  const date =
    row.balanceDate ||
    (fetched && Number.isFinite(fetched.getTime()) ? todayInVienna(fetched) : null);
  const acct = openAccount(db, accountId);
  const open = db
    .select()
    .from(bankSyncCandidate)
    .innerJoin(inboxItem, eq(inboxItem.id, bankSyncCandidate.id))
    .innerJoin(account, eq(account.id, bankSyncCandidate.accountId))
    .where(
      and(
        eq(bankSyncCandidate.accountId, accountId),
        // A foreign-currency line of a multi-currency source never changes this account's balance.
        eq(bankSyncCandidate.currency, account.currency),
        isNull(inboxItem.resolvedAt),
        lte(bankSyncCandidate.date, date ?? today),
      ),
    )
    .get();
  const pending = db
    .select()
    .from(booking)
    .where(
      and(
        eq(booking.accountId, accountId),
        isNull(booking.deletedAt),
        eq(booking.status, 'pending'),
        lte(booking.date, date ?? today),
      ),
    )
    .get();
  const validDate =
    date !== null &&
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(`${date}T00:00:00Z`)) &&
    new Date(`${date}T00:00:00Z`).toISOString().startsWith(date);
  const lockReason = isSettledDepot(acct)
    ? UNITS_CHECK_ONLY
    : row.balanceCents === null
      ? 'Ein Bankstand fehlt.'
      : !validDate
        ? 'Für den Bankstand fehlt ein gültiges Datum oder Abrufdatum.'
        : date! > today
          ? `Der Bankstand vom ${date} liegt in der Zukunft.`
          : date! < acct.openingDate
            ? 'Der Bankstand liegt vor der Kontoeröffnung.'
            : row.currency !== 'XXX' && row.currency !== acct.currency
              ? 'Die Währung des Bankstands passt nicht zum Konto.'
              : open
                ? 'Offene Bankumsätze im Posteingang bis zum Bankstand zuerst prüfen.'
                : pending
                  ? 'Vorgemerkte Buchungen bis zum Bankstand zuerst bestätigen.'
                  : bookedBalance(db, accountId, date!) !== row.balanceCents
                    ? 'Bankstand und gebuchter App-Saldo am Bankstand-Datum unterscheiden sich.'
                    : null;
  return {
    currency: row.currency === 'XXX' ? acct.currency : row.currency,
    amountCents: row.balanceCents,
    date: row.balanceDate,
    /** The day the balance counts for: the observed day, else the Vienna day it was fetched. */
    effectiveDate: date,
    fetchedAt: row.balanceFetchedAt,
    reconciledThrough: listReconciliations(db, accountId)[0]?.date ?? null,
    canLock: lockReason === null,
    lockReason,
  };
}

export function lockBankBalance(db: Executor, accountId: string, today: string, ctx: AuditContext) {
  return runInTransaction(db, (tx) => {
    const balance = bankBalanceForAccount(tx, accountId, today);
    if (!balance?.canLock || balance.amountCents === null)
      throw new ConflictError(balance?.lockReason ?? 'Ein passender Bankstand fehlt.');
    return reconcileAccount(
      tx,
      {
        accountId,
        date: balance.effectiveDate!,
        today,
        statementBalanceCents: balance.amountCents,
      },
      ctx,
    );
  });
}
