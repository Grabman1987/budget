import { randomUUID } from 'node:crypto';
import {
  addDays,
  allocateContactReceipt,
  allocateContactReceiptWithPrepayment,
  ContactAllocationError,
  newestFirstOn,
  PREPAYMENT_MONTH,
  prepaymentStart,
  type ContactPrepayment,
  contactStatement,
  type ContactAllocation,
} from '@budget/domain';
import { and, eq, isNull } from 'drizzle-orm';
import {
  account,
  bookingSplit,
  category,
  contact,
  contactAllocation,
  contactSettlement,
  incomeType,
  INCOME_TYPES,
} from '../schema';
import { insertTracked, withGroup, type AuditContext } from './audit';
import {
  createBooking,
  createContactSettlementBooking,
  getBooking,
  updateBooking,
  type SplitInput,
} from './bookings';
import { ensureAdvanceCategory } from './categories';
import { contactCreditRecords, saveContactCreditRecord } from './contact-credit';
import {
  contactIdentityIds,
  listContactAliases,
  resolveContactForWrite,
  resolveContactRoot,
} from './contact-label';
import { assertContactAllocationUnlocked, releaseContactCredit } from './contact-reallocation';
import { assertLedgerInvariants } from './invariants';
export { getContactRepaymentAllocation, reallocateContactRepayment } from './contact-reallocation';
import {
  actualContactMovements,
  assertContactSettlementInvariants,
  savedContactSettlements,
} from './contact-invariants';
import { BookingInvariantError, EntityNotFoundError } from './errors';
import { runInTransaction, type Executor } from './types';
import type { ContactAllocationOptions } from './contact-allocation-lock';
export { adoptContactRepayment } from './contact-reallocation';
export { waiveContactOutlay } from './contact-waiver';

/** Identity fields of one contact; shared by the statement and the review fallback of the list. */
function contactHeader(db: Executor, id: string, ids: readonly string[]) {
  const row = db.select().from(contact).where(eq(contact.id, id)).get();
  if (!row) throw new EntityNotFoundError('contact', id);
  return {
    id: row.id,
    name: row.name,
    note: row.note,
    archivedAt: row.archivedAt,
    mergedIntoId: row.mergedIntoId,
    mergedFrom: ids
      .filter((other) => other !== id)
      .map((other) => ({
        id: other,
        name: db.select().from(contact).where(eq(contact.id, other)).get()?.name ?? other,
      })),
    aliases: listContactAliases(db, row.id).map((a) => ({
      id: a.id,
      alias: a.alias,
      updatedAt: a.updatedAt,
    })),
  };
}

/**
 * The statement of an identity: a merged source id resolves to its target (#871) and the result
 * is the plain union of the original rows of both ids (`resolvedFromId` names the asked id).
 */
export function getContactStatement(
  db: Executor,
  askedId: string,
  asOf: string,
  records = contactCreditRecords(db),
) {
  const id = resolveContactRoot(db, askedId);
  return contactStatementOf(
    db,
    id,
    contactIdentityIds(db, id),
    asOf,
    records,
    askedId !== id ? askedId : undefined,
  );
}

