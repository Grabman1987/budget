import { MAX_AMOUNT_CENTS, nextRepeatDate, todayInVienna, type Rhythm } from '@budget/domain';
import {
  account,
  AmbiguousBankTransferError,
  markBankBookingTransfer,
  linkBookings,
  bookingDelivery,
  bookingReviewedOn,
  category,
  payee,
  createBooking,
  createExpectedPayment,
  createPayee,
  createTransfer,
  deleteBooking,
  ensureAdvanceCategory,
  getBooking,
  queryBookings,
  readBookingBulkSelection,
  recordBookingReview,
  type BookingBulkItem,
  type BookingBulkReason,
  ReconciledLockedError,
  releaseLinkedAllocations,
  relatedTransferBookings,
  connectedTransferBookings,
  runBookingWrite,
  runInTransaction,
  updateBooking,
  type AuditContext,
  type BookingPatch,
  type Db,
  type Executor,
  type ListedBooking,
  type SplitInput,
} from '@budget/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { z, ZodError, type ZodType } from 'zod';
import { Hono, type Context } from 'hono';
import { filteredBookingCsv } from './booking-csv';
import { readBookingInspector } from './booking-inspector';
import { auditBookingOverride, readBookingEditProtection } from './booking-edit-protection';
import {
  bookingFieldPreview,
  bookingNotePreview,
  datePreviewBody,
  notePreviewBody,
  payeePreviewBody,
  type BookingFieldChange,
} from './booking-note-preview';
import { ACTOR, ApiError, defined, errorAnswer, readBody, readQuery } from './http';
import { bookingDeleteQuery, bookingPatch, bookingQuery, bulkBody, createBody } from './schemas';

/**
 * Owner entry of a contact booking needs a payee and a note (booking memo or the share's memo).
 * Internal zero bookings (earmark, gift, write-off) are created by the app itself, never here, and
 * a zero amount is exempt. Bank sync, import and operator paths do not use these routes.
 */
function assertContactPayeeAndNote(input: {
  amountCents: number;
  payeeId: string | null | undefined;
  memo: string | null | undefined;
  splits: readonly { contactId?: string | null; memo?: string | null }[];
}): void {
  if (input.amountCents === 0) return;
  const shares = input.splits.filter((s) => s.contactId);
  if (shares.length === 0) return;
  const hasNote = (text: string | null | undefined) => !!text?.trim();
  if (!input.payeeId || shares.some((s) => !hasNote(input.memo) && !hasNote(s.memo)))
    throw new ApiError(
      422,
      'contact_payee_note_required',
      'Kontakt-Buchungen brauchen Empfänger und Notiz.',
    );
}

/**
 * A booking of 0 moves nothing. Only a split whose lines cancel out is meant (#1445). Internal zero
 * bookings (earmark, gift, write-off), imports and operator runs do not use these routes.
 */
function assertNotZero(
  amountCents: number | undefined,
  splits: readonly { amountCents: number }[] | undefined,
): void {
  if (amountCents !== 0) return;
  if ((splits ?? []).filter((s) => s.amountCents !== 0).length >= 2) return;
  throw new ApiError(422, 'invalid', 'Der Buchungsbetrag darf nicht 0 sein.');
}

const beyondLimit = (issue: ZodError['issues'][number] | undefined) =>
  (issue?.code === 'too_big' && Number(issue.maximum) >= MAX_AMOUNT_CENTS) ||
  (issue?.code === 'too_small' && Number(issue.minimum) <= -MAX_AMOUNT_CENTS);

