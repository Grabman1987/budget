import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, eq, gt, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import {
  bookedBalance,
  candidateMatches,
  ConflictError,
  createBooking,
  assignmentPatch,
  learnBankPayee,
  learnInboxAssignment,
  linkReceipt,
  markBankBookingTransfer,
  readAssignmentCandidate,
  bookingIncomeDefault,
  importBooking,
  prefillImportedBooking,
  linkImportedOwnTransfer,
  linkBankReference,
  matchOccurrences,
  unlinkedBankTargets,
  createEntity,
  getEntity,
  updateEntity,
  EntityNotFoundError,
  insertTracked as insertUnwrapped,
  restoreBooking,
  updateBooking,
  schema,
  updateTracked as updateUnwrapped,
  runInTransaction,
  withGroup,
  writesHeld,
  type BookingPatch,
  type Db,
  type Executor,
  readInbox,
  filterBankSourceInbox,
} from '@budget/db';
import {
  bankTransactionKeys,
  bankFetchFrom,
  addDays,
  BANK_AUTO_LINK_DAYS,
  BANK_MATCH_DAYS,
  type BankLineMatch,
  type BankTransaction,
  matchBankLines,
  cents,
  consentNeedsAttention,
  formatEuro,
  nextBankRun,
  nextBankRequestDay,
  todayInVienna,
  assignmentActionsSchema,
  type AssignmentActions,
} from '@budget/domain';
import { BankError, type BankProvider } from './provider';
import type { bankSecretBox } from './secrets';

const {
  bankSyncConsent: consent,
  bankSyncAccount: link,
  bankSyncCandidate: candidate,
  inboxItem,
  account,
  booking,
} = schema;
/** Longest consent we ever request (180 days); a longer reported validity is capped to it. */
const MAX_CONSENT_SECONDS = 15_552_000;
/** ISO 4217 "no currency": a multi-currency account (e.g. PayPal); each line carries its own. */
const MULTI_CURRENCY = 'XXX';
const AMBIGUOUS_NOTE = ' · Mehrdeutige Zuordnung, bitte eine Buchung auswählen';
const LEGACY_AMBIGUOUS_NOTE = ' · Mehrere passende vorhandene Buchungen, bitte eine auswählen';
const needsAmbiguousReview = (detail: string | null) =>
  detail?.endsWith(AMBIGUOUS_NOTE) || detail?.endsWith(LEGACY_AMBIGUOUS_NOTE);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const system = { actor: 'bank-sync' };
// Standalone protocol/status writes need the same atomic row+audit contract as grouped ledger writes.
const insertTracked: typeof insertUnwrapped = (db, table, values, ctx) =>
  runInTransaction(db, (tx) => insertUnwrapped(tx, table, values, ctx));
const updateTracked: typeof updateUnwrapped = (db, table, key, patch, ctx, action) =>
  runInTransaction(db, (tx) => updateUnwrapped(tx, table, key, patch, ctx, action));

function stagedTransactionKeys(
  db: Executor,
  accountId: string,
  rows: readonly BankTransaction[],
): (string | null)[] {
  const keys: (string | null)[] = bankTransactionKeys(rows).map(hash);
  const byReference = new Map<string, number[]>();
  rows.forEach(({ reference }, index) => {
    if (!reference) return;
    const indices = byReference.get(reference);
    if (indices) indices.push(index);
    else byReference.set(reference, [index]);
  });
  for (const indices of byReference.values()) {
    // A single authorization and settlement can share a reference in an overlapping fetch.
    if (indices.length !== 2) continue;
    const pending = indices.find((index) => rows[index]!.bankStatus === 'pending');
    const booked = indices.find((index) => rows[index]!.bankStatus !== 'pending');
    if (pending === undefined || booked === undefined) continue;
    if (
      rows[pending]!.currency !== rows[booked]!.currency ||
      rows[pending]!.amountCents < 0 !== rows[booked]!.amountCents < 0
    )
      continue;

    const referenceKey = hash(bankTransactionKeys([rows[booked]!])[0]!);
    const staged = db
      .select()
      .from(candidate)
      .where(
        and(
          eq(candidate.accountId, accountId),
          inArray(candidate.dedupeKey, [referenceKey, keys[pending]!, keys[booked]!]),
        ),
      )
      .all();
    // A reused reference alone cannot distinguish two bank lines from one transition.
    // Require an existing reference identity matching the corresponding snapshot.
    const [known] = staged;
    if (staged.length !== 1 || known?.dedupeKey !== referenceKey) continue;
    const snapshot = rows[known.bankStatus === 'pending' ? pending : booked]!;
    if (
      known.date !== snapshot.date ||
      known.amountCents !== snapshot.amountCents ||
      known.currency !== snapshot.currency ||
      known.memo !== snapshot.memo ||
      known.rawPayee !== (snapshot.rawPayee ?? null)
    )
      continue;
    keys[pending] = null;
    keys[booked] = referenceKey;
  }
  return keys;
}

export class BankSync {
  constructor(
    readonly db: Db,
    readonly provider: BankProvider,
    readonly box: ReturnType<typeof bankSecretBox>,
    readonly origin: string,
    readonly clock: () => Date = () => new Date(),
  ) {}

  private bookedToLedger(db: Executor, id: string) {
    return getEntity(db, schema.appSetting, 'bank.booked_to_ledger:' + id)?.value !== 'false';
  }

  setPolicy(id: string, bookedToLedger: boolean) {
    return this.db.transaction((tx) => {
      const row = tx.select().from(consent).where(eq(consent.id, id)).get();
      if (!row) throw new EntityNotFoundError('bank_sync_consent', id);
      if (row.leaseUntil && row.leaseUntil > this.clock().toISOString())
        throw new ConflictError('Der Abruf läuft noch.');
      const key = 'bank.booked_to_ledger:' + id;
      const ctx = withGroup({ actor: 'owner' });
      const value = String(bookedToLedger);
      if (getEntity(tx, schema.appSetting, key))
        updateEntity(tx, schema.appSetting, key, { value }, ctx);
      else createEntity(tx, schema.appSetting, { id: key, value }, ctx);
      return { groupId: ctx.groupId };
    });
  }