/** Statement of `id` over exactly the rows of `ids` (merge preview passes the future union). */
export function contactStatementOf(
  db: Executor,
  id: string,
  ids: readonly string[],
  asOf: string,
  records = contactCreditRecords(db),
  resolvedFromId?: string,
) {
  const row = db
    .select()
    .from(contact)
    .where(and(eq(contact.id, id), isNull(contact.deletedAt)))
    .get();
  if (!row) throw new EntityNotFoundError('contact', id);
  const movements = actualContactMovements(db, ids, asOf, records);
  if (movements.some((m) => m.currency !== 'EUR'))
    throw new BookingInvariantError('Contact statements require EUR movements');
  const statement = contactStatement(
    movements,
    savedContactSettlements(db, ids, asOf, records),
    actualContactMovements(db, ids, undefined, records),
  );
  const creditChoices = statement.receipts.flatMap((receipt) => {
    const remaining = statement.credits.find(
      (c) => c.receiptSplitId === receipt.receiptSplitId && !c.targetOutlaySplitId,
    );
    const automaticallyUsedCents = statement.creditUses
      .filter(
        (u) =>
          u.receiptSplitId === receipt.receiptSplitId &&
          statement.outlays.some((o) => o.splitId === u.outlaySplitId && !o.creditSourceSplitId) &&
          (statement.outlays.some((o) => o.splitId === u.outlaySplitId && !o.categoryId) ||
            records.some((r) =>
              r.uses?.some(
                (saved) =>
                  saved.receiptSplitId === u.receiptSplitId &&
                  saved.outlaySplitId === u.outlaySplitId,
              ),
            )),
      )
      .reduce((sum, u) => sum + u.amountCents, 0);
    const availableCents = (remaining?.remainingCents ?? 0) + automaticallyUsedCents;
    const decision = records.find(
      (r) => r.decision?.creditSplitId === receipt.receiptSplitId,
    )?.decision;
    return availableCents
      ? [
          {
            receiptSplitId: receipt.receiptSplitId,
            remainingCents: remaining?.remainingCents ?? 0,
            categoryId: remaining?.categoryId ?? decision?.categoryId ?? null,
            availableCents,
            automaticallyUsedCents,
          },
        ]
      : [];
  });
  return {
    contact: contactHeader(db, row.id, ids),
    asOf,
    ...(resolvedFromId ? { resolvedFromId } : {}),
    currency: 'EUR' as const,
    ...statement,
    receipts: statement.receipts.map((r) => ({
      ...r,
      allocatable: !records.some(
        (record) =>
          record.waiver?.receiptSplitId === r.receiptSplitId ||
          record.decision?.creditSplitId === r.receiptSplitId,
      ),
    })),
    creditChoices,
  };
}

/** Credit a new booking can use at the end of its date, accounting for already saved later uses. */
export function getContactCreditAvailability(db: Executor, askedId: string, date: string) {
  const id = resolveContactRoot(db, askedId);
  const ids = contactIdentityIds(db, id);
  const records = contactCreditRecords(db);
  const movements = actualContactMovements(db, ids, undefined, records);
  const throughDate = movements.filter((m) => m.date <= date);
  if (throughDate.some((m) => m.currency !== 'EUR'))
    throw new BookingInvariantError('Contact statements require EUR movements');
  const included = new Set(throughDate.map((m) => m.splitId));
  const settlements = savedContactSettlements(db, ids, undefined, records).filter((s) =>
    included.has(s.receiptSplitId),
  );
  // A prepaid part is not usable by a booking dated before its month.
  return (contactStatement(throughDate, settlements, movements, true).availableCredits ?? [])
    .map((c) =>
      c.notBefore && date < c.notBefore
        ? { ...c, remainingCents: c.remainingCents - (c.prepaidCents ?? 0) }
        : c,
    )
    .filter((c) => c.remainingCents > 0);
}

/**
 * Mark (or clear with `null`) part of a receipt's remaining credit as a prepayment for a month.
 * Nothing moves: the replay just holds that credit back from outlays before the month. Refused when
 * the credit already covered an earlier outlay or the stored decisions would contradict.
 */
