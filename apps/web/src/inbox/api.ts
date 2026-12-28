import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { BankCandidatePreparation, DistributionProposal } from '@budget/db';
import {
  infiniteQueryOptions,
  notifyManager,
  queryOptions,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { request } from '../api/http';
import type { InboxPeriod, InboxSegment, InboxTaskSource } from '@budget/domain';
import { LEDGER_KEY } from '../ledger/queries';
import type { AccountReminder } from '../heute/api';
import type { SavingsExecutionProposal } from '../wealth/savings-api';
import type { PayslipDocumentMetadata } from '../reports/payslip-intake';
export type InboxKind =
  | 'uncategorized'
  | 'revision'
  | 'import'
  | 'stale_value'
  | 'consent'
  | 'overspent'
  | 'expected_payment'
  | 'receivable'
  | 'reconciliation'
  | 'backup'
  | 'other';
export interface InboxBooking {
  type: 'booking';
  id: string;
  bookingId: string;
  kind: 'uncategorized';
  urgent: false;
  date: string;
  accountId?: string;
  accountName: string;
  payeeName: string | null;
  memo: string | null;
  amountCents: number;
  currency: string;
  status: 'pending' | 'confirmed' | 'reconciled';
  source: 'manual' | 'bank' | 'import' | 'migration' | 'system';
  missingSplits: number;
  /** Server-side proposal for the inline row (payee from bank text, category from history). */
  suggestion?: {
    payeeId: string | null;
    payeeName: string | null;
    categoryId: string | null;
    categoryName: string | null;
    basis: string | null;
    ruleId?: string;
    /** A card bill: transfer to the card instead of a category (#1319). */
    transfer?: { ruleId: string; revision: string; accountId: string; label: string };
    singleSplit: boolean;
  };
}
export interface InboxStored {
  payslipDocument?: PayslipDocumentMetadata;
  type: 'stored';
  id: string;
  kind: InboxKind;
  title: string;
  detail: string | null;
  refType: string | null;
  refId: string | null;
  urgent: boolean;
  createdAt: string;
  /** Price-source warning of an instrument without a current holding. */
  historical?: true;
  /** Mismatch of a depot check by quantity. */
  unitsCheck?: true;
  /** Open proposal to link a bank booking to a recurring payment's occurrence (#1102). */
  linkProposal?: {
    occurrenceId: string;
    bookingId: string;
    /** Facts for the table (older servers omit them; the detail text is the fallback). */
    view?: {
      paymentName: string;
      payeeName: string | null;
      dueDate: string;
      expectedAmountCents: number;
      bookingDate: string;
      bookingAmountCents: number;
      currency: string;
      reason: string;
    };
  };
  bankCandidate?:
    | {
        date: string;
        amountCents: number;
        currency: string;
        memo: string;
        payeeName: string | null;
        accountId?: string;
        accountName: string;
        suggestion?: { label: string; needsReview: boolean };
        preparation?: BankCandidatePreparation;
      }
    | undefined;
}
export interface InboxEnvelope {
  type: 'envelope';
  id: string;
  kind: 'overspent';
  categoryId: string;
  month: string;
  /** Positive amount in cents needed to bring the current envelope back to zero. */
  deficitCents: number;
  title: string;
  detail: string;
  urgent: true;
}
export type InboxEntry =
  InboxBooking | InboxStored | InboxEnvelope | SavingsExecutionProposal | DistributionProposal;
/** A fetch-failure warning the market run closed by itself after a successful fetch. */
export interface AutoResolvedWarning {
  id: string;
  title: string;
  detail: string | null;
  refType: string | null;
  refId: string | null;
  createdAt: string;
  resolvedAt: string;
  resolution: string;
}
export interface InboxView {
  asOf: string;
  count: number;
  /** Entry history of automatically closed warnings; not part of `count`. */
  autoResolved?: AutoResolvedWarning[];
  bankProgress?: { reviewed: number; total: number };
  entries: InboxEntry[];
  readSourceSummaries: { sourceId: string | null; name: string; count: number }[];
  overspentSummary?: { month: string; count: number; deficitCents: number } | undefined;
}
export interface InboxPage extends InboxView {
  totalEntries: number;
  countsByKind: Partial<Record<InboxKind, number>>;
  countsByCause: Record<string, number>;
  limit: number;
  offset: number;
  next: number | null;
  countsByTitle?: Record<string, number>;
  /** Konten › Prüfen only: the part shown and the open work of both parts. */
  segment?: InboxSegment;
  segments?: Record<InboxSegment, number>;
  taskSources?: Record<InboxTaskSource, number>;
  accountReminders?: AccountReminder[];
}
export const readSourceMovementsQuery = (sourceId: string, title: string) =>
  infiniteQueryOptions({
    queryKey: [...INBOX_KEY, 'read-source', sourceId, title],
    queryFn: ({ pageParam }) =>
      request<InboxPage>(
        'GET',
        `/api/inbox?readSource=${encodeURIComponent(sourceId)}&limit=${INBOX_PAGE_SIZE}&offset=${pageParam}${title ? `&title=${encodeURIComponent(title)}` : ''}`,
      ),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.next ?? undefined,
    refetchInterval: 60_000,
  });
export const INBOX_KEY = [...LEDGER_KEY, 'inbox'] as const;
export const INBOX_PAGE_SIZE = 100;
export const inboxQuery = (bankSource?: string) =>
  queryOptions({
    queryKey: bankSource ? [...INBOX_KEY, 'bank-source', bankSource] : INBOX_KEY,
    queryFn: () =>
      request<InboxView>(
        'GET',
        '/api/inbox' + (bankSource ? '?bankSource=' + encodeURIComponent(bankSource) : ''),
      ),
    refetchInterval: 60_000,
  });
export const inboxPagesQuery = (
  period: InboxPeriod = 'all',
  bankSource?: string,
  dateSort?: 'newest' | 'oldest',
  fromDate?: string,
  /** Without a choice the server opens on the part that has open work. */
  segment: InboxSegment | 'auto' = 'auto',
  /** Keeps the shown part stable after `auto` has picked one (same cache entry). */
  pinned?: InboxSegment,
  bankAccountId?: string,
  taskSource?: 'plan' | 'payslips' | 'other',
  bankRecap?: string,
) =>
  infiniteQueryOptions({
    queryKey: [
      ...INBOX_KEY,
      'pages',
      INBOX_PAGE_SIZE,
      period,
      bankSource ?? null,
      dateSort ?? null,
      fromDate ?? null,
      bankSource ? null : segment,
      ...(bankAccountId ? ['bank-account', bankAccountId] : []),
      ...(taskSource ? ['task-source', taskSource] : []),
      ...(bankRecap ? ['bank-recap', bankRecap] : []),
    ] as const,
    queryFn: ({ pageParam }) =>
      request<InboxPage>(
        'GET',
        `/api/inbox?limit=${INBOX_PAGE_SIZE}&offset=${pageParam}${period === 'all' ? '' : `&period=${period}`}${bankSource ? `&bankSource=${encodeURIComponent(bankSource)}` : ''}${dateSort ? `&dateSort=${dateSort}` : ''}${fromDate ? `&fromDate=${encodeURIComponent(fromDate)}` : ''}${bankSource ? '' : `&segment=${segment === 'auto' ? (pinned ?? segment) : segment}`}${bankAccountId ? `&bankAccountId=${encodeURIComponent(bankAccountId)}` : ''}${taskSource ? `&taskSource=${taskSource}` : ''}${bankRecap ? `&bankRecap=${encodeURIComponent(bankRecap)}` : ''}`,
      ),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.next ?? undefined,
    refetchInterval: 60_000,
  });
export const inboxDetailQuery = (id: string) =>
  queryOptions({
    queryKey: [...INBOX_KEY, 'detail', id],
    queryFn: () => request<{ entry: InboxStored }>('GET', `/api/inbox/${encodeURIComponent(id)}`),
  });
const COUNT_KEY = [...INBOX_KEY, 'count'] as const;
/** Count plus age and money of the open uncategorised bookings (the Prüfen warning). */
export interface InboxCountData {
  asOf: string;
  count: number;
  oldestOpenDate?: string | null;
  overAgeCount?: number;
  /** Integer cents, negative for money still to be spent. */
  openUncategorizedCents?: number;
  thresholds?: { ageDays: number; count: number };
}
export const inboxCountQuery = () =>
  queryOptions({
    queryKey: COUNT_KEY,
    queryFn: () => request<InboxCountData>('GET', '/api/inbox/count'),
    refetchInterval: 60_000,
  });
const isGlobalPagesKey = (key: readonly unknown[]) =>
  key[0] === INBOX_KEY[0] &&
  key[1] === INBOX_KEY[1] &&
  key[2] === 'pages' &&
  key[5] === null && // no bank source scope
  !key.includes('bank-account');

const isRefreshTarget = (key: readonly unknown[]) =>
  isGlobalPagesKey(key) || (key.length === COUNT_KEY.length && key[2] === 'count');

const tracked = new WeakSet<QueryClient>();
/** Queries whose latest fetch was started by an invalidation, not by polling or a mount. */
const afterInvalidation = new WeakSet<object>();
/** Start of the latest fetch of a queue query, to tell whether the count is newer than it. */
const fetchStartedAt = new WeakMap<object, number>();

/**
 * One data state for the header and the Prüfen parts. Registered once per client:
 * - a loaded unscoped queue (page 0 carries the segment totals) feeds the count cache, unless
 *   the count was read after that queue request started (an older response never regresses it);
 * - fetches started by an invalidation are remembered, so polling never counts as a refresh.
 */
export function syncInboxCount(client: QueryClient): void {
  if (tracked.has(client)) return;
  tracked.add(client);
  // `invalidateQueries` marks and refetches within one synchronous call.
  let invalidating = false;
  client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated') return;
    const { query } = event;
    if (!isRefreshTarget(query.queryKey)) return;
    const { action } = event;
    if (action.type === 'invalidate') {
      invalidating = true;
      queueMicrotask(() => (invalidating = false));
    } else if (action.type === 'fetch') {
      fetchStartedAt.set(query, Date.now());
      if (invalidating) afterInvalidation.add(query);
      else afterInvalidation.delete(query);
    } else if (action.type === 'success' && isGlobalPagesKey(query.queryKey)) {
      const first = (query.state.data as InfiniteData<InboxPage> | undefined)?.pages[0];
      if (!first?.segments) return;
      const count = client.getQueryState(COUNT_KEY);
      if ((count?.dataUpdatedAt ?? 0) > (fetchStartedAt.get(query) ?? 0)) return;
      client.setQueryData(COUNT_KEY, {
        // The warning facts survive a recount from the queue totals.
        ...client.getQueryData<InboxCountData>(COUNT_KEY),
        asOf: first.asOf,
        count: first.segments.umsaetze + first.segments.aufgaben,
      });
    }
  });
}

