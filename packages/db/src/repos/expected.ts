import {
  addDays,
  daysBetween,
  amountGap,
  addMonths,
  candidateFits,
  candidatePossible,
  counterpartyKey,
  lastDayOfMonth,
  looseKeyUsable,
  monthOf,
  monthlyEquivalent,
  matchOccurrence,
  occurrences,
  settleMatches,
  versionOn,
  versionSuggestion,
  yearlyEquivalent,
  type AssignInput,
  type BookingFacts,
  type MatchCandidate,
  type Occurrence,
  type SchedulePayment,
  type ScheduleVersion,
  type SettledMatch,
  type VersionSuggestion,
} from '@budget/domain';
import { randomUUID } from 'node:crypto';
import { learnBankPayee } from './assignment-rules';
import { cardSettlement, latestCardStatement } from './card-settlement';
import { assertStatementExpectedLink, statementOwnedBookingIds } from './statement-settlement-read';
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, ne, or, type SQL } from 'drizzle-orm';
import {
  account,
  booking,
  bookingSplit,
  category,
  contact,
  expectedOccurrence,
  expectedPayment,
  expectedPaymentPause,
  expectedPaymentVersion,
  auditLog,
  incomeType,
  payee,
} from '../schema';
import {
  insertTracked,
  updateTracked,
  withGroup,
  type AuditContext,
  type GroupedContext,
} from './audit';
import { createEntity, getEntity, restoreEntity, softDeleteEntity, updateEntity } from './entities';
import type { NewRow, RowPatch } from './entities';
import { ConflictError, EntityNotFoundError } from './errors';
import {
  bankPayeeFacts,
  closeStaleLinkProposals,
  ensureLinkProposal,
  isRejectedPair,
  openLinkProposals,
  previouslyLinkedBookingIds,
  rejectedBookingIds,
  rejectedOccurrenceIds,
  rejectedLinkPairs,
  resolveLinkProposals,
  RESOLUTION_AUTO,
  RESOLUTION_LINKED,
  RESOLUTION_MISSED,
} from './expected-auto-link';
import { unlinkedPayments } from './unlinked-payments';
import {
  bookedAmountIn,
  expectedLinkPatches,
  expectedLinkedStatus,
  assertBookingUnclaimed,
  mixedReceiptShareCents,
} from './expected-links';
import { runInTransaction, type Executor } from './types';
import {
  readPaymentLifecycles,
  assertPaymentDeletable,
  assertPaymentReview,
  assertPaymentPauseRanges,
  isPaymentLifecycleDay,
  paymentDateSuppressed,
  paymentOpenSuppressed,
  type PaymentLifecycle,
} from './expected-lifecycle-invariants';

export { bookedAmountIn } from './expected-links';

/**
 * Expected payments (Erwartete Zahlungen, concept §3.3): versions, occurrences and their matching
 * to bookings. The schedule and the matching rules live in `@budget/domain`; this file stores the
 * result. Occurrences are materialised from the first day of last month to the end of the month
 * twelve months ahead; `refreshOccurrences` is idempotent (unique payment + due date). All writes
 * are audited and `undo`-able, also the ones of `refresh`/`match` (actor `system`).
 *
 * Amounts of an occurrence are signed (outflow negative) and stay in the currency of the version
 * (`expected_payment_version.currency`); a booking in another currency is compared by its
 * original amount when that has the version's currency.
 */

export const SYSTEM_ACTOR: AuditContext = { actor: 'system' };

type Payment = typeof expectedPayment.$inferSelect;
type Version = typeof expectedPaymentVersion.$inferSelect;
type OccurrenceRow = typeof expectedOccurrence.$inferSelect;

export interface VersionInput {
  /** First day the amount applies (`YYYY-MM-DD`). */
  validFrom: string;
  /** Positive cents; the payment's kind gives the sign. */
  amountCents: number;
  amountMaxCents?: number | null;
  currency?: string;
  note?: string | null;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** Materialisation window: last month (for late matches) up to twelve months ahead. */
export function occurrenceHorizon(today: string): { from: string; to: string } {
  return {
    from: `${addMonths(monthOf(today), -1)}-01`,
    to: lastDayOfMonth(addMonths(monthOf(today), 12)),
  };
}

export const schedulePayment = (p: Payment, lifecycle?: PaymentLifecycle): SchedulePayment => ({
  kind: p.kind,
  rhythm: p.rhythm,
  dueDay: p.dueDay,
  dueMonth: p.dueMonth,
  dateShift: p.dateShift,
  startDate: p.startDate,
  endDate: p.endDate,
  intervalWeeks: p.intervalWeeks,
  intervalMonths: p.intervalMonths,
  anchorDate: lifecycle?.firstOccurrenceDate ?? p.createdAt,
  contactShareBp: p.contactShareBp,
  contactShareCents: p.contactShareCents,
  pauses: lifecycle?.pauses ?? [],
});

export const scheduleVersion = (v: Version): ScheduleVersion => ({
  validFrom: v.validFrom,
  amountCents: v.amountCents,
  amountMaxCents: v.amountMaxCents,
});

function liveVersions(db: Executor, paymentId: string): Version[] {
  return db
    .select()
    .from(expectedPaymentVersion)
    .where(
      and(
        eq(expectedPaymentVersion.expectedPaymentId, paymentId),
        isNull(expectedPaymentVersion.deletedAt),
      ),
    )
    .orderBy(asc(expectedPaymentVersion.validFrom))
    .all();
}

function versionsByPayment(db: Executor, paymentIds?: string[]): Map<string, Version[]> {
  const rows = db
    .select()
    .from(expectedPaymentVersion)
    .where(
      and(
        isNull(expectedPaymentVersion.deletedAt),
        paymentIds ? inArray(expectedPaymentVersion.expectedPaymentId, paymentIds) : undefined,
      ),
    )
    .orderBy(asc(expectedPaymentVersion.validFrom))
    .all();
  const map = new Map<string, Version[]>();
  for (const v of rows) map.set(v.expectedPaymentId, [...(map.get(v.expectedPaymentId) ?? []), v]);
  return map;
}

const livePayment = (db: Executor, id: string): Payment => {
  const row = getEntity(db, expectedPayment, id);
  if (!row) throw new EntityNotFoundError('expected_payment', id);
  return row;
};

// ---------------------------------------------------------------------------------------------
// Re-planning of occurrences
// ---------------------------------------------------------------------------------------------

export interface ReplanResult {
  created: number;
  updated: number;
  removed: number;
}

/**
 * Bring the occurrences of one payment in line with its schedule and versions. Creates missing
 * ones (also the ones an undo soft-deleted: they come back as `expected`), re-plans amounts of
 * future `expected` rows and removes future `expected` rows that are no longer due. Matched,
 * missed and past rows are history and stay as they are; so does a `skipped` (gestrichen) row: it
 * is a decision of the owner, never re-planned, removed or revived as `expected` here. A deleted payment has no plan.
 */
function replanPayment(
  tx: Executor,
  payment: Payment,
  today: string,
  ctx: GroupedContext,
  suppliedLifecycle?: PaymentLifecycle,
  lifecycleOnly = false,
): ReplanResult {
  const result: ReplanResult = { created: 0, updated: 0, removed: 0 };
  const { from, to } = occurrenceHorizon(today);
  const versions = liveVersions(tx, payment.id);
  const lifecycle = suppliedLifecycle ?? readPaymentLifecycles(tx, [payment.id]).get(payment.id);
  const dated =
    payment.deletedAt === null
      ? occurrences(schedulePayment(payment, lifecycle), versions.map(scheduleVersion), from, to)
      : [];
  const settlement = cardSettlement(
    tx,
    payment,
    dated.map((occ) => occ.dueDate),
    today,
  );
  const desired = dated.map((occ) =>
    occ.dueDate === settlement?.ruleDate ? { ...occ, amountCents: -settlement.cents } : occ,
  );
  const existing = new Map(
    tx
      .select()
      .from(expectedOccurrence)
      .where(eq(expectedOccurrence.expectedPaymentId, payment.id))
      .all()
      // A moved occurrence (#1360) is identified by its rule date, not by the chosen day.
      .map((row) => [row.plannedDueDate ?? row.dueDate, row]),
  );
  const occupied = new Set([...existing.values()].map((row) => row.dueDate));
  const wanted = new Set<string>();
  for (const occ of desired) {
    wanted.add(occ.dueDate);
    if (lifecycleOnly) continue;
    const row = existing.get(occ.dueDate);
    if (settlement?.ruleDate === occ.dueDate && row && row.deletedAt === null) {
      // The amount and, for a statement, the debit day; a settlement already booked is linked.
      const patch = {
        expectedAmountCents: occ.amountCents,
        dueDate: settlement.dueDate,
        plannedDueDate: settlement.dueDate === occ.dueDate ? null : occ.dueDate,
        ...(settlement.bookingId
          ? { bookingId: settlement.bookingId, status: 'received' as const }
          : {}),
      };
      if (
        (settlement.bookingId || settlement.dueDate >= today) &&
        Object.entries(patch).some(([key, value]) => row[key as keyof typeof patch] !== value)
      ) {
        updateTracked(tx, expectedOccurrence, [row.id], patch, ctx);
        result.updated++;
      }
      continue;
    }
    if (!row) {
      // A new phase cannot backfill history or claim the chosen day of a moved row.
      if (lifecycle?.intervalChanged && (occ.dueDate < today || occupied.has(occ.dueDate)))
        continue;
      insertTracked(
        tx,
        expectedOccurrence,
        {
          id: randomUUID(),
          expectedPaymentId: payment.id,
          dueDate: occ.dueDate,
          ...(settlement?.ruleDate === occ.dueDate &&
          settlement.dueDate !== occ.dueDate &&
          settlement.dueDate >= today
            ? { dueDate: settlement.dueDate, plannedDueDate: occ.dueDate }
            : {}),
          expectedAmountCents: occ.amountCents,
          contactShareCents: occ.contactShareCents,
          status: 'expected',
        },
        ctx,
      );
      result.created++;
    } else if (
      row.deletedAt !== null &&
      row.dueDate >= today &&
      row.bookingId === null &&
      row.status === 'expected' &&
      lifecycle?.revivableOccurrenceIds.has(row.id)
    ) {
      updateTracked(
        tx,
        expectedOccurrence,
        [row.id],
        {
          deletedAt: null,
          status: 'expected',
          bookingId: null,
          expectedAmountCents: occ.amountCents,
          contactShareCents: occ.contactShareCents,
        },
        ctx,
        'restore',
      );
      result.created++;
    } else if (
      row.deletedAt === null &&
      row.status === 'expected' &&
      row.bookingId === null &&
      row.dueDate >= today &&
      (row.expectedAmountCents !== occ.amountCents ||
        row.contactShareCents !== occ.contactShareCents)
    ) {
      updateTracked(
        tx,
        expectedOccurrence,
        [row.id],
        { expectedAmountCents: occ.amountCents, contactShareCents: occ.contactShareCents },
        ctx,
      );
      result.updated++;
    }
  }
  for (const row of existing.values()) {
    if (
      row.deletedAt === null &&
      row.status === 'expected' &&
      row.bookingId === null &&
      row.dueDate >= today &&
      (lifecycleOnly
        ? paymentDateSuppressed(lifecycle, row.dueDate)
        : !wanted.has(row.plannedDueDate ?? row.dueDate) &&
          (payment.deletedAt !== null ||
            !lifecycle?.intervalChanged ||
            row.plannedDueDate === null ||
            paymentDateSuppressed(lifecycle, row.dueDate)))
    ) {
      updateTracked(
        tx,
        expectedOccurrence,
        [row.id],
        { deletedAt: new Date().toISOString() },
        ctx,
        'delete',
      );
      result.removed++;
    }
  }
  return result;
}

/**
 * Materialise and re-plan the occurrences of every live payment for `today`. Idempotent: a second
 * run changes nothing. Payments that were deleted have their future `expected` rows removed.
 */
export function refreshOccurrences(
  db: Executor,
  today: string,
  ctx: AuditContext = SYSTEM_ACTOR,
): ReplanResult {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    const total: ReplanResult = { created: 0, updated: 0, removed: 0 };
    for (const { id, patch } of expectedLinkPatches(tx))
      updateTracked(tx, expectedOccurrence, [id], patch, grouped);
    const payments = tx.select().from(expectedPayment).all();
    const lifecycle = readPaymentLifecycles(
      tx,
      payments.map((p) => p.id),
    );
    for (const payment of payments) {
      // Soft-deleted payments only matter while they still have future rows to remove.
      if (payment.deletedAt !== null) {
        const open = tx
          .select({ id: expectedOccurrence.id })
          .from(expectedOccurrence)
          .where(
            and(
              eq(expectedOccurrence.expectedPaymentId, payment.id),
              isNull(expectedOccurrence.deletedAt),
              eq(expectedOccurrence.status, 'expected'),
              gte(expectedOccurrence.dueDate, today),
            ),
          )
          .get();
        if (!open) continue;
      }
      const r = replanPayment(tx, payment, today, grouped, lifecycle.get(payment.id));
      total.created += r.created;
      total.updated += r.updated;
      total.removed += r.removed;
    }
    return total;
  });
}