export function setContactPrepayment(
  db: Executor,
  contactId: string,
  receiptSplitId: string,
  prepayment: ContactPrepayment | null,
  ctx: AuditContext,
  today: string,
) {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    contactId = resolveContactForWrite(tx, contactId);
    const current = getContactStatement(tx, contactId, today);
    const receipt = current.movements.find(
      (m) => m.splitId === receiptSplitId && m.amountCents > 0,
    );
    const plan = current.receipts.find((r) => r.receiptSplitId === receiptSplitId);
    if (!receipt || !plan || receipt.creditOnly)
      throw new EntityNotFoundError('contact receipt', receiptSplitId);
    // Credit of this receipt that outlays before the month already used cannot be held back.
    const usedBefore = (statement: typeof current, fromMonth: string) =>
      statement.creditUses
        .filter(
          (u) =>
            u.receiptSplitId === receiptSplitId &&
            statement.outlays.some(
              (o) => o.splitId === u.outlaySplitId && o.date < prepaymentStart(fromMonth),
            ),
        )
        .reduce((sum, u) => sum + u.amountCents, 0);
    if (prepayment) {
      if (
        !PREPAYMENT_MONTH.test(prepayment.fromMonth) ||
        !Number.isSafeInteger(prepayment.amountCents) ||
        prepayment.amountCents <= 0 ||
        prepayment.amountCents + usedBefore(current, prepayment.fromMonth) > plan.creditCents
      )
        throw new BookingInvariantError('Die Vorauszahlung passt nicht zum verfügbaren Guthaben.');
    }
    const record = contactCreditRecords(tx).find((r) => r.bookingId === receipt.bookingId);
    const { prepayment: previous, ...rest } = record ?? { bookingId: receipt.bookingId };
    void previous;
    saveContactCreditRecord(
      tx,
      prepayment ? { ...rest, prepayment: { receiptSplitId, ...prepayment } } : rest,
      grouped,
      true,
    );
    // Replay with the new mark (throws on contradictions); the held part must stay unused.
    const after = getContactStatement(tx, contactId, today);
    if (
      prepayment &&
      prepayment.amountCents + usedBefore(after, prepayment.fromMonth) > plan.creditCents
    )
      throw new BookingInvariantError('Das Guthaben deckt bereits eine frühere Auslage.');
    assertContactSettlementInvariants(tx);
    return { groupId: grouped.groupId };
  });
}

export function listContactStatements(db: Executor, asOf: string, history = false) {
  const records = contactCreditRecords(db);
  return db
    .select()
    .from(contact)
    .where(and(isNull(contact.deletedAt), isNull(contact.mergedIntoId)))
    .all()
    .map((c) => {
      try {
        const s = getContactStatement(db, c.id, asOf, records);
        return {
          ...s.contact,
          updatedAt: c.updatedAt,
          balanceCents: s.balanceCents,
          creditCents: s.creditCents,
          receivableCents: s.outlays.reduce((sum, o) => sum + o.remainingCents, 0),
          allocationNeedsReview: false,
        };
      } catch (error) {
        // One contradictory stored settlement must not take the whole list down (#1174): the
        // contact keeps its plain balance (sum of its movements) and is flagged for review.
        if (!(error instanceof ContactAllocationError)) throw error;
        const ids = contactIdentityIds(db, c.id);
        const balanceCents = actualContactMovements(db, ids, asOf, records).reduce(
          (sum, m) => sum - m.amountCents,
          0,
        );
        if (!Number.isSafeInteger(balanceCents))
          throw new BookingInvariantError('Contact balance exceeds integer range');
        return {
          ...contactHeader(db, c.id, ids),
          updatedAt: c.updatedAt,
          balanceCents,
          creditCents: Math.max(0, -balanceCents),
          receivableCents: Math.max(0, balanceCents),
          allocationNeedsReview: true,
        };
      }
    })
    .filter((c) => history || c.receivableCents !== 0 || c.creditCents !== 0);
}

/** One reminder per contact with a still-open actual outlay older than 30 calendar days. */
export function readOverdueContactReminders(db: Executor, today: string) {
  const cutoff = addDays(today, -30);
  const items: {
    contactId: string;
    contactName: string;
    oldestDate: string;
    overdueCents: number;
  }[] = [];
  let unavailableCount = 0;
  const records = contactCreditRecords(db);
  for (const row of db
    .select({ id: contact.id })
    .from(contact)
    .where(and(isNull(contact.deletedAt), isNull(contact.mergedIntoId)))
    .all()) {
    let statement: ReturnType<typeof getContactStatement>;
    try {
      statement = getContactStatement(db, row.id, today, records);
    } catch (error) {
      if (
        error instanceof ContactAllocationError ||
        (error instanceof BookingInvariantError &&
          error.message === 'Contact statements require EUR movements')
      ) {
        unavailableCount++;
        continue;
      }
      throw error;
    }
    const overdue = statement.outlays.filter(
      (outlay) => outlay.remainingCents > 0 && outlay.date < cutoff,
    );
    if (!overdue.length) continue;
    items.push({
      contactId: row.id,
      contactName: statement.contact.name,
      oldestDate: overdue[0]!.date,
      overdueCents: overdue.reduce((sum, outlay) => sum + outlay.remainingCents, 0),
    });
  }
  return { items, unavailableCount };
}