/** Notifications go through the same scheduler as query observers, so header and parts render together. */
const subscribeCache = (client: QueryClient) => (notify: () => void) =>
  client.getQueryCache().subscribe(notifyManager.batchCalls(notify));

/**
 * True while the unscoped queue or the count is re-read after an invalidating write: the parts on
 * screen belong to the previous data state. Polling and scoped queues never set this.
 */
export function useInboxRefreshing(): boolean {
  const client = useQueryClient();
  syncInboxCount(client);
  return useSyncExternalStore(subscribeCache(client), () =>
    client
      .getQueryCache()
      .findAll({ queryKey: INBOX_KEY, fetchStatus: 'fetching' })
      .some((query) => isRefreshTarget(query.queryKey) && afterInvalidation.has(query)),
  );
}

type TotalStore = { total: number | undefined; listeners: Set<() => void> };
const totalStores = new WeakMap<QueryClient, TotalStore>();
const totalStoreOf = (client: QueryClient): TotalStore => {
  let store = totalStores.get(client);
  if (!store) totalStores.set(client, (store = { total: undefined, listeners: new Set() }));
  return store;
};

/**
 * Total of the mounted unscoped queue (Umsätze + Aufgaben), published by the Prüfen parts: while
 * they are on screen the header follows them, so both always show the same data state. This is a
 * plain store (not a query-cache subscription), so headers on other pages cost nothing.
 */
export function usePublishInboxQueueTotal(total: number | undefined): void {
  const client = useQueryClient();
  useEffect(() => {
    const store = totalStoreOf(client);
    store.total = total;
    store.listeners.forEach((listener) => listener());
    return () => {
      store.total = undefined;
      store.listeners.forEach((listener) => listener());
    };
  }, [client, total]);
}

/** Undefined while no Prüfen parts with an unscoped queue are mounted. */
export function useInboxQueueTotal(): number | undefined {
  const client = useQueryClient();
  const store = totalStoreOf(client);
  const subscribe = useCallback(
    (notify: () => void) => {
      store.listeners.add(notify);
      return () => void store.listeners.delete(notify);
    },
    [store],
  );
  return useSyncExternalStore(subscribe, () => store.total);
}
export const resolveInbox = (id: string) =>
  request<{ groupId: string }>('POST', `/api/inbox/${encodeURIComponent(id)}/resolve`, {});