// ---------------------------------------------------------------------------------------------
// Payments and versions
// ---------------------------------------------------------------------------------------------

export type ExpectedPaymentInput = NewRow<typeof expectedPayment>;
export type ExpectedPaymentPatch = RowPatch<typeof expectedPayment>;

const cleanName = (name: string): string => {
  const trimmed = name.replace(/\s+/g, ' ').trim();
  if (trimmed === '') throw new ConflictError('An expected payment needs a name');
  return trimmed;
};

function insertVersion(
  tx: Executor,
  paymentId: string,
  input: VersionInput,
  ctx: GroupedContext,
): Version {
  const clash = tx
    .select({ id: expectedPaymentVersion.id, deletedAt: expectedPaymentVersion.deletedAt })
    .from(expectedPaymentVersion)
    .where(
      and(
        eq(expectedPaymentVersion.expectedPaymentId, paymentId),
        eq(expectedPaymentVersion.validFrom, input.validFrom),
      ),
    )
    .get();
  if (clash)
    throw new ConflictError(
      clash.deletedAt === null
        ? `There is already a version from ${input.validFrom}; versions are never edited, pick another day`
        : `A version from ${input.validFrom} was undone; pick another day`,
    );
  if (input.amountCents <= 0) throw new ConflictError('The amount of a version must be positive');
  return insertTracked(
    tx,
    expectedPaymentVersion,
    {
      id: randomUUID(),
      expectedPaymentId: paymentId,
      validFrom: input.validFrom,
      amountCents: input.amountCents,
      amountMaxCents: input.amountMaxCents ?? null,
      currency: input.currency ?? 'EUR',
      note: input.note ?? null,
    },
    ctx,
  );
}

/**
 * One source of truth for the contact's share: a fixed euro share (`contactShareCents`) stores
 * 0 bp, a percentage clears the euro share. `current` is the stored payment when updating.
 */
function normalizeShare<
  T extends { contactShareBp?: number | undefined; contactShareCents?: number | null | undefined },
>(patch: T, contactId: string | null, current?: Payment): T {
  const out = { ...patch };
  if (out.contactShareCents != null) {
    if (!Number.isInteger(out.contactShareCents) || out.contactShareCents < 1)
      throw new ConflictError('Der feste Anteil muss ein ganzer Centbetrag über 0 sein.');
    out.contactShareBp = 0;
  } else if (out.contactShareCents === undefined && (out.contactShareBp ?? 0) > 0) {
    out.contactShareCents = null;
  }
  const cents =
    out.contactShareCents === undefined ? current?.contactShareCents : out.contactShareCents;
  if (cents != null && contactId === null)
    throw new ConflictError('Ein fester Anteil braucht einen Kontakt.');
  return out;
}

/** A planned transfer leaves one own account for another one in the same currency. */
function checkTransferTarget(tx: Executor, payment: Payment): void {
  if (payment.targetAccountId === null) {
    if (payment.amountSource !== 'fixed')
      throw new ConflictError(
        'Kartensaldo und Abrechnung brauchen eine Kreditkarte als Zielkonto.',
      );
    return;
  }
  if (payment.kind !== 'outflow' || payment.accountId === null)
    throw new ConflictError('Ein Zielkonto braucht eine Ausgabe mit Konto.');
  if (payment.targetAccountId === payment.accountId)
    throw new ConflictError('Konto und Zielkonto müssen verschieden sein.');
  const [from, to] = [payment.accountId, payment.targetAccountId].map((id) =>
    tx.select().from(account).where(eq(account.id, id)).get(),
  );
  if (!to || to.deletedAt !== null) throw new ConflictError('Dieses Zielkonto gibt es nicht mehr.');
  if (!from || from.deletedAt !== null) throw new ConflictError('Dieses Konto gibt es nicht mehr.');
  if (to.closedAt !== null) throw new ConflictError('Das Zielkonto ist geschlossen.');
  if (payment.amountSource !== 'fixed' && to.type !== 'credit_card')
    throw new ConflictError('Kartensaldo und Abrechnung brauchen eine Kreditkarte als Zielkonto.');
  const versions = tx
    .select({ currency: expectedPaymentVersion.currency })
    .from(expectedPaymentVersion)
    .where(
      and(
        eq(expectedPaymentVersion.expectedPaymentId, payment.id),
        isNull(expectedPaymentVersion.deletedAt),
      ),
    )
    .all();
  if ([to, ...versions].some((row) => row.currency !== from.currency))
    throw new ConflictError('Konto, Zielkonto und Betrag brauchen dieselbe Währung.');
  if (payment.contactId !== null) throw new ConflictError('Eine Umbuchung hat keinen Kontakt.');
}

export class MissingIntervalStartError extends Error {}

function validateMonthInterval(
  rhythm: string,
  n: number | null | undefined,
  startDate: string | null | undefined,
) {
  if (n != null && (rhythm !== 'monthly' || !Number.isInteger(n) || n < 2 || n > 11))
    throw new RangeError(
      'Ein Intervall von 2 bis 11 Monaten ist nur bei monatlichen Zahlungen möglich.',
    );
  if (n != null && !startDate)
    throw new MissingIntervalStartError('Bitte für das Monatsintervall ein Startdatum wählen.');
}

/** Create a payment with its first version and plan its occurrences. */
export function createExpectedPayment(
  db: Executor,
  input: ExpectedPaymentInput,
  version: VersionInput,
  ctx: AuditContext,
  today: string,
): { payment: Payment; version: Version; groupId: string } {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    validateMonthInterval(input.rhythm ?? 'monthly', input.intervalMonths, input.startDate);
    const payment = createEntity(
      tx,
      expectedPayment,
      {
        ...normalizeShare(input, input.contactId ?? null),
        name: cleanName(input.name),
      },
      grouped,
    );
    if (payment.rhythm === 'weekly' && !payment.startDate)
      throw new ConflictError('Wöchentliche Zahlungen brauchen ein Startdatum.');
    const first = insertVersion(tx, payment.id, version, grouped);
    checkTransferTarget(tx, payment);
    replanPayment(tx, payment, today, grouped);
    return { payment, version: first, groupId: grouped.groupId };
  });
}