export interface ContactReceiptInput {
  accountId: string;
  date: string;
  amountCents: number;
  memo?: string | null;
  allocations?: ContactAllocation[];
  /** Keep the part no allocation takes as contact credit although other outlays stay open. */
  retainCredit?: boolean;
  /** Part of the receipt paid ahead: kept as credit, never settles outlays before the month. */
  prepayment?: ContactPrepayment;
  /** Payer of the cash receipt, as on a plain booking. */
  payeeId?: string | null;
  /**
   * Further parts of the same cash receipt that never touch the contact (checklist contributions,
   * #1322). `amountCents` stays the contact part; the booking carries both.
   */
  directSplits?: SplitInput[];
}

/** Explicit decision on one remaining receipt lot; never sweeps older or unrelated credit. */
export function chooseContactCredit(
  db: Executor,
  contactId: string,
  input: {
    receiptSplitId: string;
    amountCents: number;
    date: string;
    choice: 'free' | 'category' | 'gift';
    categoryId?: string;
    accountId?: string;
    /** Income type of a gift; defaults to Sonstiges, as the contact page books it. */
    giftIncomeTypeId?: string;
  },
  ctx: AuditContext,
  today: string,
  options: ContactAllocationOptions = {},
) {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    contactId = resolveContactForWrite(tx, contactId);
    const records = contactCreditRecords(tx);
    const current = getContactStatement(tx, contactId, today, records);
    const credit = current.creditChoices.find((c) => c.receiptSplitId === input.receiptSplitId);
    if (
      input.date > today ||
      !Number.isSafeInteger(input.amountCents) ||
      input.amountCents <= 0 ||
      !credit ||
      input.amountCents > credit.availableCents
    )
      throw new BookingInvariantError('Das gewählte Kontaktguthaben ist nicht mehr verfügbar.');
    const sourceSplit = tx
      .select()
      .from(bookingSplit)
      .where(eq(bookingSplit.id, input.receiptSplitId))
      .get()!;
    const source = getBooking(tx, sourceSplit.bookingId)!;
    assertContactAllocationUnlocked(tx, source.id, options, grouped);
    if (input.date < source.date)
      throw new BookingInvariantError('Die Entscheidung darf nicht vor der Rückzahlung liegen.');
    const touched = releaseContactCredit(
      tx,
      contactId,
      input.receiptSplitId,
      Math.max(0, input.amountCents - credit.remainingCents),
      grouped,
      today,
      input.date,
      options,
    );
    const available = getContactStatement(tx, contactId, input.date).credits.find(
      (c) => c.receiptSplitId === input.receiptSplitId && !c.targetOutlaySplitId,
    );
    if (!available || input.amountCents > available.remainingCents)
      throw new BookingInvariantError(
        'Das gewählte Kontaktguthaben ist zu diesem Datum nicht verfügbar.',
      );
    const cash = tx
      .select()
      .from(account)
      .where(
        eq(
          account.id,
          input.choice === 'gift' ? (input.accountId ?? source.accountId) : source.accountId,
        ),
      )
      .get();
    if (
      !cash ||
      cash.deletedAt ||
      input.date < cash.openingDate ||
      (input.choice === 'gift' && (cash.closedAt || !cash.onBudget)) ||
      cash.currency !== 'EUR' ||
      !['checking', 'savings', 'cash'].includes(cash.type)
    )
      throw new BookingInvariantError(
        'Für diese Entscheidung ist ein offenes EUR-Budgetkonto erforderlich.',
      );
    const categoryId = input.choice === 'category' ? input.categoryId : null;
    if (input.choice === 'category') {
      const target =
        categoryId && tx.select().from(category).where(eq(category.id, categoryId)).get();
      if (
        !target ||
        target.deletedAt ||
        target.class === null ||
        ['advance', 'income', 'card_payment'].includes(target.kind)
      )
        throw new BookingInvariantError('Bitte eine Ausgabenkategorie für das Guthaben wählen.');
    }
    const advanceId = ensureAdvanceCategory(tx, grouped);
    const memo =
      input.choice === 'gift'
        ? 'Geschenk erhalten'
        : categoryId
          ? 'Kontaktguthaben vorgemerkt'
          : 'Freies Kontaktguthaben';
    const bookingId = createContactSettlementBooking(
      tx,
      {
        accountId: cash.id,
        date: input.date,
        amountCents: 0,
        status: 'confirmed',
        memo,
        splits: [
          { categoryId: advanceId, contactId, amountCents: -input.amountCents, memo },
          input.choice === 'gift'
            ? {
                incomeTypeId: input.giftIncomeTypeId ?? INCOME_TYPES.other.id,
                amountCents: input.amountCents,
                memo,
              }
            : { categoryId: advanceId, contactId, amountCents: input.amountCents, memo },
        ],
      },
      grouped,
    );
    const parts = getBooking(tx, bookingId)!.splits;
    saveContactCreditRecord(
      tx,
      {
        bookingId,
        decision: {
          debitSplitId: parts[0]!.id,
          sourceSplitId: input.receiptSplitId,
          ...(input.choice !== 'gift' ? { creditSplitId: parts[1]!.id } : {}),
          categoryId: categoryId ?? null,
        },
      },
      grouped,
    );
    assertLedgerInvariants(tx, [bookingId, ...touched]);
    return { bookingId, groupId: grouped.groupId };
  });
}