/** Keep booking input messages local to its write routes. */
async function readBookingBody<T>(c: Context, schema: ZodType<T>): Promise<T> {
  try {
    return await readBody(c, schema);
  } catch (error) {
    if (error instanceof ApiError)
      throw new ApiError(400, 'invalid', 'Die Buchungsdaten sind kein gültiges JSON.');
    if (!(error instanceof ZodError)) throw error;
    const issue = error.issues[0];
    const field = issue?.path[0];
    if (beyondLimit(issue))
      throw new ApiError(422, 'invalid', 'Höchstens 1 Milliarde Euro je Betrag.');
    if (field === 'splits') {
      if (issue?.code === 'too_small' && issue.path.length === 1)
        throw new ApiError(422, 'invalid', 'Die Buchung braucht mindestens eine Aufteilung.');
      if (issue?.code === 'too_big' && issue.path.length === 1)
        throw new ApiError(422, 'invalid', 'Die Buchung darf höchstens 50 Teilbeträge haben.');
      if (issue?.path[2] === 'amountCents')
        throw new ApiError(
          422,
          'invalid',
          'Jeder Teilbetrag muss in ganzen Cent angegeben werden.',
        );
      throw new ApiError(422, 'invalid', 'Bitte die Angaben zur Aufteilung prüfen.');
    }
    if (field === 'amountCents')
      throw new ApiError(
        422,
        'invalid',
        issue?.code === 'too_small'
          ? 'Der Umbuchungsbetrag muss größer als null sein.'
          : 'Der Buchungsbetrag muss in ganzen Cent angegeben werden.',
      );
    if (field === 'date' || (field === 'bankLegs' && issue?.path.at(-1) === 'date'))
      throw new ApiError(422, 'invalid', 'Bitte ein gültiges Buchungsdatum eingeben.');
    if (
      field === 'originalAmountCents' ||
      field === 'originalCurrency' ||
      field === 'fxRateMicro' ||
      field === 'fxFeeCents'
    )
      throw new ApiError(
        422,
        'invalid',
        'Bitte Originalbetrag, Originalwährung, Wechselkurs und Wechselgebühr prüfen.',
      );
    throw new ApiError(400, 'invalid', 'Bitte die Angaben zur Buchung prüfen.');
  }
}

/** Why a bulk action left a booking out. */
type BulkSkipReason = BookingBulkReason | 'split' | 'transfer' | 'transfer_pair' | 'unchanged';

class Skip extends Error {
  constructor(
    readonly reason: BulkSkipReason,
    message: string,
  ) {
    super(message);
  }
}

/** The request body without its `type` discriminator. */
const withoutType = <T extends { type: string }>({ type, ...rest }: T): Omit<T, 'type'> => {
  void type;
  return rest;
};

/**
 * A contact share runs through the Auslagen category. The client may leave it out: the first
 * share creates it (see `ensureAdvanceCategory`), inside the booking's own audit group.
 */
function withAdvanceCategory(db: Db, splits: SplitInput[], ctx: AuditContext): SplitInput[] {
  if (!splits.some((s) => s.contactId && !s.categoryId)) return splits;
  const advanceId = ensureAdvanceCategory(db, ctx);
  return splits.map((s) => (s.contactId && !s.categoryId ? { ...s, categoryId: advanceId } : s));
}