/** Change a payment (schedule, counterparty, tolerance …) and re-plan its future occurrences. */
export function updateExpectedPayment(
  db: Executor,
  id: string,
  patch: ExpectedPaymentPatch,
  ctx: AuditContext,
  today: string,
): { payment: Payment; groupId: string } {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    const before = livePayment(tx, id);
    if (before.rhythm === 'monthly' && patch.rhythm && patch.rhythm !== 'monthly')
      patch = { ...patch, intervalMonths: null };
    validateMonthInterval(
      patch.rhythm ?? before.rhythm,
      patch.intervalMonths === undefined ? before.intervalMonths : patch.intervalMonths,
      patch.startDate === undefined ? before.startDate : patch.startDate,
    );
    const changedEnd = patch.endDate !== undefined && patch.endDate !== before.endDate;
    if (
      changedEnd &&
      patch.endDate !== null &&
      (!isPaymentLifecycleDay(patch.endDate) || addDays(patch.endDate, 1) < today)
    )
      throw new ConflictError(
        'Beenden ist nur ab heute möglich. Vergangene Termine bleiben erhalten.',
      );
    if (changedEnd) {
      const lifecycle = readPaymentLifecycles(tx, [id]).get(id);
      // Legacy generic PATCH is not a reviewed-token API. New UI end actions use /end.
      if (!lifecycle?.reviewToken)
        throw new ConflictError(
          'Die Zahlungshistorie ist für eine sichere Änderung nicht vollständig lesbar.',
        );
      const scheduleKeys = [
        'rhythm',
        'dueDay',
        'dueMonth',
        'dateShift',
        'startDate',
        'intervalWeeks',
        'intervalMonths',
      ] as const;
      if (scheduleKeys.some((key) => patch[key] !== undefined && patch[key] !== before[key]))
        throw new ConflictError(
          'Bitte zuerst den Rhythmus speichern und den Endtermin danach separat ändern.',
        );
    }
    const shared = normalizeShare(
      patch,
      patch.contactId === undefined ? before.contactId : patch.contactId,
      before,
    );
    const clean = shared.name === undefined ? shared : { ...shared, name: cleanName(shared.name) };
    const payment = updateEntity(tx, expectedPayment, id, clean, grouped);
    // Without the statement its debit days go back to the rule.
    if (before.amountSource === 'statement' && payment.amountSource !== 'statement')
      for (const row of tx
        .select()
        .from(expectedOccurrence)
        .where(
          and(
            eq(expectedOccurrence.expectedPaymentId, id),
            isNull(expectedOccurrence.deletedAt),
            eq(expectedOccurrence.status, 'expected'),
            isNotNull(expectedOccurrence.plannedDueDate),
          ),
        )
        .all())
        updateTracked(
          tx,
          expectedOccurrence,
          [row.id],
          { dueDate: row.plannedDueDate!, plannedDueDate: null },
          grouped,
        );
    if (
      ['kind', 'accountId', 'targetAccountId', 'contactId', 'amountSource'].some(
        (key) => key in patch,
      )
    )
      checkTransferTarget(tx, payment);
    if (payment.rhythm === 'weekly' && !payment.startDate)
      throw new ConflictError('Wöchentliche Zahlungen brauchen ein Startdatum.');
    if (changedEnd && payment.endDate !== null) {
      const lifecycle = readPaymentLifecycles(tx, [id]).get(id);
      if (lifecycle?.endedFrom !== addDays(payment.endDate, 1))
        throw new ConflictError(
          'Der neue Endtermin ist nicht eindeutig belegt. Die Änderung wurde nicht gespeichert.',
        );
      replanPayment(tx, payment, today, grouped, lifecycle, true);
    } else replanPayment(tx, payment, today, grouped);
    return { payment, groupId: grouped.groupId };
  });
}

/** Soft-delete a payment; its future open occurrences go with it, history stays. */
export function deleteExpectedPayment(
  db: Executor,
  id: string,
  ctx: AuditContext,
  today: string,
  reviewToken: string,
): { groupId: string } {
  const grouped = withGroup(ctx);
  runInTransaction(db, (tx) => {
    const lifecycle = readPaymentLifecycles(tx, [id]).get(id);
    assertPaymentReview(lifecycle, reviewToken);
    assertPaymentDeletable(lifecycle);
    softDeleteEntity(tx, expectedPayment, id, grouped);
    const payment = getEntity(tx, expectedPayment, id, { includeDeleted: true })!;
    replanPayment(tx, payment, today, grouped);
  });
  return { groupId: grouped.groupId };
}

/** Forward-only interval; suppressed open rows and the interval share one audited action. */
export function pauseExpectedPayment(
  db: Executor,
  id: string,
  throughDate: string,
  reviewToken: string,
  ctx: AuditContext,
  today: string,
): { groupId: string } {
  if (!isPaymentLifecycleDay(today) || !isPaymentLifecycleDay(throughDate) || throughDate < today)
    throw new ConflictError('Die Pause braucht ein gültiges Enddatum ab heute.');
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    const payment = livePayment(tx, id);
    const before = readPaymentLifecycles(tx, [id]).get(id);
    assertPaymentReview(before, reviewToken);
    if (before?.pauses.some((p) => p.fromDate <= throughDate && p.throughDate >= today))
      throw new ConflictError('Für diesen Zeitraum besteht bereits eine Pause.');
    insertTracked(
      tx,
      expectedPaymentPause,
      { id: randomUUID(), expectedPaymentId: id, fromDate: today, throughDate },
      grouped,
    );
    const lifecycle = readPaymentLifecycles(tx, [id]).get(id);
    assertPaymentPauseRanges(lifecycle);
    replanPayment(tx, payment, today, grouped, lifecycle, true);
    return { groupId: grouped.groupId };
  });
}

/** Existing endDate stays inclusive; the explicit action names the first excluded day. */
export function endExpectedPayment(
  db: Executor,
  id: string,
  fromDate: string,
  reviewToken: string,
  ctx: AuditContext,
  today: string,
): { groupId: string } {
  if (!isPaymentLifecycleDay(today) || !isPaymentLifecycleDay(fromDate) || fromDate < today)
    throw new ConflictError(
      'Beenden ist nur ab heute möglich. Vergangene Termine bleiben erhalten.',
    );
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    const current = livePayment(tx, id);
    assertPaymentReview(readPaymentLifecycles(tx, [id]).get(id), reviewToken);
    const endDate = addDays(fromDate, -1);
    if (current.endDate === endDate)
      throw new ConflictError('Diese Zahlung ist bereits ab diesem Datum beendet.');
    const payment = updateEntity(tx, expectedPayment, id, { endDate }, grouped);
    const lifecycle = readPaymentLifecycles(tx, [id]).get(id);
    if (lifecycle?.endedFrom !== fromDate)
      throw new ConflictError(
        'Der neue Endtermin ist nicht eindeutig belegt. Die Änderung wurde nicht gespeichert.',
      );
    replanPayment(tx, payment, today, grouped, lifecycle, true);
    return { groupId: grouped.groupId };
  });
}

/** Bring a deleted payment back and plan its occurrences again. */
export function restoreExpectedPayment(
  db: Executor,
  id: string,
  ctx: AuditContext,
  today: string,
): { payment: Payment; groupId: string } {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    const payment = restoreEntity(tx, expectedPayment, id, grouped);
    checkTransferTarget(tx, payment);
    replanPayment(tx, payment, today, grouped);
    return { payment, groupId: grouped.groupId };
  });
}

/**
 * A price change: a new version from a day. Old versions are never edited (a trigger enforces
 * it). Future `expected` occurrences are re-planned with the new amount, in the same audit group.
 */
export function addExpectedVersion(
  db: Executor,
  paymentId: string,
  input: VersionInput,
  ctx: AuditContext,
  today: string,
): { version: Version; groupId: string } {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    const payment = livePayment(tx, paymentId);
    const version = insertVersion(tx, paymentId, input, grouped);
    checkTransferTarget(tx, payment);
    replanPayment(tx, payment, today, grouped);
    return { version, groupId: grouped.groupId };
  });
}

/** Live versions of a payment, oldest first. */
export function listExpectedVersions(db: Executor, paymentId: string): Version[] {
  livePayment(db, paymentId);
  return liveVersions(db, paymentId);
}

export interface ExpectedPaymentListing extends Payment {
  /** The version in force today, else the next one; null without versions. */
  version: Pick<Version, 'id' | 'validFrom' | 'amountCents' | 'amountMaxCents' | 'currency'> | null;
  /** Signed amount of the version (outflow negative). */
  amountCents: number | null;
  /** The amount should come from a card statement, but none is confirmed: the fixed one holds. */
  statementMissing: boolean;
  nextDueDate: string | null;
  monthlyEquivalentCents: number | null;
  yearlyEquivalentCents: number | null;
  lifecycle: {
    pauses: Array<{ fromDate: string; throughDate: string }>;
    endedFrom: string | null;
    endEvidence: 'none' | 'proven' | 'unavailable';
    deletion: 'neverAssigned' | 'everAssigned' | 'unavailable';
    reviewToken: string | null;
  };
}