export interface ContactWriteOffInput {
  accountId: string;
  date: string;
  amountCents: number;
  memo?: string | null;
  categoryId?: string | null;
  incomeTypeId?: string | null;
}

/** Reclassify the chosen source share, keeping its original date and every bank amount. */
export function convertContactOutlayToGift(
  db: Executor,
  contactId: string,
  outlaySplitId: string,
  input: { amountCents: number; categoryId: string },
  ctx: AuditContext,
  today: string,
) {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    contactId = resolveContactForWrite(tx, contactId);
    const outlay = getContactStatement(tx, contactId, today).outlays.find(
      (o) => o.splitId === outlaySplitId,
    );
    if (
      !outlay ||
      !Number.isSafeInteger(input.amountCents) ||
      input.amountCents <= 0 ||
      input.amountCents > outlay.remainingCents
    )
      throw new BookingInvariantError(
        'Bitte eine aktuell offene Auslage und höchstens deren offenen Betrag wählen.',
      );
    const expense = tx
      .select()
      .from(category)
      .where(and(eq(category.id, input.categoryId), isNull(category.deletedAt)))
      .get();
    if (
      !expense ||
      expense.class === null ||
      ['advance', 'income', 'card_payment'].includes(expense.kind)
    )
      throw new BookingInvariantError(
        'Bitte eine eigene Ausgabenkategorie für das Geschenk wählen.',
      );
    const source = getBooking(tx, outlay.bookingId)!;
    if (source.transferId || source.splits.some((s) => s.transferId))
      throw new BookingInvariantError(
        'Diese Auslage ist mit einer Umbuchung verknüpft. Bitte die Ursprungsbuchung öffnen.',
      );
    const splits: SplitInput[] = source.splits.map((s) => ({
      amountCents: s.amountCents,
      categoryId: s.categoryId,
      contactId: s.contactId,
      incomeTypeId: s.incomeTypeId,
      memo: s.memo,
    }));
    const index = source.splits.findIndex((s) => s.id === outlaySplitId);
    const selected = splits[index]!;
    if (input.amountCents === -selected.amountCents) {
      splits[index] = {
        amountCents: selected.amountCents,
        categoryId: input.categoryId,
        memo: selected.memo ?? null,
      };
    } else {
      splits[index] = { ...selected, amountCents: selected.amountCents + input.amountCents };
      splits.push({
        amountCents: -input.amountCents,
        categoryId: input.categoryId,
        memo: selected.memo ?? null,
      });
    }
    // The ordinary writer retains reconciled, contact-allocation, receipt and transfer guards.
    updateBooking(tx, source.id, { splits }, grouped);
    return {
      bookingId: source.id,
      date: source.date,
      amountCents: input.amountCents,
      groupId: grouped.groupId,
    };
  });
}