export function bookingRoutes(db: Db, today = () => todayInVienna()): Hono {
  const app = new Hono();
  app.use('*', async (c, next) => {
    const start = performance.now();
    await next();
    if (c.req.method === 'POST' || c.req.method === 'PATCH')
      c.header('Server-Timing', `booking;dur=${(performance.now() - start).toFixed(1)}`);
  });
  const audit = () => ({ actor: ACTOR, groupId: randomUUID() });

  const repeatFrom = (tx: Executor, id: string, rhythm: Rhythm, ctx: AuditContext) => {
    const b = queryBookings(tx, { ids: [id] }).items[0]!;
    if (b.transferId || b.splits.some((s) => s.transferId))
      throw new ApiError(422, 'invalid', 'Umbuchungen können hier nicht wiederholt werden.');
    const next = nextRepeatDate(b.date, rhythm);
    return createExpectedPayment(
      tx,
      {
        name: (b.payeeName ?? b.memo ?? 'Wiederkehrende Zahlung').slice(0, 120),
        kind: b.amountCents < 0 ? 'outflow' : 'inflow',
        accountId: b.accountId,
        payeeId: b.payeeId,
        categoryId: b.amountCents < 0 ? (b.splits[0]?.categoryId ?? null) : null,
        // An outflow plan is matched by its category; money passed on (F4) has only the income type.
        incomeTypeId:
          b.amountCents > 0 || !b.splits[0]?.categoryId
            ? (b.splits[0]?.incomeTypeId ?? null)
            : null,
        rhythm,
        dueDay: Number(b.date.slice(8)),
        dueMonth: rhythm === 'monthly' || rhythm === 'weekly' ? null : Number(next.slice(5, 7)),
        startDate: next,
        dateShift: 'none',
      },
      { validFrom: next, amountCents: Math.abs(b.amountCents), currency: b.currency },
      ctx,
      today(),
    );
  };

  const read = (ids: string[]): ListedBooking[] => queryBookings(db, { ids, limit: 200 }).items;
  const requireOpen = (accountId: string) => {
    const row = db
      .select()
      .from(account)
      .where(and(eq(account.id, accountId), isNull(account.deletedAt)))
      .get();
    if (!row)
      throw new ApiError(
        404,
        'account_deleted',
        'Das Konto wurde gelöscht. Wähle ein anderes Konto.',
      );
    if (row.closedAt)
      throw new ApiError(
        409,
        'account_closed',
        'Das Konto ist geschlossen. Öffne es wieder oder wähle ein anderes Konto.',
      );
  };

  app.get('/', (c) => {
    const { q, ids, ...rest } = readQuery(c, bookingQuery);
    const page = queryBookings(
      db,
      defined({
        ...rest,
        text: q,
        ids: ids ? ids.split(',').filter(Boolean).slice(0, 200) : undefined,
      }),
      today(),
    );
    return c.json(page);
  });

  app.get('/csv', async (c) => {
    const { q, ids, ...rest } = readQuery(c, bookingQuery);
    const day = today();
    return filteredBookingCsv(
      db,
      defined({
        ...rest,
        text: q,
        cursor: undefined,
        ids: ids ? ids.split(',').filter(Boolean).slice(0, 200) : undefined,
        to: rest.to && rest.to < day ? rest.to : day,
      }),
      day,
      c.req.raw.signal,
    );
  });

  // Resolve a lost response without re-running a financial write. The session gate applies here too.
  app.post('/delivery/:key', async (c) => {
    const key = c.req.param('key');
    if (!/^[a-zA-Z0-9-]{16,80}$/.test(key))
      throw new ApiError(400, 'invalid', 'Ungültiger Sendeschlüssel.');
    c.header('Cache-Control', 'no-store');
    const previous = db.select().from(bookingDelivery).where(eq(bookingDelivery.key, key)).get();
    const intent = await readBody(
      c,
      z.discriminatedUnion('type', [
        z.object({ type: z.literal('create'), input: createBody }).strict(),
        z
          .object({ type: z.literal('patch'), bookingId: z.string().min(1), patch: bookingPatch })
          .strict(),
      ]),
    );
    const hash = createHash('sha256')
      .update(
        JSON.stringify(
          intent.type === 'create' ? intent.input : { id: intent.bookingId, body: intent.patch },
        ),
      )
      .digest('hex');
    if (previous && previous.requestHash !== hash)
      throw new ApiError(
        409,
        'idempotency_conflict',
        'Dieser Eintrag wurde bereits mit anderen Feldern gesendet.',
      );
    return c.json({ result: previous ? JSON.parse(previous.responseJson) : null });
  });

  app.get('/:id/inspector', (c) => c.json(readBookingInspector(db, c.req.param('id'), today())));

  app.get('/:id/edit-protection', (c) => {
    const protection = readBookingEditProtection(db, c.req.param('id'));
    if (!protection) throw new ApiError(404, 'not_found', 'Die Buchung wurde nicht gefunden.');
    c.header('Cache-Control', 'no-store');
    return c.json(protection);
  });

  app.get('/:id', (c) => {
    const [found] = read([c.req.param('id')]);
    if (!found) throw new ApiError(404, 'not_found', 'Booking not found');
    return c.json({ booking: found });
  });

  app.post('/', async (c) => {
    const body = await readBookingBody(c, createBody);
    const key = c.req.header('Idempotency-Key');
    if (key !== undefined && !/^[a-zA-Z0-9-]{16,80}$/.test(key))
      throw new ApiError(400, 'invalid', 'Ungültiger Sendeschlüssel.');
    const hash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    const ctx = audit();
    const response = runBookingWrite(db, (tx) => {
      if (key) {
        const previous = tx
          .select()
          .from(bookingDelivery)
          .where(eq(bookingDelivery.key, key))
          .get();
        if (previous) {
          if (previous.requestHash !== hash)
            throw new ApiError(
              409,
              'idempotency_conflict',
              'Dieser Eintrag wurde bereits mit anderen Feldern gesendet.',
            );
          return JSON.parse(previous.responseJson) as Record<string, unknown>;
        }
      }
      // Explicit reference conflicts keep queued captures actionable, without leaking ids.
      const accountIds =
        body.type === 'transfer'
          ? [body.fromAccountId, body.toAccountId]
          : [
              body.accountId,
              ...(body.splits ?? []).flatMap((s) =>
                s.transferAccountId ? [s.transferAccountId] : [],
              ),
            ];
      for (const id of accountIds) requireOpen(id);
      const categoryIds =
        body.type === 'transfer'
          ? [body.categoryId]
          : [body.categoryId, ...(body.splits ?? []).map((s) => s.categoryId)];
      for (const id of key ? categoryIds : []) {
        if (
          id &&
          !tx
            .select({ id: category.id })
            .from(category)
            .where(and(eq(category.id, id), isNull(category.deletedAt)))
            .get()
        )
          throw new ApiError(
            409,
            'category_deleted',
            'Die Kategorie wurde gelöscht. Wähle eine andere Kategorie.',
          );
      }
      let result: Record<string, unknown>;
      if (body.type === 'transfer') {
        requireOpen(body.fromAccountId);
        requireOpen(body.toAccountId);
        const { bankStatus, bankLegs, ...input } = withoutType(body);
        const transfer = createTransfer(tx, defined(input), ctx, {
          manualCashBank: bankStatus === undefined ? {} : { bankStatus },
          ...(bankLegs ? { bankLegs } : {}),
        });
        result = {
          ...transfer,
          bookings: read([transfer.fromBookingId, transfer.toBookingId]),
          groupId: ctx.groupId,
        };
      } else {
        const { repeat, splits, categoryId, payeeName, ...columns } = withoutType(body);
        assertNotZero(body.amountCents, splits);
        if (payeeName && columns.payeeId)
          throw new ApiError(400, 'invalid', 'Empfänger entweder als Name oder Auswahl senden.');
        if (payeeName) {
          const name = payeeName.replace(/\s+/g, ' ').trim();
          const singleCategory =
            body.amountCents < 0 && (!splits || splits.length === 1)
              ? splits?.[0]?.contactId || splits?.[0]?.transferAccountId
                ? null
                : (splits?.[0]?.categoryId ?? categoryId)
              : null;
          columns.payeeId =
            tx
              .select({ id: payee.id })
              .from(payee)
              .where(and(isNull(payee.deletedAt), sql`lower(${payee.name}) = lower(${name})`))
              .get()?.id ??
            createPayee(tx, { name, defaultCategoryId: singleCategory ?? null }, ctx).id;
        }
        const lines = (
          splits ?? [{ categoryId: categoryId ?? null, amountCents: body.amountCents }]
        ).map((s) => defined(s) as SplitInput);
        if (columns.date > today() && lines.some((s) => s.contactId && s.amountCents > 0))
          throw new ApiError(
            422,
            'future_receipt',
            'Eine Rückzahlung von einem Kontakt braucht ein tatsächliches Zahlungsdatum.',
          );
        assertContactPayeeAndNote({
          amountCents: body.amountCents,
          payeeId: columns.payeeId,
          memo: columns.memo,
          splits: lines,
        });
        // One transaction: a refused booking must not leave a freshly created Auslagen category.
        const id = createBooking(
          tx,
          { ...defined(columns), splits: withAdvanceCategory(tx, lines, ctx) },
          ctx,
          { contactModel: true },
        );
        if (repeat) repeatFrom(tx, id, repeat, ctx);
        result = { id, bookings: read([id]), groupId: ctx.groupId };
      }
      result.savedAt = new Date().toISOString();
      if (key)
        tx.insert(bookingDelivery)
          .values({ key, requestHash: hash, responseJson: JSON.stringify(result) })
          .run();
      return result;
    });
    return c.json(response, 201);
  });

  app.patch('/:id', async (c) => {
    const id = c.req.param('id');
    const body = await readBookingBody(c, bookingPatch);
    const {
      repeat,
      unlockReconciled,
      unlockContactLinked,
      unlockLinkedRepayment,
      overrideReason,
      acceptInReview,
      splits,
      ...rest
    } = body;
    const key = c.req.header('Idempotency-Key');
    if (key !== undefined && !/^[a-zA-Z0-9-]{16,80}$/.test(key))
      throw new ApiError(400, 'invalid', 'Ungültiger Sendeschlüssel.');
    const hash = createHash('sha256').update(JSON.stringify({ id, body })).digest('hex');
    if (rest.accountId) requireOpen(rest.accountId);
    const ctx = audit();
    const result = runBookingWrite(db, (tx) => {
      if (key) {
        const previous = tx
          .select()
          .from(bookingDelivery)
          .where(eq(bookingDelivery.key, key))
          .get();
        if (previous) {
          if (previous.requestHash !== hash)
            throw new ApiError(
              409,
              'idempotency_conflict',
              'Dieser Eintrag wurde bereits mit anderen Feldern gesendet.',
            );
          return JSON.parse(previous.responseJson) as Record<string, unknown>;
        }
      }
      const patch: BookingPatch = {
        ...defined(rest),
        ...(splits
          ? {
              splits: withAdvanceCategory(
                tx,
                splits.map((s) => defined(s) as SplitInput),
                ctx,
              ),
            }
          : {}),
      };
      const previous = getBooking(tx, id);
      if (!previous) throw new ApiError(404, 'not_found', 'Die Buchung wurde nicht gefunden.');
      if (previous.amountCents !== 0) assertNotZero(patch.amountCents, patch.splits);
      // Stable signal for the offline queue: the booking was settled elsewhere meanwhile.
      if (acceptInReview && previous.status !== 'pending' && patch.status === 'confirmed')
        throw new ApiError(
          409,
          'booking_not_pending',
          'Nur eine vorgemerkte Buchung kann hier bestätigt werden.',
        );
      if (
        acceptInReview &&
        (previous.status !== 'pending' ||
          patch.status !== 'confirmed' ||
          // Prüfen may confirm together with the payee and category chosen in the row.
          Object.keys(patch).some((key) => !['status', 'payeeId', 'splits'].includes(key)) ||
          repeat)
      )
        throw new ApiError(
          409,
          'invalid_review_acceptance',
          'Nur eine vorgemerkte Buchung kann hier bestätigt werden.',
        );
      if (
        repeat &&
        !unlockReconciled &&
        (previous.status === 'reconciled' || bookingReviewedOn(tx, id))
      )
        throw new ReconciledLockedError([id]);
      if (
        (patch.date ?? previous.date) > today() &&
        (patch.splits ?? previous.splits).some((s) => s.contactId && s.amountCents > 0)
      )
        throw new ApiError(
          422,
          'future_receipt',
          'Eine Rückzahlung von einem Kontakt braucht ein tatsächliches Zahlungsdatum.',
        );
      if (unlockContactLinked)
        releaseLinkedAllocations(tx, id, patch, ctx, today(), {
          unlockOutlay: unlockReconciled ?? false,
          unlockRepayments: unlockLinkedRepayment ?? unlockReconciled ?? false,
          ...(overrideReason ? { reason: overrideReason } : {}),
        });
      updateBooking(tx, id, patch, ctx, {
        // A validated, status-only Prüfen acceptance can re-accept a previously released row.
        unlockReconciled: unlockReconciled === true || acceptInReview === true,
        contactModel: true,
        unlockContactLinked: unlockContactLinked ?? false,
      });
      // After the money guards, so their more specific refusals win. Content edits only: a status,
      // flag or date change never trips over older contact bookings (the transaction rolls back).
      if (
        patch.payeeId !== undefined ||
        patch.memo !== undefined ||
        patch.splits !== undefined ||
        patch.amountCents !== undefined
      )
        assertContactPayeeAndNote({
          amountCents: patch.amountCents ?? previous.amountCents,
          payeeId: patch.payeeId !== undefined ? patch.payeeId : previous.payeeId,
          memo: patch.memo !== undefined ? patch.memo : previous.memo,
          splits: patch.splits ?? previous.splits,
        });
      if (repeat) repeatFrom(tx, id, repeat, ctx);
      if (acceptInReview) recordBookingReview(tx, id, today(), ctx);
      if (
        unlockReconciled &&
        (repeat || Object.keys(patch).some((field) => field !== 'flag' && field !== 'memo'))
      )
        auditBookingOverride(
          tx,
          ctx,
          'update',
          overrideReason?.trim() || undefined,
          (repeat || patch.splits) &&
            (previous.status === 'reconciled' || bookingReviewedOn(tx, id))
            ? { id, reconciled: previous.status === 'reconciled' }
            : undefined,
        );
      const response = {
        bookings: read([id]),
        groupId: ctx.groupId,
        savedAt: new Date().toISOString(),
      };
      if (key)
        tx.insert(bookingDelivery)
          .values({ key, requestHash: hash, responseJson: JSON.stringify(response) })
          .run();
      return response;
    });
    return c.json(result);
  });

  app.delete('/:id', (c) => {
    const id = c.req.param('id');
    const { unlock, unlockLinked, unlockLinkedRepayment, overrideReason, previewRevision } =
      readQuery(c, bookingDeleteQuery);
    if (!getBooking(db, id)) throw new ApiError(404, 'not_found', 'Booking not found');
    const ctx = audit();
    runInTransaction(db, (tx) => {
      if (previewRevision && deletePreview(tx, [id]).revision !== previewRevision)
        throw new ApiError(
          409,
          'stale_delete_preview',
          'Die Buchung wurde geändert. Bitte erneut prüfen.',
        );
      if (unlockLinked !== undefined)
        releaseLinkedAllocations(tx, id, 'delete', ctx, today(), {
          unlockOutlay: unlock !== undefined,
          unlockRepayments:
            unlockLinkedRepayment === undefined
              ? unlock !== undefined
              : unlockLinkedRepayment === '1',
          ...(overrideReason ? { reason: overrideReason } : {}),
        });
      deleteBooking(tx, id, ctx, {
        unlockReconciled: unlock !== undefined,
        unlockContactLinked: unlockLinked !== undefined,
      });
      if (unlock !== undefined)
        auditBookingOverride(tx, ctx, 'delete', overrideReason?.trim() || undefined);
    });
    return c.json({ deleted: id, groupId: ctx.groupId });
  });

  app.post('/:id/transfer', async (c) => {
    const id = c.req.param('id');
    const body = await readBookingBody(
      c,
      z
        .object({
          targetAccountId: z.string().min(1).max(200),
          counterpartId: z.string().min(1).max(200).optional(),
          feeCents: z.number().int().positive().optional(),
          feeCategoryId: z.string().min(1).max(200).optional(),
        })
        .strict(),
    );
    if (!getBooking(db, id)) throw new ApiError(404, 'not_found', 'Buchung nicht gefunden.');
    try {
      return c.json(
        markBankBookingTransfer(db, id, body.targetAccountId, null, audit(), body.counterpartId, {
          date: today(),
          feeCents: body.feeCents,
          feeCategoryId: body.feeCategoryId,
        }),
      );
    } catch (error) {
      if (!(error instanceof AmbiguousBankTransferError)) throw error;
      return c.json(
        {
          error: 'ambiguous_bank_transfer',
          message: error.message,
          bookingIds: error.candidates.map((candidate) => candidate.id),
          candidates: error.candidates,
        },
        409,
      );
    }
  });

  app.post('/link-transfer', async (c) => {
    const body = await readBody(
      c,
      z.object({ ids: z.tuple([z.string().min(1).max(200), z.string().min(1).max(200)]) }).strict(),
    );
    return c.json(linkBookings(db, body.ids, audit()));
  });

  // Complete native selected-row facts; this does not authorize a later write or preview deletion.
  app.post('/selection', async (c) => {
    const body = await readBody(
      c,
      z.object({ ids: z.array(z.string().min(1).max(200)).min(1).max(500) }).strict(),
    );
    return c.json(readBookingBulkSelection(db, body.ids));
  });

  // Same ownership reader, with the owner-approved delete exception for whole transfer pairs.
  const deletePreview = (tx: Executor, requested: string[]) => {
    const ids = [...new Set(requested)].sort();
    const components = new Map<string, string[]>();
    for (const id of ids)
      if (!components.has(id)) {
        const component = connectedTransferBookings(tx, id);
        for (const member of component) components.set(member, component);
      }
    const affectedIds = [...components.keys()].sort();
    if (affectedIds.length > 500)
      throw new ApiError(
        422,
        'invalid',
        'Höchstens 500 Buchungsseiten einschließlich Umbuchungen auswählen.',
      );
    const selection = readBookingBulkSelection(tx, ids, 'delete');
    const affected = readBookingBulkSelection(tx, affectedIds, 'delete');
    const byId = new Map(affected.items.map((item) => [item.id, item]));
    const skipped: { id: string; reason: BookingBulkReason; booking?: BookingBulkItem }[] = [];
    const eligibleIds: string[] = [];
    for (const id of affectedIds) {
      const booking = byId.get(id);
      // A protected or unavailable side excludes the entire pair, even when not selected.
      const legs = components.get(id)!;
      const reason = legs
        .map((leg) => byId.get(leg)?.reason ?? (byId.has(leg) ? null : ('not_found' as const)))
        .find((value) => value !== null);
      if (reason) skipped.push({ id, reason, ...(booking ? { booking } : {}) });
      else eligibleIds.push(id);
    }
    const eligible = readBookingBulkSelection(tx, eligibleIds, 'delete');
    // Any audited write, including Undo, conservatively invalidates this confirmation (ABA fence).
    // Full current row/split snapshots stay inside the hash; no raw source snapshots leave the API.
    const head =
      tx.get<{ ordinal: string; id: string }>(
        sql`SELECT CAST(rowid AS TEXT) AS ordinal,id FROM audit_log ORDER BY rowid DESC LIMIT 1`,
      ) ?? null;
    const source = affectedIds.map((id) => getBooking(tx, id));
    const transferPairs = new Set(
      source.flatMap((row) =>
        row
          ? [row.transferId, ...row.splits.map((split) => split.transferId)].filter(
              (id): id is string => !!id,
            )
          : [],
      ),
    ).size;
    const revision = createHash('sha256')
      .update(JSON.stringify(['booking-delete-v1', ids, affectedIds, head, source, affected]))
      .digest('hex');
    return {
      ids,
      affectedIds,
      affectedTotals: affected.totals,
      selection,
      eligibleIds,
      eligibleTotals: eligible.totals,
      skipped,
      revision,
      transferPairs,
    };
  };
  app.post('/delete-preview', async (c) => {
    const { ids } = await readBody(
      c,
      z.object({ ids: z.array(z.string().min(1).max(200)).min(1).max(500) }).strict(),
    );
    return c.json(runInTransaction(db, (tx) => deletePreview(tx, ids)));
  });
  app.post('/note-preview', async (c) => {
    const body = await readBody(c, notePreviewBody);
    return c.json(runInTransaction(db, (tx) => bookingNotePreview(tx, body.ids, body.memo)));
  });
  const fieldPreview = (tx: Executor, ids: string[], change: BookingFieldChange) => {
    if (
      change.field === 'payeeId' &&
      change.payeeId !== null &&
      !tx
        .select({ id: payee.id })
        .from(payee)
        .where(and(eq(payee.id, change.payeeId), isNull(payee.deletedAt)))
        .get()
    )
      throw new ApiError(400, 'unknown_payee', 'Der Empfänger existiert nicht.');
    return bookingFieldPreview(tx, ids, change);
  };
  app.post('/date-preview', async (c) => {
    const body = await readBody(c, datePreviewBody);
    return c.json(
      runInTransaction(db, (tx) => fieldPreview(tx, body.ids, { field: 'date', date: body.date })),
    );
  });
  app.post('/payee-preview', async (c) => {
    const body = await readBody(c, payeePreviewBody);
    return c.json(
      runInTransaction(db, (tx) =>
        fieldPreview(tx, body.ids, { field: 'payeeId', payeeId: body.payeeId }),
      ),
    );
  });
  /**
   * Bulk edit or delete for the multi-select: one audit group, so one undo. A booking that cannot
   * take the change is skipped and reported with a reason code, the rest goes through. Both legs
   * of a transfer in one selection are one Umbuchung: a delete takes the pair once (the second leg
   * counts as changed), a category is refused for both with `transfer_pair`.
   */
  app.post('/bulk', async (c) => {
    const body = await readBody(c, bulkBody);
    const ctx = audit();
    const change: BookingFieldChange | null =
      body.action !== 'update'
        ? null
        : body.set.memo !== undefined
          ? { field: 'memo', memo: body.set.memo }
          : body.set.date !== undefined
            ? { field: 'date', date: body.set.date }
            : body.set.payeeId !== undefined
              ? { field: 'payeeId', payeeId: body.set.payeeId }
              : null;
    if (change) {
      const patch: BookingPatch =
        change.field === 'memo'
          ? { memo: change.memo }
          : change.field === 'date'
            ? { date: change.date }
            : { payeeId: change.payeeId };
      const result = runInTransaction(db, (tx) => {
        const preview = fieldPreview(tx, body.ids, change);
        if (!body.previewRevision || preview.revision !== body.previewRevision)
          throw new ApiError(
            409,
            'stale_note_preview',
            'Die Auswahl wurde geändert. Bitte die Änderung erneut prüfen.',
          );
        // Only exclusions acknowledged in this exact preview are skipped. Any writer failure
        // rolls back every eligible row and its audit entries, without per-row catch/continue.
        for (const id of preview.changed)
          updateBooking(tx, id, patch, ctx, { unlockReconciled: false });
        return {
          changed: preview.changed,
          skipped: [
            ...preview.skipped,
            ...preview.unchanged.map((id) => ({
              id,
              reason: 'unchanged' as const,
              message: 'Already in the requested state',
            })),
          ],
          transferPairs: 0,
          groupId: ctx.groupId,
        };
      });
      return c.json(result);
    }
    const ids = [...new Set(body.ids)];
    const selected = new Set(ids);
    const changed: string[] = [];
    const skipped: {
      id: string;
      reason: BulkSkipReason;
      message: string;
      booking?: BookingBulkItem;
    }[] = [];
    /** Legs deleted together with an earlier id of this request. */
    const goneWith = new Set<string>();
    const pairedLegs = new Set<string>();
    let transferPairs = 0;
    runInTransaction(db, (tx) => {
      // One locked transaction snapshot for the batch; metadata updates below cannot create
      // cross-row financial owners. Ordinary writers still check current invariants per item.
      const deletion = body.action === 'delete' ? deletePreview(tx, ids) : null;
      if (
        deletion &&
        body.action === 'delete' &&
        body.previewRevision &&
        deletion.revision !== body.previewRevision
      )
        throw new ApiError(
          409,
          'stale_delete_preview',
          'Die Auswahl wurde geändert. Bitte die Löschvorschau neu laden und erneut bestätigen.',
        );
      const deleteSkips = new Map(deletion?.skipped.map((item) => [item.id, item]) ?? []);
      const selection = body.action === 'update' ? readBookingBulkSelection(tx, ids) : null;
      const eligibility = new Map(selection?.items.map((item) => [item.id, item]) ?? []);
      for (const id of ids) {
        if (goneWith.has(id)) {
          changed.push(id);
          continue;
        }
        try {
          runInTransaction(tx, (inner) => {
            const current = getBooking(inner, id);
            if (!current) throw new Skip('not_found', 'Booking not found');
            const partners = (
              body.action === 'delete'
                ? connectedTransferBookings(inner, id)
                : relatedTransferBookings(inner, id)
            ).filter((leg) => leg !== id);
            const paired = deletion
              ? partners.length > 0
              : partners.some((leg) => selected.has(leg));
            if (paired && !pairedLegs.has(id)) transferPairs += 1;
            if (paired) for (const leg of [id, ...partners]) pairedLegs.add(leg);
            const options = { unlockReconciled: deletion ? false : body.unlockReconciled };
            if (body.action === 'delete') {
              const skip = deleteSkips.get(id);
              // Retain the legacy trade rejection code; eligibility and protection are identical.
              if (skip)
                throw new Skip(
                  !body.previewRevision && skip.reason === 'linked_trade' ? 'invalid' : skip.reason,
                  'Protected or linked booking left unchanged',
                );
              deleteBooking(inner, id, ctx, options);
              for (const leg of partners) goneWith.add(leg);
              return;
            }
            const { categoryId, flag, status, projectId } = body.set;
            const patch: BookingPatch = defined({
              flag: flag !== current.flag ? flag : undefined,
              status: status !== current.status ? status : undefined,
              projectId: projectId !== current.projectId ? projectId : undefined,
            });
            if (categoryId !== undefined) {
              const [only] = current.splits;
              if (current.transferId || current.splits.some((s) => s.transferId)) {
                throw new Skip(
                  paired ? 'transfer_pair' : 'transfer',
                  'A transfer leg takes no category in a bulk edit',
                );
              }
              if (!only || current.splits.length !== 1)
                throw new Skip('split', 'Only single-split bookings take a category');
              if (only.categoryId !== categoryId)
                patch.splits = [
                  {
                    categoryId,
                    amountCents: only.amountCents,
                    memo: only.memo,
                    contactId: only.contactId,
                    incomeTypeId: only.incomeTypeId,
                  },
                ];
            }
            const item = eligibility.get(id);
            if (!item) throw new Skip('not_found', 'Booking not found');
            if (item.reason)
              throw new Skip(item.reason, 'Protected or linked booking left unchanged');
            if (Object.keys(patch).length === 0)
              throw new Skip('unchanged', 'Already in the requested state');
            // Bulk has no unlock path, even for otherwise free metadata such as flags.
            updateBooking(inner, id, patch, ctx, { unlockReconciled: false });
          });
          changed.push(id);
        } catch (error) {
          const reason: BulkSkipReason =
            error instanceof Skip
              ? error.reason
              : error instanceof ReconciledLockedError
                ? 'reconciled_locked'
                : 'invalid';
          skipped.push({
            id,
            reason,
            message: error instanceof Skip ? error.message : errorAnswer(error).body.message,
            ...(deleteSkips.get(id)?.booking
              ? { booking: deleteSkips.get(id)!.booking! }
              : eligibility.get(id)
                ? { booking: eligibility.get(id)! }
                : {}),
          });
        }
      }
      if (deletion) {
        for (const id of goneWith) if (!changed.includes(id)) changed.push(id);
        transferPairs = deletion.transferPairs;
      }
    });
    return c.json({ changed, skipped, transferPairs, groupId: ctx.groupId });
  });

  return app;
}