/** Payments with current version, next due date and monthly and yearly equivalents. */
export function listExpectedPayments(
  db: Executor,
  today: string,
  options: { includeDeleted?: boolean } = {},
): ExpectedPaymentListing[] {
  return runInTransaction(db, (tx) => listExpectedPaymentsInSnapshot(tx, today, options));
}
function listExpectedPaymentsInSnapshot(
  db: Executor,
  today: string,
  options: { includeDeleted?: boolean },
): ExpectedPaymentListing[] {
  const payments = db
    .select()
    .from(expectedPayment)
    .where(options.includeDeleted ? undefined : isNull(expectedPayment.deletedAt))
    .orderBy(asc(expectedPayment.name), asc(expectedPayment.id))
    .all();
  const versions = versionsByPayment(db);
  const lifecycle = readPaymentLifecycles(
    db,
    payments.map((p) => p.id),
  );
  const horizon = lastDayOfMonth(addMonths(monthOf(today), 13));
  return payments.map((p) => {
    const list = versions.get(p.id) ?? [];
    const current = versionOn(list, today) ?? list[0] ?? null;
    const sign = p.kind === 'outflow' ? -1 : 1;
    const signed = current ? sign * current.amountCents : null;
    const state = lifecycle.get(p.id)!;
    const next = occurrences(
      schedulePayment(p, state),
      list.map(scheduleVersion),
      today,
      horizon,
    )[0];
    return {
      ...p,
      version: current && {
        id: current.id,
        validFrom: current.validFrom,
        amountCents: current.amountCents,
        amountMaxCents: current.amountMaxCents,
        currency: current.currency,
      },
      amountCents: signed,
      statementMissing: p.amountSource === 'statement' && !latestCardStatement(db, p),
      nextDueDate: next?.dueDate ?? null,
      monthlyEquivalentCents:
        signed === null
          ? null
          : monthlyEquivalent(p.rhythm, signed, p.intervalWeeks, p.intervalMonths),
      yearlyEquivalentCents:
        signed === null
          ? null
          : yearlyEquivalent(p.rhythm, signed, p.intervalWeeks, p.intervalMonths),
      lifecycle: {
        pauses: state.pauses,
        endedFrom: state.endedFrom,
        endEvidence: state.endEvidence,
        deletion: state.deletion,
        reviewToken: state.reviewToken,
      },
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------------------------

const CHUNK = 400;
const chunks = <T>(list: T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
};

interface BookingRow {
  id: string;
  accountId: string;
  date: string;
  amountCents: number;
  currency: string;
  originalAmountCents: number | null;
  originalCurrency: string | null;
  facts: BookingFacts;
  payeeId: string | null;
  importKey: string | null;
  bankRawPayee: string | null;
  bankRawText: string | null;
  bankSourceId: string | null;
}

/** The live legs of recorded transfers (booking or split level), by transfer id. */
export function transferLegs(
  db: Executor,
  ids: string[],
): Map<string, { bookingId: string; accountId: string }[]> {
  const legs = new Map<string, { bookingId: string; accountId: string }[]>(
    ids.map((id) => [id, []]),
  );
  for (const part of chunks(ids)) {
    const whole = db
      .select({ id: booking.transferId, bookingId: booking.id, accountId: booking.accountId })
      .from(booking)
      .where(and(isNull(booking.deletedAt), inArray(booking.transferId, part)))
      .all();
    const split = db
      .select({ id: bookingSplit.transferId, bookingId: booking.id, accountId: booking.accountId })
      .from(bookingSplit)
      .innerJoin(booking, eq(booking.id, bookingSplit.bookingId))
      .where(and(isNull(booking.deletedAt), inArray(bookingSplit.transferId, part)))
      .all();
    for (const { id, bookingId, accountId } of [...whole, ...split])
      legs.get(id!)!.push({ bookingId, accountId });
  }
  return legs;
}

/** Live bookings on the given accounts between two days, with payee contact, categories, income types. */
function loadBookings(tx: Executor, accountIds: string[], from: string, to: string): BookingRow[] {
  if (accountIds.length === 0) return [];
  return loadBookingRows(
    tx,
    and(inArray(booking.accountId, accountIds), gte(booking.date, from), lte(booking.date, to)),
  );
}

function loadBookingRows(tx: Executor, where: SQL | undefined): BookingRow[] {
  const rows = tx
    .select({
      id: booking.id,
      accountId: booking.accountId,
      date: booking.date,
      amountCents: booking.amountCents,
      currency: booking.currency,
      originalAmountCents: booking.originalAmountCents,
      originalCurrency: booking.originalCurrency,
      payeeId: booking.payeeId,
      payeeContactId: payee.contactId,
      importKey: booking.importKey,
      bankRawPayee: booking.bankRawPayee,
      bankRawText: booking.bankRawText,
      bankSourceId: booking.bankSourceId,
      transferId: booking.transferId,
    })
    .from(booking)
    .leftJoin(payee, eq(payee.id, booking.payeeId))
    .where(and(isNull(booking.deletedAt), where))
    .all();
  const cats = new Map<string, string[]>();
  const incomes = new Map<string, string[]>();
  const transferIds = new Map<string, Set<string>>();
  const addTransfer = (bookingId: string, id: string) =>
    transferIds.set(bookingId, (transferIds.get(bookingId) ?? new Set()).add(id));
  for (const r of rows) if (r.transferId) addTransfer(r.id, r.transferId);
  for (const ids of chunks(rows.map((r) => r.id))) {
    const splits = tx
      .select({
        bookingId: bookingSplit.bookingId,
        categoryId: bookingSplit.categoryId,
        incomeTypeId: bookingSplit.incomeTypeId,
        transferId: bookingSplit.transferId,
      })
      .from(bookingSplit)
      .where(inArray(bookingSplit.bookingId, ids))
      .all();
    for (const s of splits) {
      if (s.transferId) addTransfer(s.bookingId, s.transferId);
      if (s.categoryId) cats.set(s.bookingId, [...(cats.get(s.bookingId) ?? []), s.categoryId]);
      if (s.incomeTypeId)
        incomes.set(s.bookingId, [...(incomes.get(s.bookingId) ?? []), s.incomeTypeId]);
    }
  }
  const legs = transferLegs(tx, [...new Set([...transferIds.values()].flatMap((ids) => [...ids]))]);
  return rows.map((r) => ({
    id: r.id,
    accountId: r.accountId,
    date: r.date,
    amountCents: r.amountCents,
    currency: r.currency,
    originalAmountCents: r.originalAmountCents,
    originalCurrency: r.originalCurrency,
    payeeId: r.payeeId,
    importKey: r.importKey,
    bankRawPayee: r.bankRawPayee,
    bankRawText: r.bankRawText,
    bankSourceId: r.bankSourceId,
    facts: {
      accountId: r.accountId,
      payeeId: r.payeeId,
      payeeContactId: r.payeeContactId,
      categoryIds: cats.get(r.id) ?? [],
      incomeTypeIds: incomes.get(r.id) ?? [],
      transferLeg: transferIds.has(r.id),
      wholeTransfer: r.transferId !== null,
      transferAccountIds: [...(transferIds.get(r.id) ?? [])].flatMap((id) =>
        legs.get(id)!.flatMap((leg) => (leg.bookingId === r.id ? [] : [leg.accountId])),
      ),
    },
  }));
}

/** The occurrence as the matching rules see it (amounts signed, range maximum from the version). */
function plannedOccurrence(
  occ: OccurrenceRow,
  payment: Payment,
  version: Version | undefined,
): Occurrence {
  const sign = payment.kind === 'outflow' ? -1 : 1;
  return {
    dueDate: occ.dueDate,
    amountCents: occ.expectedAmountCents,
    amountMaxCents: version?.amountMaxCents == null ? null : sign * version.amountMaxCents,
    contactShareCents: occ.contactShareCents,
  };
}

const liveClaimedBookings = (tx: Executor): Set<string> =>
  new Set([
    ...statementOwnedBookingIds(tx),
    ...tx
      .select({ bookingId: expectedOccurrence.bookingId })
      .from(expectedOccurrence)
      .innerJoin(booking, eq(booking.id, expectedOccurrence.bookingId))
      .where(
        and(
          isNull(expectedOccurrence.deletedAt),
          isNotNull(expectedOccurrence.bookingId),
          isNull(booking.deletedAt),
        ),
      )
      .all()
      .map((r) => r.bookingId!),
  ]);

/** One recurring debit the system linked on its own; `groupId` undoes exactly this link. */
export interface AutoLink {
  occurrenceId: string;
  bookingId: string;
  groupId: string;
}

export interface MatchSummary {
  received: number;
  deviating: number;
  missed: number;
  /** Proposals opened under Konten › Prüfen by this run (#1102). */
  proposed: number;
  /** Recurring debits linked by this run, each undoable on its own (#1102). */
  links: AutoLink[];
}

/**
 * Match open occurrences (`expected`) to bookings and close the ones whose window has passed
 * (`missed`). A booking fits when it is on the payment's account, has the same sign and its payee
 * (or the payee's contact), category or income type is the payment's; nearest day first, then
 * nearest amount. Fits inside the tolerance are assigned before deviating ones, and a booking
 * belongs to at most one occurrence (enforced in code, see assertBookingUnclaimed). Existing live links only
 * have their amount status refreshed; unlinked or manually missed occurrences are left alone.
 *
 * Recurring debits (kind `outflow`, #1102) are stricter: only an unambiguous pairing
 * (`settleMatches`) is stored, in an audit group of its own; any other pairing becomes a proposal
 * under Konten › Prüfen. A bank line without a payee is identified by its learned bank alias, and
 * a pairing the owner undid or dismissed is not stored or proposed again. Identified inflows link
 * as before. A booking nobody classified yet (raw bank text) is proposed at the exact amount and
 * linked on its own only when an earlier link of the payment proves its counterparty (#1499).
 * `autoOnly` limits a bank-sync run to debits: income, existing links and the closing of overdue
 * dates remain untouched. `accountIds` limits a run to the payments of these accounts.
 */
/** How far back a date the matching run closed as missed is checked again for a late booking. */
export const MISSED_RECHECK_DAYS = 62;

/** Occurrences whose latest change to "missed" was not the system's (the owner decided). */
function ownerMarkedMissed(tx: Executor, ids: string[]): Set<string> {
  if (ids.length === 0) return new Set();
  const rows = tx
    .select({
      id: auditLog.entityId,
      actor: auditLog.actor,
      before: auditLog.beforeJson,
      after: auditLog.afterJson,
    })
    .from(auditLog)
    .where(and(eq(auditLog.entityType, 'expected_occurrence'), inArray(auditLog.entityId, ids)))
    .orderBy(asc(auditLog.ts), asc(auditLog.id))
    .all();
  const last = new Map<string, string>();
  const missed = (json: string | null) => !!json?.includes('"status":"missed"');
  for (const r of rows) if (missed(r.after) && !missed(r.before)) last.set(r.id, r.actor);
  return new Set(ids.filter((id) => (last.get(id) ?? SYSTEM_ACTOR.actor) !== SYSTEM_ACTOR.actor));
}

/** What earlier links of a payment prove about its counterparty (the owner's links teach, #1499). */
interface LinkEvidence {
  payees: Set<string>;
  /** Stable bank keys (`counterpartyKey`): no amount, date, card number or place. */
  keys: Set<string>;
  targets: Set<string>;
  /** The same facts of the latest linked date only. */
  last: BookingRow;
}

const bankKeyOf = (b: { bankRawPayee: string | null; bankRawText: string | null }): string => {
  const key = counterpartyKey(b.bankRawPayee || b.bankRawText || '');
  return looseKeyUsable(key) ? key : '';
};

function linkEvidence(tx: Executor, paymentIds: string[]): Map<string, LinkEvidence> {
  const links = chunks(paymentIds).flatMap((ids) =>
    tx
      .select({
        paymentId: expectedOccurrence.expectedPaymentId,
        bookingId: expectedOccurrence.bookingId,
      })
      .from(expectedOccurrence)
      .where(
        and(
          inArray(expectedOccurrence.expectedPaymentId, ids),
          isNull(expectedOccurrence.deletedAt),
          isNotNull(expectedOccurrence.bookingId),
        ),
      )
      .orderBy(asc(expectedOccurrence.dueDate))
      .all(),
  );
  const bookings = new Map(
    chunks([...new Set(links.map((l) => l.bookingId!))])
      .flatMap((ids) => loadBookingRows(tx, inArray(booking.id, ids)))
      .map((b) => [b.id, b]),
  );
  const result = new Map<string, LinkEvidence>();
  for (const link of links) {
    const b = bookings.get(link.bookingId!);
    if (!b) continue;
    const seen = result.get(link.paymentId) ?? {
      payees: new Set<string>(),
      keys: new Set<string>(),
      targets: new Set<string>(),
      last: b,
    };
    seen.last = b;
    if (b.payeeId) seen.payees.add(b.payeeId);
    if (bankKeyOf(b)) seen.keys.add(bankKeyOf(b));
    for (const id of b.facts.transferAccountIds ?? []) seen.targets.add(id);
    result.set(link.paymentId, seen);
  }
  return result;
}

const provenBy = (evidence: LinkEvidence | undefined, b: BookingRow): boolean =>
  !!evidence &&
  (b.facts.transferLeg
    ? (b.facts.transferAccountIds ?? []).some((id) => evidence.targets.has(id))
    : evidence.keys.has(bankKeyOf(b)) || (b.payeeId !== null && evidence.payees.has(b.payeeId)));

export function matchOccurrences(
  db: Executor,
  today: string,
  ctx: AuditContext = SYSTEM_ACTOR,
  options: {
    autoOnly?: boolean;
    accountIds?: readonly string[];
    /** Undo group of a booking just written: its link belongs to it and is undone with it. */
    groupOfBooking?: ReadonlyMap<string, string>;
  } = {},
): MatchSummary {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    const summary: MatchSummary = { received: 0, deviating: 0, missed: 0, proposed: 0, links: [] };
    // A write of one account has already refreshed its own links.
    if (!options.autoOnly && !options.accountIds) {
      for (const { id, patch } of expectedLinkPatches(tx))
        updateTracked(tx, expectedOccurrence, [id], patch, grouped);
    }
    // The card's bookings or statement changed: the amount of the next settlement follows first.
    for (const payment of tx
      .select()
      .from(expectedPayment)
      .where(
        and(
          isNull(expectedPayment.deletedAt),
          ne(expectedPayment.amountSource, 'fixed'),
          options.accountIds
            ? or(
                inArray(expectedPayment.accountId, [...options.accountIds]),
                inArray(expectedPayment.targetAccountId, [...options.accountIds]),
              )
            : undefined,
        ),
      )
      .all())
      replanPayment(tx, payment, today, grouped);
    const openCandidates = tx
      .select({ occ: expectedOccurrence, payment: expectedPayment })
      .from(expectedOccurrence)
      .innerJoin(expectedPayment, eq(expectedPayment.id, expectedOccurrence.expectedPaymentId))
      .where(
        and(
          isNull(expectedOccurrence.deletedAt),
          isNull(expectedPayment.deletedAt),
          or(
            eq(expectedOccurrence.status, 'expected'),
            and(
              eq(expectedOccurrence.status, 'missed'),
              isNull(expectedOccurrence.bookingId),
              gte(expectedOccurrence.dueDate, addDays(today, -MISSED_RECHECK_DAYS)),
            ),
          ),
          options.accountIds
            ? inArray(expectedPayment.accountId, [...options.accountIds])
            : undefined,
          options.autoOnly ? eq(expectedPayment.kind, 'outflow') : undefined,
          options.autoOnly ? isNull(expectedOccurrence.bookingId) : undefined,
        ),
      )
      .all()
      .filter((r) => addDays(r.occ.dueDate, -r.payment.dateWindowDays) <= today);
    // A late booking (bank sync) may still settle a date the run itself closed; a date the owner
    // marked "ausgefallen" stays as decided.
    const ownerMissed = ownerMarkedMissed(
      tx,
      openCandidates.filter((r) => r.occ.status === 'missed').map((r) => r.occ.id),
    );
    const recheck = openCandidates.filter((r) => !ownerMissed.has(r.occ.id));
    const lifecycle = readPaymentLifecycles(
      tx,
      recheck.map((r) => r.payment.id),
    );
    const open = recheck.filter((r) => !paymentOpenSuppressed(lifecycle.get(r.payment.id), r.occ));
    if (open.length === 0) {
      closeStaleLinkProposals(tx, liveClaimedBookings(tx), grouped);
      return summary;
    }

    const versions = versionsByPayment(tx, [...new Set(open.map((r) => r.payment.id))]);
    const accountIds = [
      ...new Set(open.map((r) => r.payment.accountId).filter((a): a is string => a !== null)),
    ];
    const dues = open.map((r) => r.occ.dueDate).sort();
    const bookings = loadBookings(tx, accountIds, addDays(dues[0]!, -31), addDays(today, 62));
    const debits = open.some((r) => r.payment.kind === 'outflow');
    const rejected = rejectedLinkPairs(
      tx,
      open.map((r) => r.occ.id),
    );
    const rejectedBookings = new Set([
      ...rejectedBookingIds(rejected),
      ...previouslyLinkedBookingIds(
        tx,
        bookings.map((b) => b.id),
      ),
    ]);
    const rejectedOccurrences = rejectedOccurrenceIds(rejected);
    const bookingById = new Map(bookings.map((b) => [b.id, b]));
    /** Automatic debit links require a matching payee, contact or learned bank alias. */
    const sameCounterparty = (payment: Payment, bookingId: string) => {
      const facts = bookingById.get(bookingId);
      if (!facts || payment.accountId === null) return false;
      const known = { ...facts.facts, ...bankPayees.get(bookingId) };
      // A recurring transfer has no payee: its own transfer leg (the plan's category, if it names
      // one) is the counterparty. Ambiguity and amount doubts still go to the owner (#516).
      const transferFit =
        facts.facts.transferLeg === true &&
        payment.payeeId === null &&
        payment.contactId === null &&
        payment.incomeTypeId === null &&
        (payment.categoryId === null || facts.facts.categoryIds.includes(payment.categoryId));
      return (
        transferFit ||
        // Only a transfer into the planned account fits such a payment at all.
        payment.targetAccountId !== null ||
        (payment.payeeId !== null && known.payeeId === payment.payeeId) ||
        (payment.contactId !== null && known.payeeContactId === payment.contactId)
      );
    };
    const claimed = liveClaimedBookings(tx);
    // Reading a raw bank text costs the whole alias list: only for bookings a date could take.
    const inReach = bookings.filter(
      (b) =>
        b.payeeId === null &&
        !claimed.has(b.id) &&
        open.some(
          ({ occ, payment }) =>
            payment.accountId === b.accountId &&
            Math.abs(daysBetween(occ.dueDate, b.date)) <= payment.dateWindowDays,
        ),
    );
    const bankPayees = debits ? bankPayeeFacts(tx, inReach) : new Map<string, never>();
    const debitFacts = (b: BookingRow): BookingFacts => ({ ...b.facts, ...bankPayees.get(b.id) });

    const inputOf = (
      { occ, payment }: (typeof open)[number],
      fits: typeof candidateFits,
      rejectable: boolean,
    ): AssignInput => {
      const version = versionOn(versions.get(payment.id) ?? [], occ.dueDate);
      const currency = version?.currency ?? 'EUR';
      const debit = payment.kind === 'outflow';
      const occurrence = plannedOccurrence(occ, payment, version);
      // Several unrelated debits move money between the same two accounts, so a transfer has only
      // its amount to be told by: one more than a quarter off is another payment, not a change.
      const near = (amountCents: number) => {
        const gap = amountGap(occurrence, amountCents);
        return (
          !debit ||
          payment.targetAccountId === null ||
          payment.amountSource !== 'fixed' ||
          gap <= payment.amountToleranceCents ||
          gap * 4 <= Math.abs(occurrence.amountCents)
        );
      };
      const candidates: MatchCandidate[] = bookings
        .filter(
          (b) =>
            fits(payment, debit ? debitFacts(b) : b.facts) &&
            !(rejectable && isRejectedPair(rejected, occ.id, b.id)),
        )
        .map((b) => ({ id: b.id, date: b.date, amountCents: bookedAmountIn(b, currency) }))
        .filter((c) => near(c.amountCents));
      return {
        key: occ.id,
        group: payment.id,
        status: occ.status,
        occurrence,
        candidates,
        toleranceCents: payment.amountToleranceCents,
        windowDays: payment.dateWindowDays,
      };
    };

    const inputs = open.map((row) => inputOf(row, candidateFits, row.payment.kind === 'outflow'));
    const matches = settleMatches(inputs, claimed);
    // Second look for dates nothing identified settles: a booking that nothing contradicts, at the
    // exact amount. It is linked only when an earlier link of the payment proves its counterparty.
    const settled = (row: (typeof open)[number]) => {
      const match = matches.get(row.occ.id);
      return !!match && (row.payment.kind === 'inflow' || match.status === 'received');
    };
    const unsettled = open.filter((row) => !settled(row));
    const evidence = linkEvidence(tx, [...new Set(open.map((row) => row.payment.id))]);
    const possible = unsettled.flatMap((row) => {
      const input = inputOf(row, candidatePossible, true);
      const candidates = input.candidates.filter(
        (c) => amountGap(input.occurrence, c.amountCents) <= input.toleranceCents,
      );
      return candidates.length > 0 ? [{ ...input, candidates }] : [];
    });
    const taken = new Set([
      ...claimed,
      ...open.flatMap((row) => (settled(row) ? [matches.get(row.occ.id)!.candidate.id] : [])),
    ]);
    const proposals = new Set<string>();
    for (const [key, match] of settleMatches(possible, taken)) {
      matches.set(key, match);
      proposals.add(key);
    }
    const inputByKey = new Map([...inputs, ...possible].map((input) => [input.key, input]));
    /** Several bookings fit (#516): propose the one that looks like the last confirmed one. */
    const lastConfirmed = (occ: OccurrenceRow, payment: Payment, match: SettledMatch) => {
      const last = evidence.get(payment.id)?.last;
      if (match.doubt !== 'several' || !last) return match.candidate;
      const like: LinkEvidence = {
        payees: new Set(last.payeeId ? [last.payeeId] : []),
        keys: new Set([bankKeyOf(last)].filter((key) => key !== '')),
        targets: new Set(last.facts.transferAccountIds),
        last,
      };
      const input = inputByKey.get(occ.id)!;
      const fits = input.candidates.filter(
        (c) =>
          !taken.has(c.id) &&
          matchOccurrence(input.occurrence, [c], input.toleranceCents, input.windowDays)?.status ===
            'received' &&
          provenBy(like, bookingById.get(c.id)!),
      );
      return fits.some((c) => c.id === match.candidate.id)
        ? match.candidate
        : (fits[0] ?? match.candidate);
    };

    for (const { occ, payment } of open) {
      const match = matches.get(occ.id);
      const debit = payment.kind === 'outflow';
      const known =
        !!match &&
        ((!proposals.has(occ.id) && sameCounterparty(payment, match.candidate.id)) ||
          provenBy(evidence.get(payment.id), bookingById.get(match.candidate.id)!));
      const needsOwner =
        (debit || proposals.has(occ.id)) &&
        !!match &&
        (match.doubt !== null ||
          rejectedBookings.has(match.candidate.id) ||
          rejectedOccurrences.has(occ.id) ||
          !known);
      if (match && !needsOwner) {
        // A recurring debit is one decision of its own: undoing it must not touch other links.
        const groupId = options.groupOfBooking?.get(match.candidate.id);
        const linkCtx =
          groupId !== undefined
            ? { ...grouped, groupId }
            : debit
              ? withGroup({ actor: grouped.actor })
              : grouped;
        updateTracked(
          tx,
          expectedOccurrence,
          [occ.id],
          { status: match.status, bookingId: match.candidate.id },
          linkCtx,
        );
        if (debit) {
          // In the run's group, not the link's: undoing the link must not reopen the proposal.
          resolveLinkProposals(
            tx,
            { occurrenceId: occ.id, bookingId: match.candidate.id },
            RESOLUTION_AUTO,
            grouped,
          );
          summary.links.push({
            occurrenceId: occ.id,
            bookingId: match.candidate.id,
            groupId: linkCtx.groupId,
          });
        }
        summary[match.status]++;
        continue;
      }
      if (match) {
        const version = versionOn(versions.get(payment.id) ?? [], occ.dueDate);
        const proposal = ensureLinkProposal(
          tx,
          {
            occurrence: occ,
            payment,
            currency: version?.currency ?? 'EUR',
            booking: lastConfirmed(occ, payment, match),
            reason:
              match.doubt === 'amount'
                ? 'Betrag außerhalb der Toleranz'
                : match.doubt === 'several'
                  ? 'mehrere Zuordnungen möglich'
                  : rejectedBookings.has(match.candidate.id) || rejectedOccurrences.has(occ.id)
                    ? 'früher abgelehnt'
                    : !known
                      ? 'Empfänger nicht bestätigt'
                      : 'bitte bestätigen',
          },
          grouped,
        );
        if (proposal.created) summary.proposed++;
      }
      // The window closes as before; an open proposal stays confirmable for a missed occurrence.
      // (#1376: keeping such dates "expected" would count them as open bills in Heute.)
      if (
        !options.autoOnly &&
        occ.status !== 'missed' &&
        today > addDays(occ.dueDate, payment.dateWindowDays)
      ) {
        // Always recorded as the system's decision, so a later run may still settle it.
        updateTracked(
          tx,
          expectedOccurrence,
          [occ.id],
          { status: 'missed' },
          { ...grouped, actor: SYSTEM_ACTOR.actor },
        );
        summary.missed++;
      }
    }
    closeStaleLinkProposals(tx, liveClaimedBookings(tx), grouped);
    return summary;
  });
}

// ---------------------------------------------------------------------------------------------
// Manual link, unlink, missed
// ---------------------------------------------------------------------------------------------

function liveOccurrence(tx: Executor, id: string): { occ: OccurrenceRow; payment: Payment } {
  const row = tx
    .select({ occ: expectedOccurrence, payment: expectedPayment })
    .from(expectedOccurrence)
    .innerJoin(expectedPayment, eq(expectedPayment.id, expectedOccurrence.expectedPaymentId))
    .where(
      and(
        eq(expectedOccurrence.id, id),
        isNull(expectedOccurrence.deletedAt),
        isNull(expectedPayment.deletedAt),
      ),
    )
    .get();
  if (!row) throw new EntityNotFoundError('expected_occurrence', id);
  return row;
}

/**
 * Link a booking to an occurrence by hand (any date, any fit). The status follows the amount:
 * `received` inside the range plus tolerance, else `deviating`. A booking can belong to one
 * occurrence only; a previous link of this occurrence is replaced.
 */
export function linkOccurrence(
  db: Executor,
  occurrenceId: string,
  bookingId: string,
  ctx: AuditContext,
): { occurrence: OccurrenceRow; groupId: string } {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    const { occ, payment } = liveOccurrence(tx, occurrenceId);
    assertStatementExpectedLink(tx, bookingId, payment.id, occ.dueDate);
    const b = tx
      .select()
      .from(booking)
      .where(and(eq(booking.id, bookingId), isNull(booking.deletedAt)))
      .get();
    if (!b) throw new EntityNotFoundError('booking', bookingId);
    assertBookingUnclaimed(tx, bookingId, occurrenceId);
    const status = expectedLinkedStatus(tx, occ, payment, b);
    updateTracked(tx, expectedOccurrence, [occurrenceId], { status, bookingId }, grouped);
    // The owner decided: proposals of this occurrence and this booking close in the same step.
    resolveLinkProposals(tx, { occurrenceId, bookingId }, RESOLUTION_LINKED, grouped);
    // The link itself teaches the payment (`linkEvidence`); its payee learns the bank text as well,
    // so the next line of this counterparty arrives with it.
    const key = bankKeyOf(b);
    const teaches =
      payment.payeeId !== null &&
      b.payeeId === null &&
      b.transferId === null &&
      getEntity(tx, payee, payment.payeeId)?.systemKind === null;
    if (teaches && key && b.bankSourceId)
      learnBankPayee(tx, b.bankSourceId, key, payment.payeeId!, grouped);
    return { occurrence: liveOccurrence(tx, occurrenceId).occ, groupId: grouped.groupId };
  });
}

