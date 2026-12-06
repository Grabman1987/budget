import {
  activateSnapshots,
  offlineReadOnly,
  revokeSnapshots,
  resumeSnapshots,
  saveSnapshot,
  snapshotGeneration,
  snapshotEpoch,
  snapshotRequest,
} from '../pwa/snapshots';
import { clearDeviceFinancialData } from '../pwa/local-data';

/** Error of an API call: HTTP status plus the machine-readable `error` code of the body. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** Human-readable text of the server (German), when it sent one. */
  readonly detail: string | undefined;
  /** Booking ids named by the server (`reconciled_locked`). */
  readonly bookingIds: string[];
  /** What keeps a contact from being archived (`contact_blocked`). */
  readonly blockers: { kind: string; count: number }[];
  /** Short id of an unhandled server error (`server_error`), to find its log line. */
  readonly errorId: string | undefined;
  /** Dates of the repayments an edited Auslage is allocated to (`contact_linked`). */
  readonly settlementDates: string[];

  constructor(
    status: number,
    code: string,
    detail?: string,
    bookingIds: string[] = [],
    blockers: { kind: string; count: number }[] = [],
    errorId?: string,
    settlementDates: string[] = [],
  ) {
    super(`API ${status}: ${code}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.bookingIds = bookingIds;
    this.blockers = blockers;
    this.errorId = errorId;
    this.settlementDates = settlementDates;
  }
}

/**
 * Retry rule of the app's queries: only a lost connection is worth a retry (twice at most). A
 * server answer, even an error like 503, is final: retrying a slow failing valuation would keep
 * the page on its loading note for many seconds before the error shows.
 */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  return error instanceof ApiError && error.status === 0 && failureCount < 2;
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * Whoever caches reads (the query client) hears about every successful write, so that no cached
 * page outlives a change, whatever the caller remembers to invalidate by name.
 */
const writeListeners = new Set<(path?: string) => void>();
let expiryCleanupStarted = false;
const PRE_AUTH_PATHS = new Set([
  '/api/auth/register/options',
  '/api/auth/register/verify',
  '/api/auth/login/options',
  '/api/auth/login/verify',
  '/api/auth/recovery/login',
]);
function endKnownSession(fromStatus = false): void {
  if (!expiryCleanupStarted) {
    expiryCleanupStarted = true;
    // Revocation runs synchronously before this promise reaches IndexedDB.
    void clearDeviceFinancialData({ preserveReceipts: true }).catch(() => undefined);
  }
  if (typeof window !== 'undefined')
    window.dispatchEvent(new CustomEvent('budget-session-expired', { detail: { fromStatus } }));
}
export function onApiWrite(listener: (path?: string) => void): () => void {
  writeListeners.add(listener);
  return () => writeListeners.delete(listener);
}
/** `path` (when known) lets the listener invalidate only the families the write can change. */
export function notifyApiWrite(path?: string): void {
  for (const listener of writeListeners) listener(path);
}

/** Bound the whole delivery, including a stalled response body. */
async function withBookingDeadline<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new ApiError(0, 'booking_timeout'));
      controller.abort();
    }, 20_000);
  });
  try {
    return await Promise.race([run(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** JSON request against the same origin; every failure becomes an `ApiError`. */
export async function request<T>(
  method: HttpMethod,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<T> {
  const multipart = typeof FormData !== 'undefined' && body instanceof FormData;
  const intent = headers?.['Idempotency-Key'];
  const queuedReceipt =
    multipart &&
    method === 'POST' &&
    path === '/api/receipts' &&
    typeof intent === 'string' &&
    /^[a-zA-Z0-9-]{16,80}$/.test(intent) &&
    body.get('uploadIntent') === intent &&
    body.getAll('uploadIntent').length === 1 &&
    body.getAll('file').length === 1 &&
    body.get('file') instanceof Blob &&
    body.getAll('bookingId').length <= 1 &&
    [...body.keys()].every((key) => ['file', 'bookingId', 'uploadIntent'].includes(key));
  const bookingDelivery =
    intent &&
    ((method === 'POST' &&
      (path === '/api/bookings' ||
        /^\/api\/bookings\/delivery\/[a-zA-Z0-9-]{16,80}$/.test(path))) ||
      (method === 'PATCH' && /^\/api\/bookings\/[^/]+$/.test(path)));
  if (multipart && !queuedReceipt) throw new ApiError(400, 'invalid_receipt_intent');
  if (
    method !== 'GET' &&
    offlineReadOnly() &&
    !bookingDelivery &&
    !queuedReceipt &&
    !(
      method === 'POST' &&
      (path === '/api/auth/login/verify' || path === '/api/auth/recovery/login')
    )
  )
    throw new ApiError(0, 'offline_read_only');
  const snapshot = method === 'GET' ? snapshotRequest(path) : null;
  const requestGeneration = snapshotGeneration();
  const authGeneration = path === '/api/auth/status' ? requestGeneration : null;
  // A blocked device store must not hold up the online API read.
  let epochTimer: ReturnType<typeof setTimeout> | undefined;
  const epoch = snapshot
    ? await Promise.race([
        snapshotEpoch(),
        new Promise<null>((resolve) => {
          epochTimer = setTimeout(() => resolve(null), 500);
        }),
      ])
    : null;
  if (epochTimer) clearTimeout(epochTimer);
  const fetchJson = async (signal?: AbortSignal) => {
    let response: Response;
    try {
      response = await fetch(path, {
        method,
        ...(signal ? { signal } : {}),
        credentials: 'same-origin',
        ...(method === 'GET'
          ? {}
          : {
              headers: { ...(multipart ? {} : { 'content-type': 'application/json' }), ...headers },
              ...(body === undefined ? {} : { body: multipart ? body : JSON.stringify(body) }),
            }),
      });
    } catch {
      // The server is unreachable; status 0 marks "no response at all".
      throw new ApiError(0, 'network');
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      if (response.ok) throw new ApiError(0, 'network');
      payload = undefined;
    }
    return { response, payload };
  };
  const { response, payload } = bookingDelivery
    ? await withBookingDeadline(fetchJson)
    : await fetchJson();
  if (!response.ok) {
    if (
      response.status === 401 &&
      !PRE_AUTH_PATHS.has(path) &&
      snapshotGeneration() === requestGeneration
    ) {
      endKnownSession();
    }
    const fields =
      typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {};
    const ids = Array.isArray(fields['bookingIds'])
      ? fields['bookingIds'].filter((v): v is string => typeof v === 'string')
      : [];
    throw new ApiError(
      response.status,
      'error' in fields ? String(fields['error']) : 'unknown',
      typeof fields['message'] === 'string' ? fields['message'] : undefined,
      ids,
      Array.isArray(fields['blockers'])
        ? (fields['blockers'] as unknown[]).flatMap((b) => {
            const row = b as { kind?: unknown; count?: unknown };
            return typeof row.kind === 'string' && typeof row.count === 'number'
              ? [{ kind: row.kind, count: row.count }]
              : [];
          })
        : [],
      typeof fields['errorId'] === 'string' ? fields['errorId'] : undefined,
      Array.isArray(fields['settlementDates'])
        ? fields['settlementDates'].filter((v): v is string => typeof v === 'string')
        : [],
    );
  }
  // File delivery notifies only after a validated acknowledgement and epoch-checked device cleanup.
  if (method !== 'GET' && !queuedReceipt && !path.startsWith('/api/bookings/delivery/'))
    notifyApiWrite(path);
  if (
    authGeneration !== null &&
    snapshotGeneration() === authGeneration &&
    (payload as { authenticated?: boolean }).authenticated === false
  )
    endKnownSession(true);
  const bootstrapRegistration =
    method === 'POST' &&
    path === '/api/auth/register/verify' &&
    typeof payload === 'object' &&
    payload !== null &&
    Array.isArray((payload as { recoveryCodes?: unknown }).recoveryCodes);
  if (
    bootstrapRegistration ||
    (method === 'POST' &&
      (path === '/api/auth/login/verify' || path === '/api/auth/recovery/login'))
  ) {
    expiryCleanupStarted = false;
    // A new login must never inherit another session's read permission.
    revokeSnapshots();
    resumeSnapshots();
  }
  if (authGeneration !== null && (payload as { authenticated?: boolean }).authenticated)
    await Promise.race([
      activateSnapshots(authGeneration).catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 500)),
    ]);
  if (snapshot && epoch !== null)
    void saveSnapshot({ ...snapshot, epoch, fetchedAt: Date.now(), data: payload }).catch(() => {
      // Storage may be unavailable; the live response remains usable.
    });
  return payload as T;
}

/** Query string from defined values only (`undefined` and empty strings are left out). */
export function queryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}
