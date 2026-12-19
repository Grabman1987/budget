import {
  acceptRecurringSuggestion,
  dismissRecurringSuggestion,
  recurringSuggestions,
  addExpectedVersion,
  acknowledgeIncomeReceipt,
  incomeReceiptCandidates,
  account,
  createBooking,
  createTransfer,
  ensureAdvanceCategory,
  expectedOccurrence,
  expectedPayment,
  runInTransaction,
  createExpectedPayment,
  deleteExpectedPayment,
  pauseExpectedPayment,
  endExpectedPayment,
  linkOccurrence,
  listExpectedPayments,
  listExpectedVersions,
  markOccurrenceMissed,
  matchOccurrences,
  monthIncomeBooked,
  refreshOccurrences,
  readPaymentsPreview,
  readPaymentDetail,
  restoreExpectedPayment,
  skipOccurrence,
  unlinkOccurrence,
  unskipOccurrence,
  moveOccurrence,
  unbookedAccountOccurrences,
  unlinkedTransferCredits,
  occurrenceHorizon,
  updateExpectedPayment,
  upcoming,
  type Db,
  type ExpectedPaymentInput,
  type ExpectedPaymentPatch,
  type VersionInput,
} from '@budget/db';
import { and, eq, isNull } from 'drizzle-orm';
import { monthOf } from '@budget/domain';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { ACTOR, ApiError, defined, readBody, readQuery } from './http';
import {
  expectedCreate,
  expectedBookBody,
  expectedMoveBody,
  expectedIncomeQuery,
  expectedLinkBody,
  expectedListQuery,
  expectedOccurrencesQuery,
  expectedPatch,
  expectedSkipBody,
  expectedVersionCreate,
  expectedPauseBody,
  expectedEndBody,
  expectedDeleteQuery,
} from './schemas';