/**
 * Remove the link of an occurrence. It becomes `missed` (ausgefallen) and the automatic matching
 * leaves it alone, so the same booking is not linked again; link a booking by hand to reopen it.
 */
export function unlinkOccurrence(
  db: Executor,
  occurrenceId: string,
  ctx: AuditContext,
  today?: string,
): { occurrence: OccurrenceRow; groupId: string } {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    const { occ, payment } = liveOccurrence(tx, occurrenceId);
    if (occ.bookingId === null) throw new ConflictError('This occurrence has no booking to unlink');
    const bookingId = occ.bookingId;
    updateTracked(
      tx,
      expectedOccurrence,
      [occurrenceId],
      {
        // A due date still ahead cannot have been missed (#1376).
        status:
          today !== undefined && addDays(occ.dueDate, payment.dateWindowDays) >= today
            ? 'expected'
            : 'missed',
        bookingId: null,
      },
      grouped,
    );
    // Siblings of a multi-linked booking keep their own share and get a fresh status (#1336).
    for (const { id, patch } of expectedLinkPatches(tx, [bookingId]))
      updateTracked(tx, expectedOccurrence, [id], patch, grouped);
    return { occurrence: liveOccurrence(tx, occurrenceId).occ, groupId: grouped.groupId };
  });
}