  /**
   * Post booked bank lines to the ledger. A line first looks for the booking the owner (or the
   * migration) already made; only without any match it becomes a new unchecked booking.
   * Ambiguity leaves the line open in the inbox for the owner. Separates the replayable ledger
   * audit from the irreversible provider protocol history.
   */
  private postBooked(
    tx: Executor,
    ids: readonly string[],
    sourceId: string,
    options: {
      audit?: { actor: string; groupId: string };
      maxBookings?: number;
    } = {},
  ) {
    // An explicit operator replay overrides the connection policy, never the matching rules.
    const post = options.audit !== undefined || this.bookedToLedger(tx, sourceId);
    const ctx = withGroup(options.audit ?? system);
    let created = 0;
    const resolve = (id: string, resolution: string) =>
      updateTracked(
        tx,
        inboxItem,
        [id],
        { resolvedAt: this.clock().toISOString(), resolution },
        ctx,
      );
    const fresh: (typeof candidate.$inferSelect)[] = [];
    const linked = new Set<string>();
    for (const id of new Set(ids)) {
      const row = tx.select().from(candidate).where(eq(candidate.id, id)).get();
      const item = tx.select().from(inboxItem).where(eq(inboxItem.id, id)).get();
      if (!row || row.bankStatus !== 'booked' || !item || item.resolvedAt) continue;
      const known = tx
        .select({ id: booking.id })
        .from(booking)
        .where(
          and(
            eq(booking.accountId, row.accountId),
            eq(booking.importKey, 'bank-sync:' + row.dedupeKey),
            // An undone booking is no longer "taken over"; the line is matched again below.
            isNull(booking.deletedAt),
          ),
        )
        .get();
      if (known) resolve(id, 'Kontowirksam übernommen: ' + known.id);
      else fresh.push(row);
    }
    const matches = new Map<string, BankLineMatch>();
    for (const accountId of new Set(fresh.map((r) => r.accountId))) {
      const rows = fresh.filter((r) => r.accountId === accountId);
      const dates = rows.map((r) => r.date).sort();
      const found = matchBankLines(
        rows.map((r) => ({
          key: r.id,
          accountId: r.accountId,
          date: r.date,
          amountCents: r.amountCents,
          currency: r.currency,
        })),
        unlinkedBankTargets(
          tx,
          accountId,
          addDays(dates[0]!, -BANK_AUTO_LINK_DAYS),
          addDays(dates[dates.length - 1]!, BANK_AUTO_LINK_DAYS),
        ),
      );
      for (const [key, value] of found) matches.set(key, value);
    }
    for (const row of fresh) {
      const match = matches.get(row.id) ?? { kind: 'none' as const };
      const item = tx.select().from(inboxItem).where(eq(inboxItem.id, row.id)).get()!;
      const needsReview = needsAmbiguousReview(item.detail);
      // A later sync cannot resolve a previously ambiguous claim on the owner's behalf.
      if (needsReview) continue;
      if (match.kind === 'linked') {
        linked.add(row.id);
        linkBankReference(tx, match.bookingId, row, ctx);
        resolve(row.id, 'Mit vorhandener Buchung verknüpft: ' + match.bookingId);
      } else if (match.kind === 'ambiguous') {
        // Stays open: the owner picks the booking (inbox: "Passende Buchung").
        updateTracked(
          tx,
          inboxItem,
          [row.id],
          { detail: (item.detail ?? '') + AMBIGUOUS_NOTE },
          ctx,
        );
      } else if (post && created < (options.maxBookings ?? Infinity)) {
        const result = importBooking(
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
            status: 'pending',
            incomeNextMonth: false,
            splits: [{ amountCents: row.amountCents, categoryId: null }],
          },
          ctx,
        );
        if (result.created) {
          created++;
          // An own account named by its full IBAN is a transfer; otherwise payee and category.
          if (!linkImportedOwnTransfer(tx, result.id, ctx, row.counterpartyIban))
            prefillImportedBooking(tx, result.id, ctx, row.counterpartyIban);
        }
        // The unchecked booking is itself the open task (inbox booking row with confirm / merge).
        resolve(row.id, 'Als ungeprüfte Buchung angelegt, bitte prüfen: ' + result.id);
      }
    }
    return linked;
  }

  /** Operator-only recovery of old BOOK candidates; never contacts the provider or changes policy. */
  postExistingBooked(options: { apply?: boolean; maxBookings?: number; sourceId?: string } = {}) {
    const maxBookings = options.maxBookings ?? 25;
    if (!Number.isSafeInteger(maxBookings) || maxBookings < 1)
      throw new Error('--max-bookings must be a positive safe integer');
    if (writesHeld(this.db))
      throw new ConflictError('Schreibzugriffe sind vorübergehend gesperrt.');
    const ctx = withGroup({ actor: 'operator' });
    type Result = {
      created: number;
      linked: number;
      resolved: number;
      remaining: number;
      groupId: string;
    };
    class DryRun extends Error {
      constructor(readonly result: Result) {
        super('dry run');
      }
    }
    try {
      return this.db.transaction((tx) => {
        if (options.sourceId && !tx.select().from(link).where(eq(link.id, options.sourceId)).get())
          throw new EntityNotFoundError('bank_sync_account', options.sourceId);
        const rows = tx
          .select({ row: candidate, leaseUntil: consent.leaseUntil })
          .from(candidate)
          .innerJoin(inboxItem, eq(inboxItem.id, candidate.id))
          .innerJoin(account, eq(account.id, candidate.accountId))
          .innerJoin(
            link,
            and(eq(link.id, candidate.sourceId), eq(link.accountId, candidate.accountId)),
          )
          .innerJoin(consent, eq(consent.id, link.consentId))
          .where(
            and(
              eq(candidate.bankStatus, 'booked'),
              eq(candidate.currency, account.currency),
              eq(inboxItem.refType, 'bank-sync-candidate'),
              eq(inboxItem.refId, candidate.id),
              isNull(inboxItem.resolvedAt),
              isNull(account.deletedAt),
              isNull(account.closedAt),
              ...(options.sourceId ? [eq(candidate.sourceId, options.sourceId)] : []),
            ),
          )
          .orderBy(candidate.date, candidate.id)
          .all();
        if (rows.some((r) => r.leaseUntil && r.leaseUntil > this.clock().toISOString()))
          throw new ConflictError('Der Abruf läuft noch.');
        const ids = rows.map((r) => r.row.id);
        const linked = this.postBooked(tx, ids, '', { audit: ctx, maxBookings });
        const audit = tx
          .select()
          .from(schema.auditLog)
          .where(eq(schema.auditLog.groupId, ctx.groupId))
          .all();
        const created = audit.filter(
          (a) => a.entityType === 'booking' && a.action === 'create',
        ).length;
        const remaining = ids.filter(
          (id) => !tx.select().from(inboxItem).where(eq(inboxItem.id, id)).get()?.resolvedAt,
        ).length;
        const result: Result = {
          created,
          linked: linked.size,
          resolved: ids.length - remaining,
          remaining,
          groupId: audit.length ? ctx.groupId : '',
        };
        if (!options.apply) throw new DryRun({ ...result, groupId: '' });
        return result;
      });
    } catch (error) {
      if (error instanceof DryRun) return error.result;
      throw error;
    }
  }

  /**
   * New bank bookings may settle a recurring debit (#1102). Only unambiguous pairings are linked,
   * each as its own undoable step; the rest becomes a proposal under Prüfen. A failure here must
   * never block the bank sync, so the savepoint is rolled back and the run goes on.
   */
  private matchRecurring(tx: Executor) {
    try {
      matchOccurrences(tx, todayInVienna(this.clock()), system, { autoOnly: true });
    } catch {
      console.error('Bank sync: matching recurring payments skipped.');
    }
  }

  private manualAvailability(c: typeof consent.$inferSelect, links: (typeof link.$inferSelect)[]) {
    const now = this.clock();
    const iso = now.toISOString();
    let reason: string | null = null;
    let availableAt: string | null = null;
    if (!c.secret || !c.validUntil || c.validUntil <= iso || c.status === 'paused')
      reason =
        c.status === 'paused'
          ? 'Verbindung pausiert. Bitte neu verbinden.'
          : 'Keine aktive Bankfreigabe. Bitte neu verbinden.';
    else if (c.leaseUntil && c.leaseUntil > iso) reason = 'Der Abruf läuft bereits.';
    else if (!links.some((a) => a.accountId && a.fromDate))
      reason = 'Bitte zuerst ein Konto zuordnen.';
    else {
      if (c.lastAttemptAt) {
        const minimum = new Date(Date.parse(c.lastAttemptAt) + 15 * 60_000).toISOString();
        if (minimum > iso) availableAt = minimum;
        if (c.failures > 0 && c.nextRunAt > iso && (!availableAt || c.nextRunAt > availableAt))
          availableAt = c.nextRunAt;
      }
      const limited = links.some(
        (a) =>
          a.accountId && a.fromDate && a.requestDay === todayInVienna(now) && a.requestCount >= 4,
      );
      if (limited) {
        const reset = nextBankRequestDay(now);
        if (!availableAt || reset > availableAt) availableAt = reset;
        reason = 'Tageslimit erreicht. Nächsten möglichen Abruf abwarten.';
      } else if (availableAt) reason = 'Abrufpause aktiv. Nächsten möglichen Abruf abwarten.';
    }
    return {
      manualBlockedReason: reason,
      manualAvailableAt: availableAt,
      running: Boolean(c.leaseUntil && c.leaseUntil > iso),
    };
  }

  status() {
    const inbox = readInbox(this.db, todayInVienna(this.clock())).entries;
    const connections = this.db
      .select()
      .from(consent)
      .all()
      .filter((c) => c.status !== 'abandoned')
      .map((c) => {
        const links = this.db.select().from(link).where(eq(link.consentId, c.id)).all();
        return {
          id: c.id,
          bookedToLedger: this.bookedToLedger(this.db, c.id),
          label: c.label,
          status:
            c.status !== 'paused' && c.validUntil && c.validUntil <= this.clock().toISOString()
              ? 'expired'
              : c.status,
          validUntil: c.validUntil,
          lastAttemptAt: c.lastAttemptAt,
          lastSuccessAt: c.lastSuccessAt,
          nextRunAt: c.nextRunAt,
          ...this.manualAvailability(c, links),
          accounts: links.map((a) => {
            const entries = filterBankSourceInbox(this.db, inbox, a.id);
            return {
              id: a.id,
              label: a.label,
              currency: a.currency,
              accountId: a.accountId,
              fromDate: a.fromDate,
              locked: a.lastSyncAt !== null,
              lastSyncAt: a.lastSyncAt,
              requestsToday: a.requestDay === todayInVienna(this.clock()) ? a.requestCount : 0,
              requestLimit: 4,
              lastResult: a.lastResult,
              open: entries.filter(
                (e) => e.type === 'booking' || (e.type === 'stored' && e.kind === 'import'),
              ).length,
              warnings: entries.filter((e) => e.type === 'stored' && e.kind !== 'import'),
            };
          }),
        };
      });
    const accounts = this.db
      .select({
        id: account.id,
        name: account.name,
        currency: account.currency,
        openingDate: account.openingDate,
        type: account.type,
        onBudget: account.onBudget,
        sortOrder: account.sortOrder,
        closedAt: account.closedAt,
      })
      .from(account)
      .where(and(isNull(account.deletedAt), isNull(account.closedAt), eq(account.currency, 'EUR')))
      .all();
    return { configured: true, connections, accounts };
  }

  async start(name: string, country: string, initiator: string) {
    const now = this.clock();
    const recent = this.db
      .select()
      .from(consent)
      .where(and(eq(consent.initiator, initiator), gt(consent.expiresAt, now.toISOString())))
      .all();
    if (recent.length >= 5)
      throw new ConflictError('Bitte vor einer weiteren Verbindung kurz warten.');
    const institution = (await this.provider.institutions()).find(
      (a) => a.name === name && a.country === country,
    );
    if (!institution) throw new ConflictError('Dieses Institut ist nicht verfügbar.');
    const state = randomBytes(32).toString('base64url');
    const id = randomUUID();
    this.db.transaction((tx) => {
      const ctx = withGroup({ actor: 'owner' });
      insertTracked(
        tx,
        consent,
        {
          id,
          initiator,
          stateHash: hash(state),
          label: name + ' · ' + country,
          expiresAt: new Date(now.getTime() + 30 * 60_000).toISOString(),
          nextRunAt: now.toISOString(),
        },
        ctx,
      );
      createEntity(
        tx,
        schema.appSetting,
        { id: 'bank.booked_to_ledger:' + id, value: 'true' },
        ctx,
      );
    });
    try {
      return {
        url: await this.provider.authorize(
          institution,
          state,
          this.origin + '/einstellungen/datenquellen',
        ),
      };
    } catch (error) {
      this.failure(id, error);
      throw new BankError('unavailable');
    }
  }

  async callback(code: string, state: string, initiator: string) {
    const now = this.clock().toISOString();
    // Consume atomically before the external POST; replay and concurrent callbacks fail closed.
    const row = this.db
      .update(consent)
      .set({ usedAt: now })
      .where(
        and(
          eq(consent.stateHash, hash(state)),
          eq(consent.initiator, initiator),
          isNull(consent.usedAt),
          gt(consent.expiresAt, now),
        ),
      )
      .returning()
      .get();
    if (!row)
      throw new ConflictError(
        'Bankfreigabe abgelaufen oder bereits verarbeitet. Bitte neu verbinden.',
      );
    try {
      const session = await this.provider.session(code);
      // A validity in the past is unusable. One beyond what we asked for (at most
      // MAX_CONSENT_SECONDS) is harmless: keep the consent but cap its stored expiry.
      if (Date.parse(session.validUntil) <= Date.parse(now))
        throw new BankError('invalid_validity', 900, 'past@access.valid_until');
      const validUntil = new Date(
        Math.min(Date.parse(session.validUntil), Date.parse(now) + MAX_CONSENT_SECONDS * 1000),
      ).toISOString();
      this.db.transaction((tx) => {
        const ctx = withGroup({ actor: 'owner' });
        updateTracked(
          tx,
          consent,
          [row.id],
          {
            secret: this.box.seal(session.id, row.id),
            validUntil,
            status: 'active',
          },
          ctx,
        );
        for (const a of session.accounts) {
          const id = randomUUID();
          insertTracked(
            tx,
            link,
            {
              id,
              consentId: row.id,
              secret: this.box.seal(a.uid, id),
              label: a.label,
              currency: a.currency,
            },
            ctx,
          );
        }
      });
      return { id: row.id };
    } catch (error) {
      this.failure(row.id, error);
      throw new BankError('unavailable');
    }
  }

  map(id: string, accountId: string, fromDate: string) {
    return this.db.transaction((tx) => {
      const row = tx.select().from(link).where(eq(link.id, id)).get();
      const acct = tx.select().from(account).where(eq(account.id, accountId)).get();
      if (!row || !acct) throw new EntityNotFoundError('bank_sync_account', id);
      const parent = tx.select().from(consent).where(eq(consent.id, row.consentId)).get()!;
      if (row.lastSyncAt || (parent.leaseUntil && parent.leaseUntil > this.clock().toISOString()))
        throw new ConflictError(
          'Eine abgerufene oder laufende Zuordnung ist gesperrt. Bitte neu verbinden.',
        );
      if (
        acct.deletedAt ||
        acct.closedAt ||
        acct.currency !== 'EUR' ||
        (row.currency !== 'EUR' && row.currency !== MULTI_CURRENCY)
      )
        throw new ConflictError('Nur offene EUR-Konten können zugeordnet werden.');
      if (fromDate < acct.openingDate || fromDate > todayInVienna(this.clock()))
        throw new ConflictError('Das Startdatum muss zwischen Kontoeröffnung und heute liegen.');
      const duplicate = tx
        .select()
        .from(link)
        .innerJoin(consent, eq(consent.id, link.consentId))
        .where(
          and(
            eq(link.accountId, accountId),
            or(eq(consent.status, 'active'), eq(consent.status, 'error')),
          ),
        )
        .all()
        .some((r) => r.bank_sync_account.id !== id);
      if (duplicate)
        throw new ConflictError(
          'Dieses Konto hat bereits eine aktive Datenquelle. Alte Verbindung zuerst pausieren.',
        );
      const ctx = withGroup({ actor: 'owner' });
      updateTracked(tx, link, [id], { accountId, fromDate }, ctx);
      return { groupId: ctx.groupId };
    });
  }

  pause(id: string) {
    return this.db.transaction((tx) => {
      const row = tx.select().from(consent).where(eq(consent.id, id)).get();
      if (!row) throw new EntityNotFoundError('bank_sync_consent', id);
      if (row.leaseUntil && row.leaseUntil > this.clock().toISOString())
        throw new ConflictError('Der Abruf läuft noch.');
      updateTracked(tx, consent, [id], { status: 'paused' }, withGroup({ actor: 'owner' }));
      return { id };
    });
  }

  requestRun(id: string) {
    const row = this.db.select().from(consent).where(eq(consent.id, id)).get();
    if (!row) throw new ConflictError('Keine aktive Bankverbindung.');
    const links = this.db.select().from(link).where(eq(link.consentId, id)).all();
    const availability = this.manualAvailability(row, links);
    if (availability.manualBlockedReason) throw new ConflictError(availability.manualBlockedReason);
    const now = this.clock();
    this.db.update(consent).set({ nextRunAt: now.toISOString() }).where(eq(consent.id, id)).run();
    return { queued: true };
  }

  private warning(
    tx: Executor,
    id: string,
    kind: 'consent' | 'reconciliation' | 'other' | 'revision',
    title: string,
    detail: string,
    refId: string,
    refresh = false,
    reopenChanged = false,
  ) {
    const existing = tx.select().from(inboxItem).where(eq(inboxItem.id, id)).get();
    if (existing) {
      if (
        refresh &&
        (existing.title !== title ||
          existing.detail !== detail ||
          existing.resolution === 'Bankprüfung derzeit nicht erforderlich.')
      )
        updateTracked(
          tx,
          inboxItem,
          [id],
          {
            title,
            detail,
            ...(reopenChanged || existing.resolution === 'Bankprüfung derzeit nicht erforderlich.'
              ? { resolvedAt: null, resolution: null }
              : {}),
          },
          withGroup(system),
        );
      return;
    }
    insertTracked(
      tx,
      inboxItem,
      { id, kind, title, detail, refType: 'bank-sync', refId, urgent: true },
      withGroup(system),
    );
  }

  private failure(id: string, error: unknown, warn = true) {
    const now = this.clock();
    const row = this.db.select().from(consent).where(eq(consent.id, id)).get()!;
    const code = error instanceof BankError ? error.code : 'unavailable';
    const detail = error instanceof BankError ? error.detail : undefined;
    const delay = Math.max(
      error instanceof BankError ? error.retrySeconds : 900,
      Math.min(86400, 900 * 2 ** Math.min(row.failures, 7)),
    );
    this.db.transaction((tx) => {
      updateTracked(
        tx,
        consent,
        [id],
        {
          failures: row.failures + 1,
          status: row.secret ? 'error' : 'failed',
          leaseUntil: null,
          nextRunAt: new Date(now.getTime() + delay * 1000).toISOString(),
        },
        withGroup(system),
      );
      if (warn)
        this.warning(
          tx,
          'bank-error:' + id + ':' + code + ':' + todayInVienna(now),
          'other',
          'Bankabruf fehlgeschlagen',
          this.errorDetail(code, detail),
          id,
        );
    });
  }

  private errorDetail(code: string, detail?: string): string {
    if (code === 'auth_failed')
      return 'App-Anmeldung fehlgeschlagen. App-ID und Signierschlüssel prüfen.';
    if (code === 'history_unavailable')
      return 'Das Institut erlaubt den gewählten historischen Zeitraum nicht. Startdatum prüfen; gegebenenfalls pausieren und mit neuerem Startdatum verbinden.';
    if (code === 'request_limit')
      return 'Tageslimit für Bankabrufe erreicht oder Zeitraum benötigt mehr als drei Seiten. Nächsten Tag abwarten; beim ersten Abruf gegebenenfalls einen neueren Start wählen.';
    if (code === 'consent_expired')
      return 'Bankeinwilligung abgelaufen oder widerrufen. Bitte neu verbinden.';
    if (code === 'invalid_validity')
      return 'Die Bank meldet eine unbrauchbare Gültigkeit der Freigabe. Bitte neu verbinden.';
    return 'Datenquelle prüfen. Fehlerklasse: ' + code + (detail ? ' (' + detail + ')' : '');
  }

  private prunePending(now: string) {
    this.db.transaction((tx) => {
      for (const row of tx
        .select()
        .from(consent)
        .where(
          and(
            isNull(consent.secret),
            lte(consent.expiresAt, now),
            or(eq(consent.status, 'pending'), eq(consent.status, 'failed')),
          ),
        )
        .all()) {
        const ctx = withGroup(system);
        // Retain an audited tombstone; remove abandoned state from the owner's active list.
        updateTracked(
          tx,
          consent,
          [row.id],
          {
            status: 'abandoned',
            initiator: '',
            usedAt: now,
            leaseUntil: null,
          },
          ctx,
        );
        for (const item of tx
          .select()
          .from(inboxItem)
          .where(
            and(
              eq(inboxItem.refType, 'bank-sync'),
              eq(inboxItem.refId, row.id),
              isNull(inboxItem.resolvedAt),
            ),
          )
          .all())
          updateTracked(
            tx,
            inboxItem,
            [item.id],
            { resolvedAt: now, resolution: 'Bankfreigabe abgelaufen.' },
            ctx,
          );
      }
    });
  }

  private reserveRequest(id: string) {
    this.db.transaction((tx) => {
      const row = tx.select().from(link).where(eq(link.id, id)).get()!;
      const day = todayInVienna(this.clock());
      const count = row.requestDay === day ? row.requestCount : 0;
      if (count >= 4) throw new BankError('request_limit', 86400);
      updateTracked(
        tx,
        link,
        [id],
        { requestDay: day, requestCount: count + 1 },
        withGroup(system),
      );
    });
  }

  /** One process may claim a connection; no transaction stays open across provider requests. */
  async tick() {
    if (writesHeld(this.db)) return;
    const now = this.clock();
    this.prunePending(now.toISOString());
    const rows = this.db
      .select()
      .from(consent)
      .all()
      .filter((c) => c.secret && c.validUntil && c.status !== 'paused');
    for (const row of rows) {
      if (consentNeedsAttention(row.validUntil!, now))
        this.warning(
          this.db,
          'bank-consent:' + row.id,
          'consent',
          'Bankeinwilligung erneuern',
          row.label + ' · gültig bis ' + row.validUntil!.slice(0, 10),
          row.id,
        );
      if (row.validUntil! <= now.toISOString()) continue;
      const links = this.db.select().from(link).where(eq(link.consentId, row.id)).all();
      if (!links.some((a) => a.accountId && a.fromDate)) continue;
      const claimed = this.db
        .update(consent)
        .set({
          leaseUntil: new Date(now.getTime() + 120_000).toISOString(),
          lastAttemptAt: now.toISOString(),
          // A crash must not bypass the minimum interval when the lease expires.
          nextRunAt: new Date(now.getTime() + 15 * 60_000).toISOString(),
        })
        .where(
          and(
            eq(consent.id, row.id),
            or(eq(consent.status, 'active'), eq(consent.status, 'error')),
            lte(consent.nextRunAt, now.toISOString()),
            or(isNull(consent.leaseUntil), lte(consent.leaseUntil, now.toISOString())),
          ),
        )
        .returning()
        .get();
      if (!claimed) continue;
      const heartbeat = setInterval(() => {
        try {
          this.db
            .update(consent)
            .set({ leaseUntil: new Date(this.clock().getTime() + 120_000).toISOString() })
            .where(eq(consent.id, row.id))
            .run();
        } catch {
          console.error('Bank sync: heartbeat write unavailable; SQLite may be busy.');
        }
      }, 30_000);
      try {
        const failures: unknown[] = [];
        for (const a of links) {
          if (!a.accountId || !a.fromDate) continue;
          // A retry repairs failed accounts; accounts committed by that attempt need no repeat.
          if (
            row.failures &&
            a.lastSyncAt &&
            (!row.lastSuccessAt || a.lastSyncAt > row.lastSuccessAt) &&
            todayInVienna(new Date(a.lastSyncAt)) === todayInVienna(now)
          )
            continue;
          try {
            const acct = this.db.select().from(account).where(eq(account.id, a.accountId)).get();
            if (
              !acct ||
              acct.deletedAt ||
              acct.closedAt ||
              (a.currency !== MULTI_CURRENCY && acct.currency !== a.currency)
            )
              throw new BankError('invalid_response');
            // The watermark advances only after the complete account stage commits.
            const uid = this.box.open(a.secret, a.id);
            const batch = await this.provider.transactions(
              uid,
              bankFetchFrom(a.fromDate, a.lastSyncAt),
              todayInVienna(now),
              () => this.reserveRequest(a.id),
            );
            const transactions = batch.rows;
            // A multi-currency source reports one balance per currency: only the app account's counts.
            const balance = await this.provider.balance(
              uid,
              () => this.reserveRequest(a.id),
              a.currency === MULTI_CURRENCY ? acct.currency : undefined,
            );
            if (
              (balance &&
                balance.currency !==
                  (a.currency === MULTI_CURRENCY ? acct.currency : a.currency)) ||
              (balance?.date && balance.date > todayInVienna(now)) ||
              (a.currency !== MULTI_CURRENCY && transactions.some((t) => t.currency !== a.currency))
            )
              throw new BankError('invalid_response');
            if (writesHeld(this.db)) throw new BankError('unavailable');
            this.db.transaction((tx) => {
              const keys = stagedTransactionKeys(tx, a.accountId!, transactions);
              const ctx = withGroup(system);
              const toPost: string[] = [];
              const staged = new Set<string>();
              for (const [i, t] of transactions.entries()) {
                const dedupeKey = keys[i];
                if (!dedupeKey) continue;
                const foreign = t.currency !== acct.currency;
                const existing = tx
                  .select()
                  .from(candidate)
                  .where(
                    and(eq(candidate.accountId, a.accountId!), eq(candidate.dedupeKey, dedupeKey)),
                  )
                  .get();
                if (existing && foreign) continue;
                if (existing) {
                  // An overlapping fetch can still return the authorization after settlement.
                  if (existing.bankStatus === 'booked' && t.bankStatus === 'pending') continue;
                  const promoted =
                    existing.bankStatus === 'pending' && (t.bankStatus ?? 'booked') === 'booked';
                  // Retain pending evidence if settlement omits it. Never rewrite a resolved
                  // candidate on an overlapping fetch just to backfill provider metadata.
                  const newIban =
                    t.counterpartyIban && t.counterpartyIban !== existing.counterpartyIban;
                  if (
                    promoted ||
                    (newIban &&
                      tx
                        .select({ resolvedAt: inboxItem.resolvedAt })
                        .from(inboxItem)
                        .where(eq(inboxItem.id, existing.id))
                        .get()?.resolvedAt === null)
                  )
                    updateTracked(
                      tx,
                      candidate,
                      [existing.id],
                      {
                        bankStatus: promoted ? 'booked' : existing.bankStatus,
                        counterpartyIban: t.counterpartyIban ?? existing.counterpartyIban,
                      },
                      ctx,
                    );
                  if (
                    existing.date !== t.date ||
                    existing.amountCents !== t.amountCents ||
                    existing.currency !== t.currency ||
                    existing.memo !== t.memo ||
                    existing.rawPayee !== (t.rawPayee ?? null)
                  ) {
                    const item = tx
                      .select()
                      .from(inboxItem)
                      .where(eq(inboxItem.id, existing.id))
                      .get()!;
                    const recorded = tx
                      .select()
                      .from(booking)
                      .where(
                        and(
                          eq(booking.accountId, a.accountId!),
                          eq(booking.importKey, 'bank-sync:' + existing.dedupeKey),
                          isNull(booking.deletedAt),
                        ),
                      )
                      .get();
                    const detail =
                      acct.name +
                      ' · ' +
                      t.date +
                      ' · ' +
                      formatEuro(cents(t.amountCents)) +
                      ' · ' +
                      t.memo;
                    const needsReview = recorded !== undefined || item.resolvedAt !== null;
                    // Store the final source snapshot on promotion even if the ledger needs review.
                    if (promoted || !needsReview) {
                      updateTracked(
                        tx,
                        candidate,
                        [existing.id],
                        {
                          date: t.date,
                          amountCents: t.amountCents,
                          currency: t.currency,
                          memo: t.memo,
                          rawPayee: t.rawPayee ?? null,
                          sourceId: a.id,
                        },
                        ctx,
                      );
                    }
                    if (needsReview) {
                      this.warning(
                        tx,
                        'bank-changed:' + existing.id,
                        'revision',
                        'Bankumsatz geändert',
                        detail + '. Bereits bearbeiteten Umsatz mit der Buchung vergleichen.',
                        existing.id,
                        true,
                        true,
                      );
                    } else {
                      updateTracked(
                        tx,
                        inboxItem,
                        [existing.id],
                        {
                          title: 'Bankumsatz geändert – prüfen',
                          detail: needsAmbiguousReview(item.detail)
                            ? detail + AMBIGUOUS_NOTE
                            : detail,
                        },
                        ctx,
                      );
                    }
                  }
                  const current = tx
                    .select()
                    .from(candidate)
                    .where(eq(candidate.id, existing.id))
                    .get()!;
                  toPost.push(current.id);
                  continue;
                }
                const id = randomUUID();
                staged.add(id);
                insertTracked(
                  tx,
                  candidate,
                  {
                    id,
                    accountId: a.accountId!,
                    dedupeKey,
                    counterpartyIban: t.counterpartyIban ?? null,
                    bankStatus: t.bankStatus ?? 'booked',
                    date: t.date,
                    amountCents: t.amountCents,
                    currency: t.currency,
                    memo: t.memo,
                    rawPayee: t.rawPayee ?? null,
                    sourceId: a.id,
                  },
                  ctx,
                );
                insertTracked(
                  tx,
                  inboxItem,
                  {
                    id,
                    kind: 'import',
                    title: foreign
                      ? 'Fremdwährung, bitte manuell prüfen'
                      : t.bankStatus === 'pending'
                        ? 'Vorgemerkten Bankumsatz prüfen'
                        : 'Bankumsatz prüfen',
                    detail:
                      acct.name +
                      ' · ' +
                      t.date +
                      ' · ' +
                      (foreign
                        ? (t.amountCents / 100).toFixed(2).replace('.', ',') + ' ' + t.currency
                        : formatEuro(cents(t.amountCents))) +
                      ' · ' +
                      t.memo,
                    // A foreign-currency line is never posted; the generic view has no confirm action.
                    refType: foreign ? 'bank-sync' : 'bank-sync-candidate',
                    refId: foreign ? a.accountId! : id,
                    ...(foreign ? { urgent: true } : {}),
                  },
                  ctx,
                );
                if (!foreign) toPost.push(id);
              }
              const fetchedIds = new Set(toPost);
              // Lines left open by an earlier fetch are matched again, not only the freshly fetched.
              for (const open of tx
                .select({ id: candidate.id })
                .from(candidate)
                .innerJoin(inboxItem, eq(inboxItem.id, candidate.id))
                .where(
                  and(
                    eq(candidate.accountId, a.accountId!),
                    eq(candidate.bankStatus, 'booked'),
                    eq(candidate.currency, acct.currency),
                    eq(inboxItem.refType, 'bank-sync-candidate'),
                    isNull(inboxItem.resolvedAt),
                  ),
                )
                .all())
                toPost.push(open.id);
              const linked = this.postBooked(tx, toPost, row.id);
              this.matchRecurring(tx);
              if (batch.skippedInvalid || batch.skippedOutOfWindow)
                this.warning(
                  tx,
                  'bank-skipped:' + a.id,
                  'other',
                  'Bankumsätze übersprungen',
                  'Ungültige Zeilen: ' +
                    batch.skippedInvalid +
                    '; außerhalb des Zeitraums: ' +
                    batch.skippedOutOfWindow +
                    '. Datenquelle prüfen.',
                  a.accountId!,
                  true,
                );
              if (balance && !balance.date)
                this.warning(
                  tx,
                  'bank-balance-date:' + a.accountId!,
                  'other',
                  'Bankstand ohne Stichtag',
                  'Bankumsätze gespeichert. Saldenvergleich ohne Stichtag nicht möglich.',
                  a.accountId!,
                  true,
                );
              if (!balance)
                this.warning(
                  tx,
                  'bank-balance-currency:' + a.accountId!,
                  'other',
                  'Bankstand nicht in Kontowährung',
                  'Die Bank meldet keinen Saldo in ' +
                    acct.currency +
                    '. Bankumsätze gespeichert, Saldenvergleich nicht möglich.',
                  a.accountId!,
                  true,
                );
              const openCandidates = !balance
                ? undefined
                : tx
                    .select()
                    .from(candidate)
                    .innerJoin(inboxItem, eq(inboxItem.id, candidate.id))
                    .where(
                      and(
                        eq(candidate.accountId, a.accountId!),
                        eq(candidate.bankStatus, 'booked'),
                        // A foreign-currency line never enters this account's balance.
                        eq(candidate.currency, acct.currency),
                        isNull(inboxItem.resolvedAt),
                      ),
                    )
                    .get();
              const warningId = 'bank-balance:' + a.accountId!;
              // Provider BOOK is cleared at the bank even while the owner's booking is unchecked.
              const uncheckedBooked = balance?.date
                ? tx
                    .select({ amount: booking.amountCents })
                    .from(booking)
                    .innerJoin(
                      candidate,
                      and(
                        eq(candidate.accountId, booking.accountId),
                        sql`${booking.importKey} = 'bank-sync:' || ${candidate.dedupeKey}`,
                      ),
                    )
                    .where(
                      and(
                        eq(booking.accountId, a.accountId!),
                        eq(booking.status, 'pending'),
                        eq(candidate.bankStatus, 'booked'),
                        isNull(booking.deletedAt),
                        gte(booking.date, acct.openingDate),
                        lte(booking.date, balance.date!),
                      ),
                    )
                    .all()
                    .reduce((sum, b) => sum + b.amount, 0)
                : 0;
              const difference = balance?.date
                ? balance.amountCents -
                  bookedBalance(tx, a.accountId!, balance.date) -
                  uncheckedBooked
                : 0;
              if (balance?.date && !openCandidates && difference)
                this.warning(
                  tx,
                  warningId,
                  'reconciliation',
                  'Bankstand weicht ab',
                  acct.name +
                    ' · ' +
                    balance.date +
                    ' · Differenz ' +
                    formatEuro(cents(difference)) +
                    '. Kontostand prüfen.',
                  a.accountId!,
                  true,
                );
              else {
                const item = tx.select().from(inboxItem).where(eq(inboxItem.id, warningId)).get();
                if (item && !item.resolvedAt)
                  updateTracked(
                    tx,
                    inboxItem,
                    [warningId],
                    {
                      resolvedAt: this.clock().toISOString(),
                      resolution: 'Bankprüfung derzeit nicht erforderlich.',
                    },
                    ctx,
                  );
              }
              updateTracked(
                tx,
                link,
                [a.id],
                {
                  lastSyncAt: this.clock().toISOString(),
                  lastResult: {
                    fetched: transactions.length,
                    linked: [...linked].filter((id) => fetchedIds.has(id)).length,
                    new: [...staged].filter((id) => !linked.has(id)).length,
                  },
                  secret: this.box.seal(uid, a.id),
                  balanceCents: balance?.amountCents ?? null,
                  balanceDate: balance?.date ?? null,
                  balanceFetchedAt: this.clock().toISOString(),
                },
                ctx,
              );
            });
          } catch (error) {
            failures.push(error);
            const code = error instanceof BankError ? error.code : 'unavailable';
            this.warning(
              this.db,
              'bank-error:' + a.id + ':' + code,
              'other',
              'Bankabruf fehlgeschlagen',
              this.errorDetail(code, error instanceof BankError ? error.detail : undefined),
              a.accountId,
              true,
            );
          }
        }
        if (failures.length) {
          const error = failures.sort(
            (a, b) =>
              (b instanceof BankError ? b.retrySeconds : 900) -
              (a instanceof BankError ? a.retrySeconds : 900),
          )[0];
          this.failure(row.id, error, false);
          continue;
        }
        updateTracked(
          this.db,
          consent,
          [row.id],
          {
            status: 'active',
            secret: this.box.seal(this.box.open(row.secret!, row.id), row.id),
            failures: 0,
            lastSuccessAt: this.clock().toISOString(),
            nextRunAt: nextBankRun(this.clock()),
            leaseUntil: null,
          },
          withGroup(system),
        );
      } catch (error) {
        this.failure(row.id, error);
      } finally {
        clearInterval(heartbeat);
      }
    }
  }

  confirm(
    id: string,
    categoryId: string | null,
    options: {
      payeeId?: string | null | undefined;
      ruleId?: string | undefined;
      revision?: string | undefined;
      candidateRevision?: string | undefined;
      verifyNewTransfer?: boolean | undefined;
      actions?: AssignmentActions | undefined;
      memo?: string | null | undefined;
      projectId?: string | null | undefined;
      splits?:
        | { categoryId: string | null; amountCents: number; memo?: string | null | undefined }[]
        | undefined;
      receiptIds?: string[] | undefined;
    } = {},
    audit: { groupId?: string; actor?: string } = {},
  ) {
    return this.db.transaction((tx) => {
      const row = tx.select().from(candidate).where(eq(candidate.id, id)).get();
      const item = tx.select().from(inboxItem).where(eq(inboxItem.id, id)).get();
      if (!row || !item) throw new EntityNotFoundError('bank_sync_candidate', id);
      if (item.resolvedAt) throw new ConflictError('Dieser Bankumsatz wurde bereits bearbeitet.');
      const acct = tx.select().from(account).where(eq(account.id, row.accountId)).get();
      if (!acct || acct.deletedAt || acct.closedAt || acct.currency !== row.currency)
        throw new ConflictError('Konto nicht verfügbar.');
      const ctx = withGroup({ actor: 'owner', ...audit });
      const review = readAssignmentCandidate(tx, id);
      if (
        options.candidateRevision !== undefined &&
        options.candidateRevision !== review.candidateRevision
      )
        throw new ConflictError('Der Bankumsatz hat sich geändert. Bitte neu laden.');
      const extras =
        options.memo !== undefined ||
        options.projectId !== undefined ||
        options.splits !== undefined ||
        (options.receiptIds?.length ?? 0) > 0;
      if (review.existingTransfer) {
        if (extras)
          throw new ConflictError('Dieser Umsatz ergänzt eine Umbuchung. Bitte neu laden.');
        const bookingId = review.existingTransfer.bookingId;
        updateTracked(
          tx,
          booking,
          [bookingId],
          {
            bankRawText: row.memo,
            bankRawPayee: row.rawPayee,
            bankSourceId: row.sourceId,
            importKey: 'bank-sync:' + row.dedupeKey,
          },
          ctx,
        );
        updateTracked(
          tx,
          inboxItem,
          [id],
          { resolvedAt: this.clock().toISOString(), resolution: 'Bestätigt: ' + bookingId },
          ctx,
        );
        return { bookingId, groupId: ctx.groupId };
      }
      const rule = options.ruleId
        ? review.suggestions.find((r) => r.id === options.ruleId)
        : !options.actions &&
            !options.splits &&
            options.payeeId === undefined &&
            categoryId === null &&
            review.suggestions[0]?.automatic
          ? review.suggestions[0]
          : undefined;
      if (
        rule?.unavailable ||
        (options.ruleId &&
          (!rule || (options.revision !== undefined && options.revision !== rule.revision)))
      )
        throw new ConflictError('Regelvorschlag hat sich geändert. Bitte neu prüfen.');
      const actions = assignmentActionsSchema.parse(
        options.actions ??
          rule?.actions ?? {
            categoryId,
            payeeId: options.payeeId === undefined ? review.cleanup.payeeId : options.payeeId,
          },
      );
      if (options.verifyNewTransfer && actions.transferAccountId) {
        const matches = candidateMatches(tx, id);
        const counterpart = tx
          .select({ id: booking.id })
          .from(booking)
          .where(
            and(
              eq(booking.accountId, actions.transferAccountId),
              gte(booking.date, addDays(row.date, -BANK_MATCH_DAYS)),
              lte(booking.date, addDays(row.date, BANK_MATCH_DAYS)),
              eq(booking.amountCents, -row.amountCents),
              eq(booking.currency, row.currency),
              isNull(booking.deletedAt),
            ),
          )
          .get();
        if (counterpart || matches.merge.length || matches.link.length)
          throw new ConflictError(
            'Eine passende Buchung besteht bereits. Bitte im Formular prüfen.',
          );
      }
      const assigned = assignmentPatch(row.amountCents, actions);
      if (actions.accountId && actions.accountId !== row.accountId)
        throw new ConflictError('Das Bankkonto bleibt an seine Datenquelle gebunden.');
      if (
        options.splits &&
        options.splits.reduce((sum, s) => sum + s.amountCents, 0) !== row.amountCents
      )
        throw new ConflictError('Die Aufteilung ergibt nicht den Bankbetrag.');
      // Explicit "Alle Felder" values override rule metadata; manual split lines replace any
      // single-category line (the schema refuses them together with a rule or category).
      const patch = {
        ...assigned,
        // A blank note means "not given": the bank text stays, as on the create path.
        ...(options.memo?.trim() ? { memo: options.memo.trim() } : {}),
        ...(options.projectId !== undefined ? { projectId: options.projectId } : {}),
        ...(options.splits
          ? {
              splits: options.splits.map(
                ({ memo, ...s }): NonNullable<BookingPatch['splits']>[number] => ({
                  ...s,
                  ...(memo?.trim() ? { memo: memo.trim() } : {}),
                }),
              ),
            }
          : {}),
      };
      // A transfer is attached after creation so both candidate and booking paths use one invariant.
      const lines = patch.splits?.map(({ transferAccountId, ...s }) => {
        void transferAccountId;
        return s;
      }) ?? [{ amountCents: row.amountCents, categoryId }];
      const importKey = 'bank-sync:' + row.dedupeKey;
      const existing = tx
        .select()
        .from(booking)
        .where(and(eq(booking.accountId, row.accountId), eq(booking.importKey, importKey)))
        .get();
      let bookingId = existing?.id;
      if (existing?.deletedAt) {
        if (existing.transferId)
          updateTracked(tx, booking, [existing.id], { transferId: null }, ctx);
        // Undo of a creation removes its splits. Re-confirmation recreates them in this savepoint.
        const splits = tx
          .select()
          .from(schema.bookingSplit)
          .where(eq(schema.bookingSplit.bookingId, existing.id))
          .all();
        if (splits.length === 0)
          insertTracked(
            tx,
            schema.bookingSplit,
            {
              id: randomUUID(),
              bookingId: existing.id,
              amountCents: existing.amountCents,
              categoryId: actions.categoryId ?? null,
            },
            ctx,
          );
        restoreBooking(tx, existing.id, ctx);
        // The undone tombstone keeps its old columns. Set every column the create path sets so a
        // re-confirmation yields the same booking as a first confirmation (#1048 B1).
        updateBooking(
          tx,
          existing.id,
          {
            ...patch,
            memo: patch.memo ?? row.memo,
            payeeId: patch.payeeId === undefined ? review.cleanup.payeeId : patch.payeeId,
            flag: patch.flag ?? null,
            projectId: patch.projectId ?? null,
            date: row.date,
            amountCents: row.amountCents,
            status: 'confirmed',
            incomeNextMonth: bookingIncomeDefault(tx, {
              amountCents: row.amountCents,
              payeeId: patch.payeeId === undefined ? review.cleanup.payeeId : patch.payeeId,
              splits: patch.splits ?? lines,
            }),
            bankRawText: row.memo,
            bankRawPayee: row.rawPayee,
            bankSourceId: row.sourceId,
            splits: lines,
          },
          ctx,
        );
      }
      if (!bookingId)
        bookingId = createBooking(
          tx,
          {
            accountId: row.accountId,
            date: row.date,
            amountCents: row.amountCents,
            currency: row.currency,
            memo: patch.memo ?? row.memo,
            payeeId: patch.payeeId === undefined ? review.cleanup.payeeId : patch.payeeId,
            flag: patch.flag ?? null,
            ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
            bankRawText: row.memo,
            bankRawPayee: row.rawPayee,
            bankSourceId: row.sourceId,
            source: 'bank',
            importKey,
            status: 'confirmed',
            incomeNextMonth: bookingIncomeDefault(tx, {
              amountCents: row.amountCents,
              payeeId: patch.payeeId === undefined ? review.cleanup.payeeId : patch.payeeId,
              splits: patch.splits ?? lines,
            }),
            splits: lines,
          },
          ctx,
        );
      if (actions.payeeId)
        learnBankPayee(tx, row.sourceId ?? '', row.rawPayee || row.memo, actions.payeeId, ctx);
      if (actions.transferAccountId)
        markBankBookingTransfer(
          tx,
          bookingId,
          actions.transferAccountId,
          actions.categoryId ?? null,
          ctx,
        );
      learnInboxAssignment(tx, bookingId, ctx);
      // Same audit group: one Undo returns the receipts to Prüfen together with the candidate.
      for (const receiptId of new Set(options.receiptIds ?? []))
        linkReceipt(tx, receiptId, bookingId, ctx);
      updateTracked(
        tx,
        inboxItem,
        [id],
        { resolvedAt: this.clock().toISOString(), resolution: 'Bestätigt: ' + bookingId },
        ctx,
      );
      return { groupId: ctx.groupId, bookingId };
    });
  }
}