/** Expected payments (Erwartete Zahlungen): payments, versions, occurrences, matching. */
export function expectedRoutes(db: Db, today: () => string): Hono {
  const app = new Hono();
  const audit = () => ({ actor: ACTOR, groupId: randomUUID() });
  // The worker (P4) calls this as well; `system` marks the automatic runs in the change log.
  const system = () => ({ actor: 'system', groupId: randomUUID() });

  app.get('/', (c) => {
    const { deleted } = readQuery(c, expectedListQuery);
    return c.json({
      payments: listExpectedPayments(db, today(), { includeDeleted: deleted === '1' }),
    });
  });

  app.post('/', async (c) => {
    const { amountCents, amountMaxCents, currency, validFrom, ...fields } = await readBody(
      c,
      expectedCreate,
    );
    const version: VersionInput = defined({
      validFrom: validFrom ?? fields.startDate ?? `${monthOf(today())}-01`,
      amountCents,
      amountMaxCents,
      currency,
    });
    const result = createExpectedPayment(
      db,
      defined<ExpectedPaymentInput>(fields),
      version,
      audit(),
      today(),
    );
    return c.json(result, 201);
  });

  // Fixed paths before `/:id`.
  app.get('/register-next', (c) => {
    const now = today();
    const to = occurrenceHorizon(now).to;
    const payments = listExpectedPayments(db, now);
    const accountIds = [...new Set(payments.flatMap((p) => (p.accountId ? [p.accountId] : [])))];
    const seen = new Set<string>();
    const occurrences = accountIds
      .flatMap((id) => unbookedAccountOccurrences(db, id, now, now, to))
      .filter((o) => {
        if (seen.has(o.paymentId)) return false;
        seen.add(o.paymentId);
        return true;
      });
    return c.json({ occurrences });
  });
  app.get('/year-preview', (c) => c.json(readPaymentsPreview(db, today())));
  // Detected recurring bookings without an expected payment: read-only until accepted.
  app.get('/suggestions', (c) => c.json({ suggestions: recurringSuggestions(db, today()) }));
  app.post('/suggestions/:id/accept', (c) =>
    c.json(acceptRecurringSuggestion(db, c.req.param('id'), audit(), today()), 201),
  );
  app.post('/suggestions/:id/dismiss', (c) =>
    c.json(dismissRecurringSuggestion(db, c.req.param('id'), audit(), today())),
  );
  app.get('/occurrences', (c) => {
    const { from, to, kind, includeSkipped } = readQuery(c, expectedOccurrencesQuery);
    if (to < from) throw new ApiError(400, 'invalid', '`to` must not be before `from`');
    return c.json({
      occurrences: upcoming(
        db,
        from,
        to,
        defined({ kind, includeSkipped: includeSkipped === '1' }),
      ),
    });
  });

  app.post('/occurrences/:id/link', async (c) => {
    const { bookingId } = await readBody(c, expectedLinkBody);
    return c.json(linkOccurrence(db, c.req.param('id'), bookingId, audit()));
  });

  // Explicit owner capture: booking and occurrence link share one transaction and undo group.
  app.post('/occurrences/:id/book', async (c) => {
    const body = await readBody(c, expectedBookBody);
    const now = today();
    const ctx = audit();
    const result = runInTransaction(db, (tx) => {
      const row = tx
        .select({ dueDate: expectedOccurrence.dueDate })
        .from(expectedOccurrence)
        .where(
          and(eq(expectedOccurrence.id, c.req.param('id')), isNull(expectedOccurrence.deletedAt)),
        )
        .get();
      if (!row) throw new ApiError(404, 'not_found', 'Dieser Termin ist nicht vorhanden.');
      const occurrence = upcoming(tx, row.dueDate, row.dueDate, { includeSkipped: true }).find(
        (o) => o.occurrenceId === c.req.param('id'),
      );
      if (!occurrence) throw new ApiError(404, 'not_found', 'Diese Zahlung ist nicht vorhanden.');
      if (occurrence.bookingId || occurrence.status !== 'expected')
        throw new ApiError(
          409,
          'occurrence_unavailable',
          'Dieser Termin wurde bereits bearbeitet.',
        );
      const date = body.date ?? now;
      if (date !== now && date !== row.dueDate)
        throw new ApiError(422, 'invalid', 'Wähle heute oder das Fälligkeitsdatum.');
      const acct = occurrence.accountId
        ? tx
            .select()
            .from(account)
            .where(and(eq(account.id, occurrence.accountId), isNull(account.deletedAt)))
            .get()
        : null;
      if (!acct || acct.closedAt)
        throw new ApiError(409, 'account_closed', 'Wähle ein offenes Konto.');
      if (
        !unbookedAccountOccurrences(tx, acct.id, now, row.dueDate, row.dueDate).some(
          (o) => o.occurrenceId === occurrence.occurrenceId,
        )
      )
        throw new ApiError(
          409,
          'occurrence_unavailable',
          'Für diesen Termin gibt es bereits eine passende Buchung.',
        );
      if (acct.currency !== occurrence.currency)
        throw new ApiError(
          422,
          'invalid',
          'Erfasse die Zahlung mit dem tatsächlichen Wechselkurs im Buchungsdialog.',
        );
      const payment = tx
        .select()
        .from(expectedPayment)
        .where(eq(expectedPayment.id, occurrence.paymentId))
        .get()!;
      if (payment.targetAccountId) {
        if (unlinkedTransferCredits(tx).has(`${payment.id}|${row.dueDate}`))
          throw new ApiError(
            409,
            'occurrence_unavailable',
            'Der Zugang ist auf dem Zielkonto schon gebucht. Verbinde ihn dort mit dem Abgang.',
          );
        // Both legs at once: a transfer is no spending (#1456).
        const onBudget = (id: string) =>
          tx.select({ on: account.onBudget }).from(account).where(eq(account.id, id)).get()?.on;
        const moved = createTransfer(
          tx,
          {
            fromAccountId: acct.id,
            toAccountId: payment.targetAccountId,
            date,
            amountCents: -occurrence.amountCents,
            categoryId:
              acct.onBudget === onBudget(payment.targetAccountId) ? null : occurrence.categoryId,
            payeeId: occurrence.payeeId,
            memo: payment.note ?? occurrence.name,
            status: 'confirmed',
          },
          ctx,
        );
        linkOccurrence(tx, occurrence.occurrenceId, moved.fromBookingId, ctx);
        return { bookingId: moved.fromBookingId, groupId: ctx.groupId };
      }
      const contactShare = occurrence.contactId ? occurrence.contactShareCents : 0;
      const splits = [
        ...(contactShare
          ? [
              {
                amountCents: contactShare,
                categoryId: ensureAdvanceCategory(tx, ctx),
                contactId: occurrence.contactId,
              },
            ]
          : []),
        ...(occurrence.amountCents !== contactShare
          ? [
              {
                amountCents: occurrence.amountCents - contactShare,
                categoryId: occurrence.categoryId,
                incomeTypeId: occurrence.incomeTypeId,
              },
            ]
          : []),
      ];
      const bookingId = createBooking(
        tx,
        {
          accountId: acct.id,
          date,
          amountCents: occurrence.amountCents,
          currency: occurrence.currency,
          payeeId: occurrence.payeeId,
          memo: payment.note ?? occurrence.name,
          status: 'confirmed',
          splits,
        },
        ctx,
      );
      linkOccurrence(tx, occurrence.occurrenceId, bookingId, ctx);
      return { bookingId, groupId: ctx.groupId };
    });
    return c.json(result, 201);
  });
  app.post('/occurrences/:id/unlink', (c) =>
    c.json(unlinkOccurrence(db, c.req.param('id'), audit(), today())),
  );
  app.post('/occurrences/:id/missed', (c) =>
    c.json(markOccurrenceMissed(db, c.req.param('id'), audit())),
  );
  // Bring a skipped (gestrichen) occurrence back into the plan.
  app.post('/occurrences/:id/unskip', (c) =>
    c.json(unskipOccurrence(db, c.req.param('id'), audit(), today())),
  );
  // Move one open occurrence to another day; the rule stays (#1360).
  app.post('/occurrences/:id/move', async (c) => {
    const body = await readBody(c, expectedMoveBody);
    return c.json(moveOccurrence(db, c.req.param('id'), body.date, audit(), today()));
  });

  app.get('/income', (c) =>
    c.json(monthIncomeBooked(db, today(), readQuery(c, expectedIncomeQuery).month)),
  );

  app.post('/refresh', (c) => {
    const ctx = system();
    const now = today();
    const refresh = refreshOccurrences(db, now, ctx);
    const match = matchOccurrences(db, now, ctx);
    return c.json({ refresh, match, groupId: ctx.groupId });
  });

  // Session guard and no-store policy are inherited from /api; this route never refreshes.
  app.get('/:id/detail', (c) => c.json(readPaymentDetail(db, c.req.param('id'), today())));

  app.patch('/:id', async (c) => {
    const patch = await readBody(c, expectedPatch);
    return c.json(
      updateExpectedPayment(
        db,
        c.req.param('id'),
        defined<ExpectedPaymentPatch>(patch),
        audit(),
        today(),
      ),
    );
  });
  app.post('/:id/pause', async (c) => {
    const { throughDate, reviewToken } = await readBody(c, expectedPauseBody);
    return c.json(
      pauseExpectedPayment(db, c.req.param('id'), throughDate, reviewToken, audit(), today()),
    );
  });
  app.post('/:id/end', async (c) => {
    const { fromDate, reviewToken } = await readBody(c, expectedEndBody);
    return c.json(
      endExpectedPayment(db, c.req.param('id'), fromDate, reviewToken, audit(), today()),
    );
  });
  app.delete('/:id', (c) =>
    c.json(
      deleteExpectedPayment(
        db,
        c.req.param('id'),
        audit(),
        today(),
        readQuery(c, expectedDeleteQuery).reviewToken,
      ),
    ),
  );
  app.post('/:id/restore', (c) =>
    c.json(restoreExpectedPayment(db, c.req.param('id'), audit(), today())),
  );

  // Skip one occurrence in the plan without touching the rule (also one not materialised yet).
  app.get('/:id/receipt-candidates', (c) => {
    const { dueDate } = readQuery(c, expectedSkipBody);
    return c.json({ candidates: incomeReceiptCandidates(db, c.req.param('id'), dueDate, today()) });
  });
  app.post('/:id/acknowledge-receipt', async (c) => {
    const { dueDate, bookingId } = await readBody(
      c,
      expectedSkipBody.extend(expectedLinkBody.shape),
    );
    return c.json(
      acknowledgeIncomeReceipt(db, c.req.param('id'), dueDate, bookingId, audit(), today()),
    );
  });

  app.post('/:id/skip', async (c) => {
    const { dueDate } = await readBody(c, expectedSkipBody);
    return c.json(skipOccurrence(db, c.req.param('id'), dueDate, audit(), today()));
  });

  app.get('/:id/versions', (c) =>
    c.json({ versions: listExpectedVersions(db, c.req.param('id')) }),
  );
  app.post('/:id/versions', async (c) => {
    const input = await readBody(c, expectedVersionCreate);
    const result = addExpectedVersion(
      db,
      c.req.param('id'),
      defined<VersionInput>(input),
      audit(),
      today(),
    );
    return c.json(result, 201);
  });

  return app;
}
