import { apiErrorText } from '../api/error-text';
import type { BookingCreate, BookingPatch } from '../ledger/api';
import type { BookingDraft } from '../ledger/booking-model';
import type { AccountType } from '../ledger/types';

export const LEGACY_LOCK_REASON =
  'Der Zeitraum ist gesperrt. Öffne ihn wieder oder ändere das Datum.';

export interface QueuedBooking {
  id: string;
  createdAt: number;
  input: BookingCreate | { type: 'change'; bookingId: string };
  draft: BookingDraft;
  change?: { bookingId: string; patch: BookingPatch };
  reason?: string;
  /** The server refused this entry (4xx or an unhandled 500): parked as a draft, never retried. */
  rejected?: true;
  rejectionCode?: string;
  /** Server error id of a rejected 500, for the log lookup (#1144). */
  errorId?: string;
  /** A lost response might already have booked this exact payload. Resolve before editing. */
  uncertain: boolean;
  sending?: boolean;
}

// Only form choices, never balances, API responses, cookies or authentication material.
export interface CaptureChoices {
  accounts: {
    id: string;
    name: string;
    type: AccountType;
    onBudget: boolean;
    sortOrder: number;
    closedAt: string | null;
  }[];
  categories: {
    id: string;
    name: string;
    group: string;
    cls: 'need' | 'want' | 'future' | null;
    kind: string;
    hidden: boolean;
    availableCents: null;
  }[];
  contacts: { id: string; name: string }[];
  incomeTypes: { id: string; name: string }[];
  projects: { id: string; name: string; archivedAt?: string | null }[];
}

const DATABASE = 'budget-capture';
export const QUEUE_CHANGED = 'budget-queue-changed';
let channel: BroadcastChannel | undefined;
function changed() {
  window.dispatchEvent(new Event(QUEUE_CHANGED));
  if ('BroadcastChannel' in globalThis) {
    channel ??= new BroadcastChannel(DATABASE);
    channel.postMessage('changed');
  }
}
export function subscribeQueue(fn: () => void) {
  window.addEventListener(QUEUE_CHANGED, fn);
  const listener = 'BroadcastChannel' in globalThis ? new BroadcastChannel(DATABASE) : undefined;
  listener?.addEventListener('message', fn);
  return () => {
    window.removeEventListener(QUEUE_CHANGED, fn);
    listener?.close();
  };
}

async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DATABASE, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('bookings', { keyPath: 'id' });
      open.result.createObjectStore('choices');
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () =>
      reject(new Error('Gerätespeicher nicht verfügbar. Die Eingaben bleiben im Formular.'));
  });
}

async function access<T>(
  store: string,
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await database();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const request = operation(tx.objectStore(store));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () =>
        reject(
          new Error(
            'Nicht auf dem Gerät gespeichert. Lass das Formular geöffnet und versuch es erneut.',
          ),
        );
    });
  } finally {
    db.close();
  }
}