/**
 * Take one occurrence out of the plan ("gestrichen"): the forecast, Heute and the reports leave it
 * out, the rule and the other occurrences stay, and no booking is matched to it. A deliberate plan
 * change (unpaid leave, a gap in income), not a warning like `missed`. Works for an occurrence that
 * was not materialised yet: the row is created. `dueDate` must be a real occurrence of the rule
 * inside the materialisation window (`occurrenceHorizon`), else a `RangeError`. An occurrence
 * linked to a booking cannot be skipped (`ConflictError`). Skipping twice changes nothing.
 */
export function skipOccurrence(
  db: Executor,
  paymentId: string,
  dueDate: string,
  ctx: AuditContext,
  today: string,
): { occurrence: OccurrenceRow; groupId: string } {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    const payment = livePayment(tx, paymentId);
    const { from, to } = occurrenceHorizon(today);
    const lifecycle = readPaymentLifecycles(tx, [paymentId]).get(paymentId);
    // A moved occurrence (#1360) may be addressed by its chosen day; its rule date decides.
    const moved = tx
      .select()
      .from(expectedOccurrence)
      .where(
        and(
          eq(expectedOccurrence.expectedPaymentId, paymentId),
          eq(expectedOccurrence.dueDate, dueDate),
          isNotNull(expectedOccurrence.plannedDueDate),
        ),
      )
      .get();
    const ruleDate = moved?.plannedDueDate ?? dueDate;
    const planned =
      /^\d{4}-\d{2}-\d{2}$/.test(ruleDate) && ruleDate >= from && ruleDate <= to
        ? occurrences(
            schedulePayment(payment, lifecycle),
            liveVersions(tx, paymentId).map(scheduleVersion),
            ruleDate,
            ruleDate,
          )[0]
        : undefined;
    if (!planned)
      throw new RangeError(
        `${dueDate} is not a planned occurrence of this payment (${from}..${to})`,
      );
    const row =
      moved ??
      tx
        .select()
        .from(expectedOccurrence)
        .where(
          and(
            eq(expectedOccurrence.expectedPaymentId, paymentId),
            or(
              eq(expectedOccurrence.plannedDueDate, ruleDate),
              and(
                eq(expectedOccurrence.dueDate, ruleDate),
                isNull(expectedOccurrence.plannedDueDate),
              ),
            ),
          ),
        )
        .get();
    let id = row?.id;
    if (!row) {
      id = randomUUID();
      insertTracked(
        tx,
        expectedOccurrence,
        {
          id,
          expectedPaymentId: paymentId,
          dueDate,
          expectedAmountCents: planned.amountCents,
          contactShareCents: planned.contactShareCents,
          status: 'skipped',
        },
        grouped,
      );
    } else if (row.deletedAt !== null) {
      const generated = row.status === 'expected' && lifecycle?.revivableOccurrenceIds.has(row.id);
      const repeatedSkip =
        row.status === 'skipped' && lifecycle?.revivableSkippedOccurrenceIds.has(row.id);
      if (row.dueDate < today || row.bookingId !== null || (!generated && !repeatedSkip))
        throw new ConflictError(
          'Dieser entfernte Termin hat einen erhaltenen Verlauf. Bitte die ursprüngliche Aktion verwenden; er wird nicht neu angelegt.',
        );
      updateTracked(
        tx,
        expectedOccurrence,
        [row.id],
        {
          deletedAt: null,
          status: 'skipped',
          bookingId: null,
          expectedAmountCents: repeatedSkip ? row.expectedAmountCents : planned.amountCents,
          contactShareCents: repeatedSkip ? row.contactShareCents : planned.contactShareCents,
        },
        grouped,
        'restore',
      );
    } else if (row.bookingId !== null) {
      throw new ConflictError('This occurrence is linked to a booking; unlink it first');
    } else if (row.status !== 'skipped') {
      updateTracked(tx, expectedOccurrence, [row.id], { status: 'skipped' }, grouped);
    }
    return { occurrence: liveOccurrence(tx, id!).occ, groupId: grouped.groupId };
  });
}

