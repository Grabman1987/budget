import { useToast } from '@budget/ui';
import {
  useMutation,
  useMutationState,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import {
  bulkDeleteBookings,
  bulkUpdateBookings,
  deleteBooking,
  undoGroup,
  type BookingCreate,
  type BookingPatch,
  type BulkResult,
} from './api';
import { applyBulk, mapCachedBookings, patchListed, type BulkSet, type Names } from './cache';
import { BUDGET_KEY } from '../budget/use-category-writes';
import { flashRows } from './flash';
import { bulkSummary, errorText, redoFailedText } from './labels';
import { LEDGER_KEY, lookupsQuery, payeesQuery } from './queries';
import type { BookingPage, ListedBooking, WriteResult } from './types';
import { emptyDraft, type BookingDraft } from './booking-model';
import type { ChecklistReceiptBody } from './contact-checklist';
import { submitCapture, requestQueueSync } from '../pwa/queue';
import { ApiError, request } from '../api/http';

const BOOKINGS_KEY = [...LEDGER_KEY, 'bookings'] as const;

type Snapshot = ReturnType<QueryClient['getQueriesData']>;

/** Names for optimistic views come from the caches the panel and lists already filled. */
function namesFrom(qc: QueryClient): Names {
  const lookups = qc.getQueryData(lookupsQuery().queryKey);
  const payees = qc.getQueryData(payeesQuery().queryKey);
  return {
    category: (id) => (id ? (lookups?.categories.find((c) => c.id === id)?.name ?? null) : null),
    payee: (id) => (id ? (payees?.payees.find((p) => p.id === id)?.name ?? null) : null),
  };
}

/** Change every cached booking list, remembering what it looked like for a rollback. */
async function optimistic(
  qc: QueryClient,
  fn: (b: ListedBooking) => ListedBooking | null,
): Promise<Snapshot> {
  await qc.cancelQueries({ queryKey: BOOKINGS_KEY });
  const snapshot = qc.getQueriesData({ queryKey: BOOKINGS_KEY });
  qc.setQueriesData({ queryKey: BOOKINGS_KEY }, (data) =>
    mapCachedBookings(data as Parameters<typeof mapCachedBookings>[0], fn),
  );
  return snapshot;
}

const rollback = (qc: QueryClient, snapshot: Snapshot | undefined) => {
  for (const [key, data] of snapshot ?? []) qc.setQueryData(key, data);
};

const BOOKING_PATCH_KEY = ['booking-patch'] as const;

export function usePendingBookingPatches() {
  const ids = useMutationState({
    filters: { mutationKey: BOOKING_PATCH_KEY, exact: true, status: 'pending' },
    select: (mutation) => (mutation.state.variables as { id: string } | undefined)?.id,
  });
  return new Set(ids);
}

/**
 * Writes of the ledger with optimistic updates and rollback: edits, deletes and bulk edits show at
 * once and are restored when the server refuses; every write ends with a refetch. Each success
 * shows a toast with "Rückgängig" (undo of the whole action) that offers "Wiederholen" afterwards.
 */
export function useLedgerWrites() {
  const qc = useQueryClient();
  const toast = useToast();
  // A booking moves account balances (ledger) and the Available of its category (budget).
  const settled = () => {
    // Invalidation reuses an initial pending fetch with no data. Discard pre-write booking reads
    // first, or an empty account's old response can satisfy the refresh after its first capture.
    void qc.cancelQueries({ queryKey: BOOKINGS_KEY }).then(() => {
      // Restart cursor lists after a write, rather than refetching every older page.
      qc.setQueriesData<InfiniteData<BookingPage>>(
        { queryKey: [...BOOKINGS_KEY, 'infinite'] },
        (data) =>
          data && { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) },
      );
      // Active figures refresh in the background; inactive wealth stays stale for its next visit.
      // Returning immediately keeps every refetch (including a visible wealth page) off save's path.
      void qc.invalidateQueries({ queryKey: LEDGER_KEY });
      void qc.invalidateQueries({ queryKey: BUDGET_KEY });
      void qc.invalidateQueries({ queryKey: ['expected'] });
    });
  };

  const offerUndo = (message: string, groupId: string) =>
    toast.show({
      message,
      actionLabel: 'Rückgängig',
      onAction: () => {
        void undoGroup(groupId).then(
          (undone) => {
            void settled();
            toast.show({
              message: 'Rückgängig gemacht.',
              actionLabel: 'Wiederholen',
              onAction: () =>
                void undoGroup(undone.groupId).then(settled, (error: unknown) =>
                  toast.show({ message: redoFailedText(error) }),
                ),
            });
          },
          (error: unknown) => toast.show({ message: errorText(error) }),
        );
      },
    });
  const failed = (what: string) => (error: unknown) =>
    toast.show({ message: `${what} nicht gespeichert. ${errorText(error, '')}`.trim() });

  const create = useMutation({
    networkMode: 'always',
    mutationFn: ({ input, draft }: { input: BookingCreate; draft: BookingDraft }) =>
      submitCapture(input, draft),
    onSuccess: (result) => {
      if (!result) {
        toast.show({ message: 'Auf diesem Gerät gespeichert · Wartet auf Verbindung.' });
        void requestQueueSync().catch(() => undefined);
        return;
      }
      const { bookings, groupId } = result;
      flashRows(bookings.map((b) => b.id));
      offerUndo(bookings.length > 1 ? 'Umbuchung gebucht.' : 'Buchung gespeichert.', groupId);
    },
    onSettled: settled,
  });

  /** #1322: one cash receipt of a contact settled through the checklist; one Undo group. */
  const checklist = useMutation({
    networkMode: 'always',
    mutationFn: ({ contactId, body }: { contactId: string; body: ChecklistReceiptBody }) =>
      request<{ bookingId: string; groupId: string; restCents: number }>(
        'POST',
        `/api/contacts/${encodeURIComponent(contactId)}/checklist-receipts`,
        body,
      ),
    onSuccess: (result) => {
      flashRows([result.bookingId]);
      offerUndo('Buchung gespeichert.', result.groupId);
    },
    onSettled: settled,
  });

  /** #1336: re-split an existing inflow of a contact; one Undo group. */
  const resplit = useMutation({
    networkMode: 'always',
    mutationFn: ({
      contactId,
      bookingId,
      occurrenceIds,
    }: {
      contactId: string;
      bookingId: string;
      occurrenceIds: string[];
    }) =>
      request<{ bookingId: string; groupId: string }>(
        'POST',
        `/api/contacts/${encodeURIComponent(contactId)}/checklist-resplit`,
        { bookingId, occurrenceIds },
      ),
    onSuccess: (result) => {
      flashRows([result.bookingId]);
      offerUndo('Buchung neu aufgeteilt.', result.groupId);
    },
    onSettled: settled,
  });

  const patch = useMutation({
    mutationKey: BOOKING_PATCH_KEY,
    networkMode: 'always',
    mutationFn: async ({
      id,
      patch: body,
      capture,
    }: {
      id: string;
      patch: BookingPatch;
      capture?: { input: BookingCreate; draft: BookingDraft };
    }) => {
      const result = await submitCapture(
        capture?.input ?? { type: 'change', bookingId: id },
        capture?.draft ?? emptyDraft('', ''),
        { bookingId: id, patch: body },
      );
      // Existing status/review callers may advance only after a server acknowledgement.
      if (!result) throw new ApiError(0, 'booking_queued');
      return result;
    },
    onMutate: async ({ id, patch: body }) => {
      const names = namesFrom(qc);
      flashRows([id]);
      return optimistic(qc, (b) => (b.id === id ? patchListed(b, body, names) : b));
    },
    onError: (error, _vars, snapshot) => {
      rollback(qc, snapshot);
      if (error instanceof ApiError && error.code === 'booking_queued') {
        toast.show({
          message: 'Änderung auf diesem Gerät gespeichert. Status in der Warteschlange prüfen.',
        });
        void requestQueueSync().catch(() => undefined);
      } else if (error instanceof ApiError && error.code === 'booking_timeout') {
        toast.show({ message: errorText(error) });
      } else if (!(error instanceof ApiError && error.code === 'contact_linked'))
        failed('Änderung')(error);
    },
    onSuccess: (result) => offerUndo('Buchung geändert.', result.groupId),
    onSettled: settled,
  });

  const remove = useMutation({
    mutationFn: ({
      id,
      unlock,
      previewRevision,
      unlockLinked,
      unlockLinkedRepayment,
    }: {
      id: string;
      unlock?: boolean;
      previewRevision?: string;
      unlockLinked?: boolean;
      unlockLinkedRepayment?: boolean;
    }) => deleteBooking(id, unlock, previewRevision, unlockLinked, unlockLinkedRepayment),
    onMutate: ({ id }) => optimistic(qc, (b) => (b.id === id ? null : b)),
    onError: (error, _vars, snapshot) => {
      rollback(qc, snapshot);
      if (!(error instanceof ApiError && error.code === 'contact_linked')) failed('Löschen')(error);
    },
    onSuccess: ({ groupId }: WriteResult) => offerUndo('Gelöscht.', groupId),
    onSettled: settled,
  });

  const bulk = useMutation({
    mutationFn: (
      vars:
        | { ids: string[]; set: BulkSet; previewRevision?: string }
        | { ids: string[]; remove: true; previewRevision: string },
    ) =>
      'remove' in vars
        ? bulkDeleteBookings(vars.ids, vars.previewRevision)
        : bulkUpdateBookings(vars.ids, vars.set, vars.previewRevision),
    // Eligibility is authoritative on the server. Never optimistically alter skipped rows.
    onMutate: () => qc.cancelQueries({ queryKey: BOOKINGS_KEY }),
    onError: (error) => failed('Änderung')(error),
    onSuccess: (result: BulkResult, vars) => {
      const changed = new Set(result.changed),
        names = namesFrom(qc);
      qc.setQueriesData({ queryKey: BOOKINGS_KEY }, (data) =>
        mapCachedBookings(
          data as Parameters<typeof mapCachedBookings>[0],
          (b) =>
            changed.has(b.id) ? ('remove' in vars ? null : applyBulk(b, vars.set, names)) : b,
          'remove' in vars && result.changed.length > 0,
        ),
      );
      if (result.changed.length) {
        flashRows(result.changed);
        offerUndo(bulkSummary(result, 'remove' in vars ? 'gelöscht' : 'geändert'), result.groupId);
      } else
        toast.show({ message: bulkSummary(result, 'remove' in vars ? 'gelöscht' : 'geändert') });
    },
    onSettled: settled,
  });

  return { create, checklist, resplit, patch, remove, bulk, offerUndo };
}
