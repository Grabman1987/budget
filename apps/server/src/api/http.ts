import {
  AuditError,
  AccountInvariantError,
  BookingContactArchivedError,
  BookingIntegrityError,
  BookingInvariantError,
  ContactLinkedError,
  CategoryRuleError,
  ConflictError,
  ContactArchivedError,
  ContactBlockedError,
  ContactLabelTakenError,
  ContactMergeConflictError,
  StalePreviewError,
  EntityNotFoundError,
  StaleError,
  MissingFxRateError,
  MissingIntervalStartError,
  ReconciledLockedError,
} from '@budget/db';
import {
  ContactAllocationError,
  ExchangeRateUnavailableError,
  PriceUnavailableError,
} from '@budget/domain';
import type { Context } from 'hono';
import { routePath } from 'hono/route';
import { ZodError, type ZodType } from 'zod';
import { logUnhandledError } from './error-diagnostic';

/** Who acts in the audit log: there is exactly one user. */
export const ACTOR = 'owner';

/** A request the server refuses with a JSON error `{ error, message }`. */
export class ApiError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 422,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** Parse a JSON body with `schema`; an empty or broken body is a 400. */
export async function readBody<T>(c: Context, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new ApiError(400, 'invalid', 'The request body is not valid JSON');
  }
  return schema.parse(raw);
}

/** Parse query parameters (strings) with `schema`. */
export function readQuery<T>(c: Context, schema: ZodType<T>): T {
  return schema.parse(c.req.query());
}

/**
 * Drop `undefined` values: the repositories take absent keys, never `undefined` (strict optional
 * types). The target type comes from the context (the parameter it is passed to); zod has
 * already checked the values.
 */
export function defined<R>(value: object): R {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as R;
}

interface SqliteError {
  code?: string;
  message: string;
}
const isSqliteConstraint = (e: unknown): e is SqliteError =>
  typeof e === 'object' &&
  e !== null &&
  String((e as SqliteError).code ?? '').startsWith('SQLITE_CONSTRAINT');

export interface ErrorAnswer {
  status: 400 | 404 | 409 | 422 | 500 | 503;
  body: { error: string; message: string; [key: string]: unknown };
}
const answer = (body: ErrorAnswer['body'], status: ErrorAnswer['status']): ErrorAnswer => ({
  status,
  body,
});

/**
 * One place that turns errors of the ledger API into HTTP answers (status and JSON body); also
 * used for errors of import tasks that ran in a worker thread.
 */
export function errorAnswer(
  error: unknown,
  request?: { method: string; route: string },
): ErrorAnswer {
  const route = request?.route.replace(/^\/api(?=\/)/, '');
  const bookingWrite =
    (request?.method === 'POST' && route === '/bookings') ||
    (request?.method === 'PATCH' && route === '/bookings/:id');
  if (error instanceof ApiError) {
    return answer({ error: error.code, message: error.message, ...error.extra }, error.status);
  }
  if (error instanceof ZodError) {
    return answer(
      {
        error: 'invalid',
        message: 'The request is not valid',
        issues: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
      400,
    );
  }
  if (error instanceof EntityNotFoundError) {
    return answer({ error: 'not_found', message: error.message }, 404);
  }
  if (error instanceof ReconciledLockedError) {
    return answer(
      { error: 'reconciled_locked', message: error.message, bookingIds: error.bookingIds },
      409,
    );
  }
  if (error instanceof ContactLabelTakenError)
    return answer(
      {
        error: 'label_taken',
        message: error.message,
        ownerContactId: error.ownerContactId,
        kind: error.kind,
      },
      409,
    );
  if (error instanceof ContactArchivedError)
    return answer(
      { error: 'contact_archived', message: error.message, contactId: error.contactId },
      error instanceof BookingContactArchivedError ? 422 : 409,
    );
  if (error instanceof ContactBlockedError)
    return answer(
      { error: 'contact_blocked', message: error.message, blockers: error.blockers },
      409,
    );
  if (error instanceof StaleError)
    return answer({ error: 'stale', message: error.message, current: error.current }, 409);
  if (error instanceof ContactMergeConflictError)
    return answer({ error: 'merge_conflict', message: error.message, reasons: error.reasons }, 409);
  if (error instanceof StalePreviewError)
    return answer({ error: 'stale_preview', message: error.message }, 409);
  if (error instanceof ConflictError)
    return answer({ error: 'conflict', message: error.message }, 409);
  if (error instanceof AuditError)
    return answer({ error: 'undo_refused', message: error.message }, 409);
  if (error instanceof ContactLinkedError)
    return answer(
      {
        error: 'contact_linked',
        message: error.message,
        bookingId: error.bookingId,
        settlementDates: error.settlementDates,
      },
      422,
    );
  // An attempted undo can intentionally exercise a later ledger dependency. Its status
  // remains 422; for a validated booking write an integrity failure is unexpected.
  if (
    error instanceof BookingInvariantError &&
    !(bookingWrite && error instanceof BookingIntegrityError)
  ) {
    return answer({ error: 'invariant', message: error.message }, 422);
  }
  if (error instanceof ContactAllocationError) {
    return answer({ error: 'contact_allocation', message: error.message }, 422);
  }
  if (error instanceof AccountInvariantError) {
    return answer({ error: 'invariant', message: error.message }, 422);
  }
  if (error instanceof MissingFxRateError) {
    return answer(
      {
        error: 'valuation_unavailable',
        message: error.message,
        missingFxCurrencies: [error.currency],
        asOf: error.asOf,
      },
      503,
    );
  }
  if (error instanceof PriceUnavailableError) {
    return answer(
      {
        error: 'valuation_unavailable',
        reason: 'missing_price',
        message: `Ein benötigter Wertpapierkurs fehlt bis einschließlich ${error.asOf}.`,
        missingPriceSecurityIds: [error.securityId],
        accountId: error.accountId,
        asOf: error.asOf,
      },
      503,
    );
  }
  if (error instanceof ExchangeRateUnavailableError) {
    return answer(
      {
        error: 'valuation_unavailable',
        message: `Für ${error.currency} ist bis einschließlich ${error.asOf} kein Wechselkurs gespeichert.`,
        missingFxCurrencies: [error.currency],
        asOf: error.asOf,
      },
      503,
    );
  }
  if (error instanceof CategoryRuleError)
    return answer({ error: 'category_rule', message: error.message }, 422);
  if (error instanceof MissingIntervalStartError)
    return answer({ error: 'invalid', message: error.message }, 422);
  if (error instanceof RangeError) return answer({ error: 'invalid', message: error.message }, 400);
  if (isSqliteConstraint(error)) {
    return answer(
      {
        error: 'constraint',
        message: bookingWrite
          ? 'Die Buchung verletzt eine Buchungsregel. Bitte die Angaben prüfen.'
          : 'The data violates a rule of the ledger',
      },
      422,
    );
  }
  const errorId = logUnhandledError(error, request);
  return answer(
    { error: 'server_error', message: 'Die Anfrage konnte nicht verarbeitet werden.', errorId },
    500,
  );
}

/** `errorAnswer` as a Hono error handler. */
export function errorResponse(error: unknown, c: Context) {
  const { status, body } = errorAnswer(error, { method: c.req.method, route: routePath(c) });
  return c.json(body, status);
}