/**
 * Bring a skipped occurrence back into the plan: it is `expected` again (the matching then treats
 * it like any other) and its amount is re-planned from the current versions. A row that exists
 * only because it was skipped is not removed: within the window `refreshOccurrences` creates the
 * same row anyway. Anything but a skipped occurrence is a `ConflictError`.
 */
export function unskipOccurrence(
  db: Executor,
  occurrenceId: string,
  ctx: AuditContext,
  today: string,
): { occurrence: OccurrenceRow; groupId: string } {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    const { occ, payment } = liveOccurrence(tx, occurrenceId);
    if (occ.status !== 'skipped') throw new ConflictError('This occurrence is not skipped');
    if (paymentDateSuppressed(readPaymentLifecycles(tx, [payment.id]).get(payment.id), occ.dueDate))
      throw new ConflictError(
        'Dieser Termin ist pausiert oder beendet. Bitte zuerst die Zahlungsaktion rückgängig machen.',
      );
    updateTracked(tx, expectedOccurrence, [occurrenceId], { status: 'expected' }, grouped);
    replanPayment(tx, payment, today, grouped);
    const after = tx
      .select()
      .from(expectedOccurrence)
      .where(eq(expectedOccurrence.id, occurrenceId))
      .get()!;
    return { occurrence: after, groupId: grouped.groupId };
  });
}

/**
 * Move one open occurrence to another day (#1360): `due_date` becomes the chosen day and the rule
 * date is kept in `planned_due_date`, so re-planning neither recreates nor removes it; forecast,
 * Heute and matching follow the new day. Moving back to the rule date clears the marker. Only an
 * `expected`, unlinked occurrence can move, never into the past or onto a day that already holds
 * another occurrence of the same payment (`ConflictError`).
 */
export function moveOccurrence(
  db: Executor,
  occurrenceId: string,
  date: string,
  ctx: AuditContext,
  today: string,
): { occurrence: OccurrenceRow; groupId: string } {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    const { occ, payment } = liveOccurrence(tx, occurrenceId);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < today)
      throw new RangeError('Wähle heute oder einen späteren Tag.');
    if (occ.bookingId !== null || occ.status !== 'expected')
      throw new ConflictError('Nur offene Termine ohne Buchung lassen sich verschieben.');
    if (date === occ.dueDate) return { occurrence: occ, groupId: grouped.groupId };
    const taken = tx
      .select({ id: expectedOccurrence.id })
      .from(expectedOccurrence)
      .where(
        and(
          eq(expectedOccurrence.expectedPaymentId, payment.id),
          ne(expectedOccurrence.id, occ.id),
          or(eq(expectedOccurrence.dueDate, date), eq(expectedOccurrence.plannedDueDate, date)),
        ),
      )
      .get();
    if (taken) throw new ConflictError('An diesem Tag gibt es schon einen Termin dieser Zahlung.');
    const ruleDate = occ.plannedDueDate ?? occ.dueDate;
    updateTracked(
      tx,
      expectedOccurrence,
      [occ.id],
      { dueDate: date, plannedDueDate: date === ruleDate ? null : ruleDate },
      grouped,
    );
    return { occurrence: liveOccurrence(tx, occ.id).occ, groupId: grouped.groupId };
  });
}

/** Mark an open occurrence as not happening ("ausgefallen"). Unlink a linked one first. */
export function markOccurrenceMissed(
  db: Executor,
  occurrenceId: string,
  ctx: AuditContext,
): { occurrence: OccurrenceRow; groupId: string } {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    const { occ } = liveOccurrence(tx, occurrenceId);
    if (occ.bookingId !== null)
      throw new ConflictError('This occurrence is linked to a booking; unlink it first');
    if (occ.status === 'skipped')
      throw new ConflictError('This occurrence is skipped (gestrichen); bring it back first');
    updateTracked(tx, expectedOccurrence, [occurrenceId], { status: 'missed' }, grouped);
    resolveLinkProposals(tx, { occurrenceId }, RESOLUTION_MISSED, grouped);
    return { occurrence: liveOccurrence(tx, occurrenceId).occ, groupId: grouped.groupId };
  });
}

// ---------------------------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------------------------

export interface UpcomingRow {
  occurrenceId: string;
  paymentId: string;
  name: string;
  kind: Payment['kind'];
  dueDate: string;
  status: OccurrenceRow['status'];
  /** Signed, in `currency`. */
  amountCents: number;
  currency: string;
  contactShareCents: number;
  accountId: string | null;
  accountName: string | null;
  /** The own account that receives the money of a planned transfer. */
  targetAccountId: string | null;
  payeeId: string | null;
  payeeName: string | null;
  contactId: string | null;
  contactName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  categoryClass: string | null;
  incomeTypeId: string | null;
  incomeTypeName: string | null;
  bookingId: string | null;
  /** The linked booking's own amount (account currency), signed. */
  bookedAmountCents: number | null;
  /** Only for `deviating` rows: the price change the booking suggests. */
  suggestion: VersionSuggestion | null;
  /** The open task under Prüfen that proposes a booking for this date, `null` without one. */
  proposalId: string | null;
  /** The amount is already booked on the account, only the link is missing (#1456). */
  bookedUnlinked: boolean;
}

/**
 * Occurrences due in `from`..`to` of live payments, with everything a list needs. Skipped
 * (gestrichen) ones only with `includeSkipped`.
 */