/** Reclassify an existing contact share; the ordinary zero booking is deletable and undoable. */
export function writeOffContact(
  db: Executor,
  contactId: string,
  input: ContactWriteOffInput,
  ctx: AuditContext,
  today: string,
) {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    contactId = resolveContactForWrite(tx, contactId);
    const records = contactCreditRecords(tx);
    const current = getContactStatement(tx, contactId, today, records).balanceCents;
    const dated = getContactStatement(tx, contactId, input.date, records).balanceCents;
    if (
      input.date > today ||
      !Number.isSafeInteger(input.amountCents) ||
      input.amountCents <= 0 ||
      Math.sign(current) !== Math.sign(dated) ||
      input.amountCents > Math.abs(current) ||
      input.amountCents > Math.abs(dated)
    )
      throw new BookingInvariantError(
        'Der Betrag darf den offenen Kontaktsaldo nicht übersteigen.',
      );
    const cash = tx
      .select()
      .from(account)
      .where(and(eq(account.id, input.accountId), isNull(account.deletedAt)))
      .get();
    if (
      !cash ||
      cash.closedAt !== null ||
      !cash.onBudget ||
      cash.currency !== 'EUR' ||
      !['checking', 'savings', 'cash'].includes(cash.type) ||
      input.date < cash.openingDate
    )
      throw new BookingInvariantError('Bitte ein offenes EUR-Budgetkonto wählen.');
    const contactAmount = Math.sign(current) * input.amountCents;
    let counter: SplitInput;
    if (current < 0) {
      const typeId = input.incomeTypeId ?? INCOME_TYPES.other.id;
      const type = tx
        .select()
        .from(incomeType)
        .where(and(eq(incomeType.id, typeId), isNull(incomeType.deletedAt)))
        .get();
      if (input.categoryId || !type || typeId === INCOME_TYPES.capital.id)
        throw new BookingInvariantError('Bitte eine Einnahmenart außer Kapitalerträge wählen.');
      counter = { incomeTypeId: typeId, amountCents: -contactAmount };
    } else {
      const expense =
        input.categoryId &&
        tx
          .select()
          .from(category)
          .where(and(eq(category.id, input.categoryId), isNull(category.deletedAt)))
          .get();
      if (
        !expense ||
        expense.class === null ||
        ['advance', 'income', 'card_payment'].includes(expense.kind) ||
        input.incomeTypeId
      )
        throw new BookingInvariantError('Bitte eine Ausgabenkategorie wählen.');
      counter = { categoryId: expense.id, amountCents: -contactAmount };
    }
    const memo = `Ausgleich Kontakt${input.memo?.trim() ? ` · ${input.memo.trim()}` : ''}`;
    let bookingId: string;
    try {
      bookingId = createBooking(
        tx,
        {
          accountId: input.accountId,
          date: input.date,
          amountCents: 0,
          status: 'confirmed',
          memo,
          splits: [
            {
              categoryId: ensureAdvanceCategory(tx, grouped),
              contactId,
              amountCents: contactAmount,
              memo,
            },
            counter,
          ],
        },
        grouped,
      );
    } catch (error) {
      if (error instanceof ContactAllocationError && /Allocation exceeds/.test(error.reason))
        throw new BookingInvariantError(
          'Ausgleich zu diesem Datum nicht möglich: spätere Zahlungen sind bereits zugeordnet.',
        );
      throw error;
    }
    return { bookingId, groupId: grouped.groupId };
  });
}