export const listQueue = async () =>
  ((await access('bookings', 'readonly', (s) => s.getAll())) as QueuedBooking[]).sort(
    (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
  );
export async function putQueued(item: QueuedBooking) {
  await access('bookings', 'readwrite', (s) => s.put(item));
  changed();
}
export async function deleteQueued(id: string) {
  await access('bookings', 'readwrite', (s) => s.delete(id));
  changed();
}
export const readChoices = () =>
  access<CaptureChoices | undefined>('choices', 'readonly', (s) => s.get('capture'));
export const saveChoices = (choices: CaptureChoices) =>
  access('choices', 'readwrite', (s) => s.put(choices, 'capture'));
/** Sign-out: drops the cached form choices only; unsent bookings stay queued. */
export const clearChoices = () => access('choices', 'readwrite', (s) => s.clear());

// All tab writers share a lock. The fallback still serializes one page; API keys guard delivery.
let pending: Promise<unknown> = Promise.resolve();
export async function withQueueLock<T>(fn: () => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const code = 'queue_lock_timeout';
  const error = Object.assign(new Error(apiErrorText({ code })), { code });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(error);
      controller.abort();
    }, 25_000);
  });
  const acquired = () => {
    clearTimeout(timer);
    // Also fence late acquisition in the page-local fallback.
    if (controller.signal.aborted) throw error;
    return fn();
  };
  try {
    const locks = navigator.locks;
    const next = locks
      ? locks.request(DATABASE, { signal: controller.signal }, acquired)
      : pending.then(acquired);
    if (!locks) pending = next.catch(() => undefined);
    return await Promise.race([next, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export async function editQueued(id: string, input: BookingCreate, draft: BookingDraft) {
  await withQueueLock(async () => {
    const current = (await listQueue()).find((item) => item.id === id);
    if (!current) throw new Error('Dieser Eintrag wurde bereits gesendet oder verworfen.');
    if (current.uncertain)
      throw new Error(
        'Prüfe zuerst mit „Erneut senden“, ob der Server diese Buchung schon erhalten hat.',
      );
    const { reason, rejected, rejectionCode, errorId, ...rest } = current;
    void reason;
    void rejected;
    void rejectionCode;
    void errorId;
    if (current.change) throw new Error('Diese Änderung kann nur gesendet oder verworfen werden.');
    await putQueued({ ...rest, input, draft });
  });
}
export async function removeQueued(id: string) {
  await withQueueLock(async () => {
    const current = (await listQueue()).find((item) => item.id === id);
    if (current?.uncertain)
      throw new Error(
        'Prüfe zuerst mit „Erneut senden“, ob der Server diese Buchung schon erhalten hat.',
      );
    await deleteQueued(id);
  });
}

/** Delivery receipt handed over by the sender. It is never stored or shown (#1200). */
export interface BookingAcknowledgement {
  id: string;
  bookingIds: string[];
  savedAt: string;
}

/** One readonly transaction over the pending intents. */
export async function readQueueState() {
  const db = await database();
  try {
    const items = await new Promise<QueuedBooking[]>((resolve, reject) => {
      const tx = db.transaction(['bookings'], 'readonly');
      const rows = tx.objectStore('bookings').getAll();
      tx.oncomplete = () =>
        resolve(
          (rows.result as QueuedBooking[]).sort(
            (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
          ),
        );
      tx.onerror = tx.onabort = () =>
        reject(new Error('Speicherstatus konnte nicht gelesen werden.'));
    });
    const locks = await navigator.locks?.query();
    const held = locks?.held?.some((lock) => lock.name === 'budget-capture') ?? false;
    return {
      items: items.map((item) => ({
        ...item,
        sending: Boolean(item.sending && held),
      })),
    };
  } finally {
    db.close();
  }
}

/** Drop acknowledgement lists stored by older versions so the device store does not grow. */
export async function pruneAcknowledgements() {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['choices'], 'readwrite');
      tx.objectStore('choices').delete('acknowledgements');
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(new Error('Altdaten konnten nicht bereinigt werden.'));
    });
  } finally {
    db.close();
  }
}

/** Remove the delivered intent and any acknowledgement list left by older versions. */
export async function completeQueued(ack: BookingAcknowledgement) {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['bookings', 'choices'], 'readwrite');
      tx.objectStore('choices').delete('acknowledgements');
      tx.objectStore('bookings').delete(ack.id);
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () =>
        reject(new Error('Speicherbestätigung konnte nicht auf dem Gerät gesichert werden.'));
    });
  } finally {
    db.close();
  }
  changed();
}

// Sending is a live state only: after a crash a persisted uncertain intent needs checking again.
const sendingIds = new Set<string>();
export const isQueuedSending = (id: string) => sendingIds.has(id);
export function setQueuedSending(id: string, sending: boolean) {
  if (sending) sendingIds.add(id);
  else sendingIds.delete(id);
  changed();
}
export const queuedStatus = (item: QueuedBooking) =>
  isQueuedSending(item.id) || item.sending
    ? 'Wird gesendet'
    : item.rejected
      ? 'Vom Server abgelehnt'
      : item.uncertain
        ? 'Empfang noch unklar'
        : 'Noch nicht gesendet';