interface UpcomingOptions {
  kind?: Payment['kind'];
  includeSkipped?: boolean;
  /** Only payments of these accounts. */
  accountIds?: readonly string[];
}
export function upcoming(
  db: Executor,
  from: string,
  to: string,
  options: UpcomingOptions = {},
): UpcomingRow[] {
  return runInTransaction(db, (tx) => upcomingInSnapshot(tx, from, to, options));
}
function upcomingInSnapshot(
  db: Executor,
  from: string,
  to: string,
  options: UpcomingOptions,
): UpcomingRow[] {
  const rows = db
    .select({
      occ: expectedOccurrence,
      payment: expectedPayment,
      accountName: account.name,
      payeeName: payee.name,
      contactName: contact.name,
      categoryName: category.name,
      categoryClass: category.class,
      incomeTypeName: incomeType.name,
      bookingDate: booking.date,
      bookingAmount: booking.amountCents,
      bookingCurrency: booking.currency,
      bookingOriginalAmount: booking.originalAmountCents,
      bookingOriginalCurrency: booking.originalCurrency,
    })
    .from(expectedOccurrence)
    .innerJoin(expectedPayment, eq(expectedPayment.id, expectedOccurrence.expectedPaymentId))
    .leftJoin(account, eq(account.id, expectedPayment.accountId))
    .leftJoin(payee, eq(payee.id, expectedPayment.payeeId))
    .leftJoin(contact, eq(contact.id, expectedPayment.contactId))
    .leftJoin(category, eq(category.id, expectedPayment.categoryId))
    .leftJoin(incomeType, eq(incomeType.id, expectedPayment.incomeTypeId))
    .leftJoin(booking, and(eq(booking.id, expectedOccurrence.bookingId), isNull(booking.deletedAt)))
    .where(
      and(
        isNull(expectedOccurrence.deletedAt),
        isNull(expectedPayment.deletedAt),
        gte(expectedOccurrence.dueDate, from),
        lte(expectedOccurrence.dueDate, to),
        options.kind ? eq(expectedPayment.kind, options.kind) : undefined,
        options.accountIds
          ? inArray(expectedPayment.accountId, [...options.accountIds])
          : undefined,
        // Skipped (gestrichen) occurrences are out of the plan; only the plan view asks for them.
        options.includeSkipped ? undefined : ne(expectedOccurrence.status, 'skipped'),
      ),
    )
    .orderBy(asc(expectedOccurrence.dueDate), asc(expectedPayment.name), asc(expectedOccurrence.id))
    .all();
  const versions = versionsByPayment(db, [...new Set(rows.map((r) => r.payment.id))]);
  const lifecycle = readPaymentLifecycles(
    db,
    rows.map((r) => r.payment.id),
  );
  const proposals = openLinkProposals(db);
  const booked = unlinkedPayments(db);
  return rows
    .filter(
      (r) =>
        !paymentOpenSuppressed(lifecycle.get(r.payment.id), {
          dueDate: r.occ.dueDate,
          status: r.bookingDate === null && r.occ.bookingId !== null ? 'expected' : r.occ.status,
          bookingId: r.bookingDate === null ? null : r.occ.bookingId,
        }),
    )
    .map((r) => {
      const version = versionOn(versions.get(r.payment.id) ?? [], r.occ.dueDate);
      const currency = version?.currency ?? 'EUR';
      // A mixed contact receipt (#1322) counts only this occurrence's own share.
      const share =
        r.occ.bookingId !== null && r.bookingDate !== null
          ? mixedReceiptShareCents(db, r.occ.bookingId, r.payment, r.occ.id)
          : null;
      let suggestion: VersionSuggestion | null = null;
      if (
        r.occ.status === 'deviating' &&
        r.occ.bookingId !== null &&
        r.bookingDate !== null &&
        // A settlement amount is no price of its own.
        r.payment.amountSource === 'fixed'
      ) {
        const booked =
          share ??
          bookedAmountIn(
            {
              amountCents: r.bookingAmount!,
              currency: r.bookingCurrency!,
              originalAmountCents: r.bookingOriginalAmount,
              originalCurrency: r.bookingOriginalCurrency,
            },
            currency,
          );
        suggestion = versionSuggestion(
          r.payment.id,
          {
            dueDate: r.occ.dueDate,
            amountCents: r.occ.expectedAmountCents,
            amountMaxCents: null,
            contactShareCents: r.occ.contactShareCents,
          },
          { id: r.occ.bookingId, date: r.bookingDate, amountCents: booked },
        );
      }
      return {
        occurrenceId: r.occ.id,
        paymentId: r.payment.id,
        name: r.payment.name,
        kind: r.payment.kind,
        dueDate: r.occ.dueDate,
        status: r.bookingDate === null && r.occ.bookingId !== null ? 'expected' : r.occ.status,
        amountCents: r.occ.expectedAmountCents,
        currency,
        contactShareCents: r.occ.contactShareCents,
        accountId: r.payment.accountId,
        accountName: r.accountName,
        targetAccountId: r.payment.targetAccountId,
        payeeId: r.payment.payeeId,
        payeeName: r.payeeName,
        contactId: r.payment.contactId,
        contactName: r.contactName,
        categoryId: r.payment.categoryId,
        categoryName: r.categoryName,
        categoryClass: r.categoryClass,
        incomeTypeId: r.payment.incomeTypeId,
        incomeTypeName: r.incomeTypeName,
        bookingId: r.bookingDate === null ? null : r.occ.bookingId,
        bookedAmountCents: r.bookingDate === null ? null : (share ?? r.bookingAmount),
        suggestion,
        proposalId: r.occ.bookingId === null ? (proposals.get(r.occ.id) ?? null) : null,
        bookedUnlinked: booked.has(`${r.payment.id}|${r.occ.dueDate}`),
      };
    });
}

export interface MonthIncomeLine {
  paymentId: string;
  occurrenceId: string;
  name: string;
  incomeTypeId: string | null;
  incomeTypeName: string | null;
  dueDate: string;
  status: OccurrenceRow['status'];
  expectedCents: number;
  receivedCents: number;
  /** The linked booking, if any. */
  bookingId: string | null;
}

export interface MonthIncome {
  month: string;
  expectedCents: number;
  receivedCents: number;
  byIncomeType: Array<{
    incomeTypeId: string | null;
    name: string | null;
    expectedCents: number;
    receivedCents: number;
  }>;
  byPayment: MonthIncomeLine[];
}

/**
 * Income of a month: what the expected inflows promise against what arrived, per income type and
 * per expected payment. Every occurrence due in the month counts as expected (also a missed one,
 * which shows as a gap); received is the amount of the linked booking.
 */
export function monthIncome(db: Executor, month: string): MonthIncome {
  const rows = upcoming(db, `${month}-01`, lastDayOfMonth(month), { kind: 'inflow' });
  const byPayment: MonthIncomeLine[] = rows.map((r) => ({
    paymentId: r.paymentId,
    occurrenceId: r.occurrenceId,
    name: r.name,
    incomeTypeId: r.incomeTypeId,
    incomeTypeName: r.incomeTypeName,
    dueDate: r.dueDate,
    status: r.status,
    expectedCents: r.amountCents,
    receivedCents: r.bookedAmountCents ?? 0,
    bookingId: r.bookingId,
  }));
  const types = new Map<string, MonthIncome['byIncomeType'][number]>();
  for (const line of byPayment) {
    const key = line.incomeTypeId ?? '';
    const entry = types.get(key) ?? {
      incomeTypeId: line.incomeTypeId,
      name: line.incomeTypeName,
      expectedCents: 0,
      receivedCents: 0,
    };
    entry.expectedCents += line.expectedCents;
    entry.receivedCents += line.receivedCents;
    types.set(key, entry);
  }
  return {
    month,
    expectedCents: byPayment.reduce((s, l) => s + l.expectedCents, 0),
    receivedCents: byPayment.reduce((s, l) => s + l.receivedCents, 0),
    byIncomeType: [...types.values()].sort((a, b) => (a.name ?? '￿').localeCompare(b.name ?? '￿')),
    byPayment,
  };
}

/** Occurrences of live payments that deviate, as price-change suggestions (inbox, P3.10). */
export function versionSuggestions(db: Executor, from: string, to: string): VersionSuggestion[] {
  return upcoming(db, from, to)
    .map((r) => r.suggestion)
    .filter((s): s is VersionSuggestion => s !== null);
}
/** Explicit receipt suggestions retain the existing one-booking/one-occurrence contract. */
export function incomeReceiptCandidates(
  db: Executor,
  paymentId: string,
  dueDate: string,
  today: string,
): Array<{ bookingId: string; date: string; amountCents: number; currency: string }> {
  const payment = livePayment(db, paymentId);
  const occurrence = upcoming(db, dueDate, dueDate).find((o) => o.paymentId === paymentId);
  if (
    payment.kind !== 'inflow' ||
    !payment.accountId ||
    !payment.payeeId ||
    !payment.incomeTypeId ||
    !occurrence ||
    occurrence.bookingId !== null ||
    occurrence.currency !== 'EUR'
  )
    return [];
  const claimed = liveClaimedBookings(db);
  const version = versionOn(liveVersions(db, paymentId), dueDate);
  return loadBookings(
    db,
    [payment.accountId],
    addDays(dueDate, -payment.dateWindowDays),
    addDays(dueDate, payment.dateWindowDays),
  )
    .filter((b) => {
      if (
        claimed.has(b.id) ||
        b.date > today ||
        monthOf(b.date) !== monthOf(dueDate) ||
        b.currency !== 'EUR' ||
        b.facts.payeeId !== payment.payeeId ||
        b.amountCents <= 0 ||
        amountGap(
          { ...occurrence, amountMaxCents: version?.amountMaxCents ?? null },
          b.amountCents,
        ) > payment.amountToleranceCents
      )
        return false;
      const splits = db.select().from(bookingSplit).where(eq(bookingSplit.bookingId, b.id)).all();
      return (
        splits.length > 0 &&
        splits.every(
          (s) =>
            s.incomeTypeId === payment.incomeTypeId &&
            s.categoryId === null &&
            s.contactId === null,
        )
      );
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
    .map((b) => ({
      bookingId: b.id,
      date: b.date,
      amountCents: b.amountCents,
      currency: b.currency,
    }));
}

/** Revalidate the proposal and reuse the audited occurrence writers in one transaction/group. */
export function acknowledgeIncomeReceipt(
  db: Executor,
  paymentId: string,
  dueDate: string,
  bookingId: string,
  ctx: AuditContext,
  today: string,
): { occurrence: OccurrenceRow; groupId: string } {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    if (
      !incomeReceiptCandidates(tx, paymentId, dueDate, today).some((b) => b.bookingId === bookingId)
    )
      throw new ConflictError('Diese Zahlung passt nicht mehr zu diesem Termin. Bitte neu laden.');
    const { occurrence } = skipOccurrence(tx, paymentId, dueDate, grouped, today);
    return linkOccurrence(tx, occurrence.id, bookingId, grouped);
  });
}