/** One transaction and audit group for cash, chosen allocation and explicit contact credit. */
export function settleContact(
  db: Executor,
  contactId: string,
  input: ContactReceiptInput,
  ctx: AuditContext,
) {
  const grouped = withGroup(ctx);
  return runInTransaction(db, (tx) => {
    contactId = resolveContactForWrite(tx, contactId);
    if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0)
      throw new BookingInvariantError('A contact receipt must be positive integer cents');
    const cash = tx
      .select()
      .from(account)
      .where(and(eq(account.id, input.accountId), isNull(account.deletedAt)))
      .get();
    if (
      !cash ||
      cash.closedAt !== null ||
      cash.currency !== 'EUR' ||
      !['checking', 'savings', 'cash'].includes(cash.type)
    )
      throw new BookingInvariantError('Choose an open EUR cash account for the contact receipt');
    const before = getContactStatement(tx, contactId, input.date);
    let plan;
    try {
      plan = input.prepayment
        ? allocateContactReceiptWithPrepayment(
            before.outlays,
            input.amountCents,
            input.prepayment,
            input.allocations,
          )
        : allocateContactReceipt(before.outlays, input.amountCents, input.allocations, {
            ...(input.retainCredit ? { retainCredit: true } : {}),
            newestFirst: newestFirstOn(input.date),
          });
    } catch (error) {
      throw new BookingInvariantError(
        error instanceof Error ? error.message : 'Invalid contact allocation',
      );
    }
    const categoryId = ensureAdvanceCategory(tx, grouped);
    const refunds = new Map<string, number>();
    for (const allocation of plan.allocations) {
      const target = before.outlays.find((o) => o.splitId === allocation.outlaySplitId)!;
      if (target.categoryId)
        refunds.set(
          target.categoryId,
          (refunds.get(target.categoryId) ?? 0) + allocation.amountCents,
        );
    }
    const returned = [...refunds].map(([categoryId, amountCents]) => ({
      categoryId,
      amountCents,
      memo: 'Rückzahlung in die ursprüngliche Kategorie',
    }));
    if (returned.length && !cash.onBudget)
      throw new BookingInvariantError('Shared category repayments require a budget account');
    const bookingId = createContactSettlementBooking(
      tx,
      {
        accountId: input.accountId,
        date: input.date,
        amountCents:
          input.amountCents + (input.directSplits ?? []).reduce((sum, d) => sum + d.amountCents, 0),
        memo: input.memo ?? null,
        payeeId: input.payeeId ?? null,
        status: 'confirmed',
        splits: [
          { categoryId, contactId, amountCents: input.amountCents },
          ...returned,
          ...(returned.length
            ? [{ categoryId, amountCents: -returned.reduce((sum, r) => sum + r.amountCents, 0) }]
            : []),
          ...(input.directSplits ?? []),
        ],
      },
      grouped,
    );
    const split = tx
      .select()
      .from(bookingSplit)
      .where(eq(bookingSplit.bookingId, bookingId))
      .get()!;
    const id = randomUUID();
    insertTracked(
      tx,
      contactSettlement,
      { id, contactId, bookingId, receiptSplitId: split.id, creditCents: plan.creditCents },
      grouped,
    );
    for (const a of plan.allocations)
      insertTracked(tx, contactAllocation, { id: randomUUID(), settlementId: id, ...a }, grouped);
    saveContactCreditRecord(
      tx,
      {
        bookingId,
        repayments: [split.id],
        repaymentRefunds: returned.map(({ categoryId, amountCents }) => ({
          categoryId,
          amountCents,
        })),
        ...(input.prepayment && plan.creditCents > 0
          ? { prepayment: { receiptSplitId: split.id, ...input.prepayment } }
          : {}),
      },
      grouped,
    );
    assertContactSettlementInvariants(tx);
    return { id, bookingId, ...plan, groupId: grouped.groupId };
  });
}
