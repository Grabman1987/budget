import { SpritmonitorReview } from '../pages/spritmonitor-source';
import { TaskSourceSummary } from './task-source-summary';
import { usePlanTaskState } from './plan-task-state';
import { LinkProposalTable, hasLinkProposalView } from './link-proposal-table';
import { Check, ChevronDown, CircleHelp, CircleCheck, Filter, MoreHorizontal } from 'lucide-react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';
import { KontenMenu } from '../ledger/konten-menu';
import { AccountReminderRows } from '../heute/account-reminders';
import {
  BankBookingMerge,
  BankCandidate,
  BankReview,
  type PreparedBankSuggestion,
} from './bank-candidate';
import { LinkProposalAction } from './link-proposal';
import { BankBulkActions, isBankInboxRow, bankSelectionIds } from './bank-bulk-actions';
import { BankCandidateRow } from './bank-candidate-row';
import { BankBookingRow, type BookingPrefill } from './bank-booking-row';
import type { BankSyncRecapData } from './bank-sync-recap';
import {
  bankAccountGroups,
  BANK_COLLAPSE_KEY,
  readCollapsedAccounts,
  visibleInboxGroups,
  type InboxDisplayGroup,
} from './bank-account-groups';
import { OverspentCategories } from './overspent-categories';
import { GuidedReview } from './guided-review';
import { AssignmentLearnOffer, BookingAssignmentReview } from '../assignment/review';
import {
  PayslipIntakeDetail,
  PayslipDocumentCaption,
  payslipDocumentTypeLabel,
} from '../reports/payslip-intake';
import { InboxTypeIcon } from './type-icon';
import { ReadSourceDetail, sourceWarningReason } from './read-source-detail';
import { ReconciliationChanges } from './reconciliation-changes';
import { QuoteCause, storedQuoteWarningText } from './quote-cause';
import { ReadSourceSummaries } from './read-source-summaries';
import { AccountReviewRows } from './account-review-rows';
import { ContactQualityRows } from './contact-quality-rows';
import { AutoResolvedHistory } from './auto-resolved-history';
import { inboxCause, type InboxSegment } from '@budget/domain';
import { useLocation, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { InboxBack, type InboxSearch } from './navigation';
import {
  useAmountPrivacy,
  maskMoneyText,
  Button,
  Segmented,
  SectionHead,
  useToast,
  useIsPhone,
} from '@budget/ui';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
} from 'react';
import { request } from '../api/http';
import { useBudgetWrite } from '../budget/use-category-writes';
import { BookingPanel } from '../ledger/booking-panel';
import { longDay, shortDay, nativeCurrency } from '../ledger/format';
import { errorText } from '../ledger/labels';
import { QueuedChangeStatus } from './queued-change-status';
import { useLedgerWrites, usePendingBookingPatches } from '../ledger/mutations';
import { LEDGER_KEY } from '../ledger/queries';
import { EmptyNote, ErrorNote, LoadingNote } from '../ledger/states';
import type { ListedBooking } from '../ledger/types';
import type { BookingPatch } from '../ledger/api';
import { PAGES } from '../nav/pages';
import { KontenFrame, useKontenSlot } from '../ledger/konten-frame';
import { AppLink } from '../shell/app-link';
import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import {
  inboxPagesQuery,
  inboxDetailQuery,
  inboxQuery,
  INBOX_PAGE_SIZE,
  INBOX_KEY,
  resolveInbox,
  readSourceMovementsQuery,
  useInboxRefreshing,
  usePublishInboxQueueTotal,
  type InboxEntry,
  type InboxEnvelope,
  type InboxKind,
  type InboxStored,
} from './api';
import './inbox.css';
import './inbox-redesign.css';
import { ReceiptSection } from '../receipts/receipt-section';
import { DocumentUploadButton } from '../document-intake/document-upload';
import { TradePanel } from '../wealth/trade-panel';
import type { SavingsExecutionProposal } from '../wealth/savings-api';
const META = PAGES.find((p) => p.path === '/konten/pruefen')!;

function InboxHeaderItem({ slot, children }: { slot: string; children: ReactNode }) {
  const target = useKontenSlot(slot);
  return REDESIGN_ENABLED && target ? createPortal(children, target) : children;
}

function InboxSourceLine({ children }: { children: ReactNode }) {
  return REDESIGN_ENABLED ? <div className="inbox-source-line">{children}</div> : children;
}
// Overspent categories are not part of Prüfen (Heute › Zu tun and Plan show them).
const LABELS: Record<Exclude<InboxKind, 'overspent'>, string> = {
  uncategorized: 'Buchungen ohne Kategorie',
  revision: 'Vorschläge',
  import: 'Datenprüfung',
  stale_value: 'Veraltete Werte',
  consent: 'Einwilligungen',
  expected_payment: 'Wiederkehrende Zahlungen',
  receivable: 'Kontakte',
  reconciliation: 'Kontoprüfung',
  backup: 'Sicherung',
  other: 'Weitere Aufgaben',
};

export function InboxPage() {
  useAmountPrivacy();
  const isPhone = useIsPhone();
  const search = useSearch({ strict: false }) as InboxSearch;
  const sourceStatus = (
    <InboxSourceLine>
      <BankStatusBlock />
      {search.bankSource && (
        <p className={REDESIGN_ENABLED ? 'inbox-source-scope' : undefined}>
          {!REDESIGN_ENABLED && 'Aufgaben dieser Bankquelle. '}
          <AppLink
            to="/konten/pruefen"
            search={{
              ...(search.aufgaben && { aufgaben: search.aufgaben }),
              ...(search.von && { von: search.von }),
            }}
          >
            {REDESIGN_ENABLED ? 'Alle Quellen' : 'Alle Aufgaben anzeigen'}
          </AppLink>
        </p>
      )}
    </InboxSourceLine>
  );
  return (
    <KontenFrame meta={META} view="inbox">
      {search.von && (
        <InboxHeaderItem slot="inbox-back">
          <InboxBack to={search.von} label="Zurück zur vorherigen Ansicht" />
        </InboxHeaderItem>
      )}
      {(!REDESIGN_ENABLED || isPhone) && sourceStatus}
      {REDESIGN_ENABLED && search.bankRecap && search.bankSource && (
        <div className="inbox-source-line">
          <p>
            Neue Umsätze aus dem Abruf vom{' '}
            {new Date(search.bankRecap).toLocaleString('de-AT', { timeZone: 'Europe/Vienna' })}.
            Bereits geprüfte Umsätze sind ausgeblendet.
          </p>
          <AppLink
            className="btn btn-ghost"
            to="/konten/pruefen"
            search={{ bankSource: search.bankSource }}
          >
            Alle Aufgaben dieser Quelle
          </AppLink>
        </div>
      )}
      {REDESIGN_ENABLED && search.modus === 'gefuehrt' && !search.bankSource ? (
        <GuidedReview />
      ) : (
        <>
          <InboxWorkflow bankSource={search.bankSource} />
        </>
      )}
      {REDESIGN_ENABLED && !isPhone && sourceStatus}
    </KontenFrame>
  );
}

type BankStatus = {
  configured: boolean;
  connections: { status: string; lastSuccessAt: string | null }[];
};

function BankStatusBlock() {
  const query = useQuery({
    queryKey: ['bank-sync'],
    queryFn: () => request<BankStatus>('GET', '/api/bank-sync'),
    refetchInterval: 30_000,
  });
  const connected = query.data?.connections.some((connection) => connection.status === 'active');
  const lastSuccessAt = query.data?.connections
    .filter((connection) => connection.status === 'active' && connection.lastSuccessAt)
    .reduce<string | null>(
      (latest, connection) =>
        connection.lastSuccessAt && (!latest || connection.lastSuccessAt > latest)
          ? connection.lastSuccessAt
          : latest,
      null,
    );
  const lastSuccess = lastSuccessAt
    ? new Intl.DateTimeFormat('de-AT', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Europe/Vienna',
      }).format(new Date(lastSuccessAt))
    : null;

  return (
    <section className="inbox-bank-status" aria-label="Bankstatus" aria-busy={query.isPending}>
      {query.isPending ? (
        <LoadingNote what="Bankstatus" />
      ) : query.isError ? (
        <ErrorNote what="Bankstatus" error={query.error} onRetry={() => void query.refetch()} />
      ) : connected ? (
        <p>Bank: verbunden · zuletzt {lastSuccess ?? 'noch kein erfolgreicher Abruf'}</p>
      ) : (
        <>
          <p>Bank: nicht verbunden</p>
          <AppLink className="btn btn-ghost" to="/einstellungen/datenquellen" search={{}}>
            Einrichten
          </AppLink>
        </>
      )}
    </section>
  );
}
export function InboxDetailPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const search = useSearch({ strict: false }) as InboxSearch;
  const query = useQuery(inboxDetailQuery(id));
  const params = new URLSearchParams(
    Object.entries(search).filter((p): p is [string, string] => p[1] !== undefined),
  );
  return (
    <KontenFrame
      meta={META}
      view="inbox"
      title={query.data?.entry.title ?? 'Datenwarnung'}
      phoneTitle="Datenwarnung"
    >
      <section className="kinbox">
        <nav aria-label="Brotkrumen">
          <AppLink to="/konten" search={{}}>
            Konten
          </AppLink>
          {' › '}
          <AppLink to="/konten/pruefen" search={search}>
            Prüfen
          </AppLink>
          {' › '}
          <span aria-current="page">Datenwarnung</span>
        </nav>
        <InboxBack to={`/konten/pruefen?${params}`} label="Zurück zu Prüfen" />
        {query.isPending && <LoadingNote what="Datenwarnung" />}
        {query.isError && (
          <ErrorNote
            what="Datenwarnung (möglicherweise bereits erledigt)"
            error={query.error}
            onRetry={() => void query.refetch()}
          />
        )}
        {query.data && !query.isError && <InboxWorkflow detailEntry={query.data.entry} />}
      </section>
    </KontenFrame>
  );
}
/** Shared queue/actions on the inbox page, warning detail and month close. */
export function InboxWorkflow({
  entryIds,
  detailEntry,
  bankSource,
  bankAccountId,
  readSource,
}: {
  entryIds?: string[] | undefined;
  detailEntry?: InboxStored | undefined;
  bankSource?: string | undefined;
  bankAccountId?: string | undefined;
  readSource?: string | undefined;
}) {
  useAmountPrivacy();
  const [editing, setEditing] = useState<ListedBooking | null>(null);
  const [learnTransferId, setLearnTransferId] = useState<string | null>(null);
  const [proposal, setProposal] = useState<SavingsExecutionProposal | null>(null);
  const proposalTrigger = useRef<HTMLElement | null>(null);
  const closeProposal = () => {
    setProposal(null);
    requestAnimationFrame(() => proposalTrigger.current?.focus());
  };
  const trigger = useRef<HTMLElement | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const toast = useToast();
  const qc = useQueryClient();
  const edit = async (id: string, prefill?: BookingPrefill) => {
    if (loading) return;
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setLoading(id);
    try {
      const { booking } = await request<{ booking: ListedBooking }>(
        'GET',
        `/api/bookings/${encodeURIComponent(id)}`,
      );
      setEditing(prefillBooking(booking, prefill));
    } catch (error) {
      toast.show({ message: errorText(error) });
      void qc.invalidateQueries({ queryKey: LEDGER_KEY });
    } finally {
      setLoading(null);
    }
  };
  const body = (
    <InboxBody
      entryIds={entryIds}
      detailEntry={detailEntry}
      bankSource={bankSource}
      bankAccountId={bankAccountId}
      readSource={readSource}
      onEdit={(id, prefill) => void edit(id, prefill)}
      loadingId={loading}
      onTransferConfirmed={setLearnTransferId}
      onSavings={(item) => {
        proposalTrigger.current = document.activeElement as HTMLElement;
        setProposal(item);
      }}
    />
  );
  return (
    <>
      {REDESIGN_ENABLED ? (
        <div className="inbox-redesign" data-redesign="inbox">
          {body}
        </div>
      ) : (
        body
      )}
      {learnTransferId && <AssignmentLearnOffer bookingId={learnTransferId} transfer />}
      <BookingPanel
        state={editing ? { mode: 'edit', booking: editing } : null}
        onClose={() => {
          setEditing(null);
          requestAnimationFrame(() => trigger.current?.focus());
        }}
      />
      {proposal && (
        <TradePanel id="neu" proposal={proposal} onClose={closeProposal} onSaved={closeProposal} />
      )}
    </>
  );
}

/** Carry the inline row's choice into the form, but never overwrite what the booking holds. */
function prefillBooking(
  booking: ListedBooking,
  prefill: BookingPrefill | undefined,
): ListedBooking {
  if (!prefill) return booking;
  const [only] = booking.splits;
  const open =
    booking.splits.length === 1 &&
    only &&
    !only.categoryId &&
    !only.incomeTypeId &&
    !only.contactId &&
    !only.transferId;
  return {
    ...booking,
    ...(!booking.payeeId && prefill.payeeId
      ? { payeeId: prefill.payeeId, payeeName: prefill.payeeName }
      : {}),
    ...(open && prefill.categoryId
      ? {
          splits: [{ ...only, categoryId: prefill.categoryId, categoryName: prefill.categoryName }],
        }
      : {}),
  };
}

function InboxBody({
  entryIds,
  detailEntry,
  bankSource,
  bankAccountId,
  readSource,
  onEdit,
  onTransferConfirmed,
  loadingId,
  onSavings,
}: {
  entryIds?: string[] | undefined;
  detailEntry?: InboxStored | undefined;
  bankSource?: string | undefined;
  bankAccountId?: string | undefined;
  readSource?: string | undefined;
  onEdit: (id: string, prefill?: BookingPrefill) => void;
  onTransferConfirmed: (id: string) => void;
  loadingId: string | null;
  onSavings: (proposal: SavingsExecutionProposal) => void;
}) {
  if (bankAccountId)
    return (
      <AccountBankInboxBody
        accountId={bankAccountId}
        onEdit={onEdit}
        onTransferConfirmed={onTransferConfirmed}
        loadingId={loadingId}
        onSavings={onSavings}
      />
    );
  if (readSource)
    return (
      <ReadSourceMovementsBody
        sourceId={readSource}
        onEdit={onEdit}
        onTransferConfirmed={onTransferConfirmed}
        loadingId={loadingId}
        onSavings={onSavings}
      />
    );
  if (detailEntry)
    return (
      <InboxBodyContent
        entries={[detailEntry]}
        count={undefined}
        totalEntries={1}
        countsByKind={undefined}
        pending={false}
        error={null}
        onRetry={() => undefined}
        showReceipts={false}
        serverPaginated={false}
        hasMore={false}
        loadingMore={false}
        loadMore={() => undefined}
        onEdit={onEdit}
        onTransferConfirmed={onTransferConfirmed}
        loadingId={loadingId}
        onSavings={onSavings}
        detailView
      />
    );
  if (entryIds)
    return (
      <FilteredInboxBody
        entryIds={entryIds}
        bankSource={bankSource}
        onEdit={onEdit}
        onTransferConfirmed={onTransferConfirmed}
        loadingId={loadingId}
        onSavings={onSavings}
      />
    );
  return (
    <PaginatedInboxBody
      bankSource={bankSource}
      onEdit={onEdit}
      onTransferConfirmed={onTransferConfirmed}
      loadingId={loadingId}
      onSavings={onSavings}
    />
  );
}

type InboxBodyProps = {
  onEdit: (id: string, prefill?: BookingPrefill) => void;
  onTransferConfirmed: (id: string) => void;
  loadingId: string | null;
  onSavings: (proposal: SavingsExecutionProposal) => void;
};

/** A separate account-keyed queue; account navigation never changes global Prüfen filters. */
function AccountBankInboxBody({ accountId, ...props }: InboxBodyProps & { accountId: string }) {
  const queue = useInfiniteQuery(
    inboxPagesQuery('all', undefined, 'newest', undefined, 'umsaetze', undefined, accountId),
  );
  const loadingMore = useRef(false);
  const loadMore = async () => {
    if (loadingMore.current || queue.isFetching || !queue.hasNextPage) return;
    loadingMore.current = true;
    try {
      await queue.fetchNextPage();
    } finally {
      loadingMore.current = false;
    }
  };
  const failed = queue.isError && !queue.isFetchNextPageError;
  const pages = failed ? [] : (queue.data?.pages ?? []);
  const firstPage = pages[0];
  return (
    <InboxBodyContent
      {...props}
      entries={pages.flatMap((page) => page.entries)}
      count={firstPage?.count}
      totalEntries={firstPage?.totalEntries}
      countsByKind={firstPage?.countsByKind}
      countsByCause={firstPage?.countsByCause}
      pending={queue.isPending}
      error={failed ? queue.error : null}
      nextPageError={queue.isFetchNextPageError ? queue.error : null}
      onRetry={() => void queue.refetch()}
      onRetryNextPage={() => void loadMore()}
      showReceipts={false}
      serverPaginated
      accountScoped
      hasMore={queue.hasNextPage}
      loadingMore={queue.isFetching}
      loadMore={() => void loadMore()}
    />
  );
}

function ReadSourceMovementsBody({ sourceId, ...props }: InboxBodyProps & { sourceId: string }) {
  const [title, setTitle] = useState('');
  const queue = useInfiniteQuery(readSourceMovementsQuery(sourceId, title));
  const firstPage = queue.data?.pages[0];
  const entries = queue.data?.pages.flatMap((page) => page.entries) ?? [];
  return (
    <>
      <div className="inbox-filters">
        <label>
          Bewegungen nach Titel
          <select className="select" value={title} onChange={(e) => setTitle(e.target.value)}>
            <option value="">Alle Titel</option>
            {Object.entries(firstPage?.countsByTitle ?? {}).map(([name, count]) => (
              <option key={name} value={name}>
                {name} · {count}
              </option>
            ))}
          </select>
        </label>
      </div>
      <InboxBodyContent
        {...props}
        entries={entries}
        count={firstPage?.count}
        totalEntries={firstPage?.totalEntries}
        countsByKind={undefined}
        countsByCause={firstPage?.countsByTitle}
        groupByTitle
        pending={queue.isPending}
        error={queue.isError && !queue.isFetchNextPageError ? queue.error : null}
        nextPageError={queue.isFetchNextPageError ? queue.error : null}
        onRetry={() => void queue.refetch()}
        onRetryNextPage={() => void queue.fetchNextPage()}
        showReceipts={false}
        serverPaginated
        hasMore={queue.hasNextPage}
        loadingMore={queue.isFetching}
        loadMore={() => {
          if (!queue.isFetching) void queue.fetchNextPage();
        }}
      />
    </>
  );
}

function FilteredInboxBody({
  entryIds,
  bankSource,
  ...props
}: InboxBodyProps & { entryIds?: string[] | undefined; bankSource?: string | undefined }) {
  useAmountPrivacy();
  const queue = useQuery(inboxQuery(bankSource));
  const entries =
    queue.data?.entries.filter((item) => !entryIds || entryIds.includes(item.id)) ?? [];
  const countsByKind = entries.reduce<Partial<Record<InboxKind, number>>>((counts, item) => {
    counts[item.kind] = (counts[item.kind] ?? 0) + 1;
    return counts;
  }, {});
  return (
    <InboxBodyContent
      {...props}
      entries={entries}
      count={queue.data ? entries.length : undefined}
      totalEntries={entries.length}
      countsByKind={countsByKind}
      pending={queue.isPending}
      error={queue.isError ? queue.error : null}
      onRetry={() => void queue.refetch()}
      showReceipts={false}
      serverPaginated={false}
      hasMore={false}
      loadingMore={false}
      loadMore={() => undefined}
    />
  );
}

function PaginatedInboxBody(props: InboxBodyProps & { bankSource?: string | undefined }) {
  const hash = useLocation({ select: (location) => location.hash });
  const accountAnchor = !props.bankSource && hash === 'account-reminder-title';
  // A new anchor landing initializes its source once; later user selections keep this lifecycle.
  return (
    <PaginatedInboxBodyContent
      key={accountAnchor ? 'account-anchor' : 'queue'}
      {...props}
      accountAnchor={accountAnchor}
    />
  );
}

function PaginatedInboxBodyContent({
  bankSource,
  accountAnchor,
  ...props
}: InboxBodyProps & { bankSource?: string | undefined; accountAnchor: boolean }) {
  useAmountPrivacy();
  const search = useSearch({ strict: false }) as InboxSearch;
  const navigate = useNavigate();
  // `auto` lets the server open on the part with open work; the part then stays put while the
  // user works through it, even when it empties.
  const [pinned, setPinned] = useState<InboxSegment>();
  const [taskSource, setTaskSource] = useState<
    'accounts' | 'plan' | 'receipts' | 'payslips' | 'other' | undefined
  >(() => (accountAnchor ? 'accounts' : undefined));
  const queue = useInfiniteQuery(
    inboxPagesQuery(
      search.aufgaben,
      bankSource,
      bankSource ? (search.dateSort ?? 'newest') : undefined,
      bankSource ? search.fromDate : undefined,
      search.teil ?? (accountAnchor ? 'aufgaben' : 'auto'),
      pinned,
      undefined,
      !bankSource &&
        (search.teil === 'aufgaben' || (!search.teil && pinned === 'aufgaben')) &&
        (taskSource === 'plan' || taskSource === 'payslips' || taskSource === 'other')
        ? taskSource
        : undefined,
      REDESIGN_ENABLED && bankSource ? search.bankRecap : undefined,
    ),
  );
  // The source queue does not carry segment totals. Reuse the canonical global query for
  // the area's tabs, without changing the source queue or treating missing totals as zero.
  const segmentOverview = useInfiniteQuery({
    ...inboxPagesQuery(search.aufgaben),
    enabled: REDESIGN_ENABLED && Boolean(bankSource),
  });
  const loadingNextPage = useRef(false);
  const fetchNextPage = async () => {
    if (loadingNextPage.current || queue.isFetching || !queue.hasNextPage) return;
    loadingNextPage.current = true;
    try {
      await queue.fetchNextPage();
    } finally {
      loadingNextPage.current = false;
    }
  };
  // Numbers from before a write stay visible but are marked as not final until the queue is re-read.
  const refreshing = useInboxRefreshing();
  const pages = queue.data?.pages ?? [];
  const entries = pages.flatMap((page) => page.entries);
  const firstPage = pages[0];
  const queueSegments = bankSource ? undefined : firstPage?.segments;
  usePublishInboxQueueTotal(queueSegments && queueSegments.umsaetze + queueSegments.aufgaben);
  const shown = REDESIGN_ENABLED && bankSource ? 'umsaetze' : (search.teil ?? firstPage?.segment);
  const resolved = firstPage?.segment;
  if (!search.teil && !pinned && resolved) setPinned(resolved);
  const totals =
    REDESIGN_ENABLED && bankSource ? segmentOverview.data?.pages[0]?.segments : firstPage?.segments;
  const segmentCounts =
    (REDESIGN_ENABLED || !bankSource) && totals && shown ? { shown, counts: totals } : undefined;
  const fatalError = queue.isError && !queue.isFetchNextPageError ? queue.error : null;
  useEffect(() => {
    if (accountAnchor && shown === 'aufgaben' && taskSource === 'accounts' && !fatalError)
      document.getElementById('account-reminder-title')?.scrollIntoView?.({ block: 'start' });
  }, [accountAnchor, shown, taskSource, fatalError, firstPage]);
  const planState = usePlanTaskState(REDESIGN_ENABLED && !bankSource);
  const entrySourceSelected =
    taskSource === 'plan' || taskSource === 'payslips' || taskSource === 'other';
  const isPhone = useIsPhone();
  const sortControl = bankSource ? (
    <label>
      <span className={REDESIGN_ENABLED ? 'sr-only' : undefined}>Datumssortierung</span>
      <select
        className="select"
        value={search.dateSort ?? 'newest'}
        onChange={(event) =>
          void navigate({
            to: '.',
            search: { ...search, dateSort: event.target.value, gruppe: undefined },
            replace: true,
          } as never)
        }
      >
        <option value="newest">Neueste zuerst</option>
        <option value="oldest">Älteste zuerst</option>
      </select>
    </label>
  ) : null;
  const filterControls = (
    <div className="inbox-filters">
      {bankSource && (
        <>
          {(!REDESIGN_ENABLED || isPhone) && sortControl}
          <label>
            Ab Datum
            <input
              className="input"
              type="date"
              value={search.fromDate ?? ''}
              onChange={(event) =>
                void navigate({
                  to: '.',
                  search: {
                    ...search,
                    fromDate: event.target.value || undefined,
                    gruppe: undefined,
                  },
                  replace: true,
                } as never)
              }
            />
          </label>
        </>
      )}
      <label>
        Zeitraum der Aufgaben
        <select
          className="select"
          value={search.aufgaben ?? 'all'}
          onChange={(event) =>
            void navigate({
              to: '/konten/pruefen',
              search: {
                ...search,
                aufgaben: event.target.value === 'all' ? undefined : event.target.value,
                gruppe: undefined,
              },
            } as never)
          }
        >
          <option value="all">Alle</option>
          <option value="current">Aktueller Monat</option>
          <option value="historical">Historische Nacharbeit</option>
        </select>
      </label>
      <p>
        {firstPage
          ? `Aktuell: ab ${longDay(`${firstPage.asOf.slice(0, 7)}-01`)} · Historisch: davor`
          : 'Zeitraum wird geladen.'}
      </p>
    </div>
  );
  return (
    <>
      {segmentCounts && (
        <InboxHeaderItem slot="inbox-segments">
          <Segmented<InboxSegment>
            className={`inbox-segments${refreshing ? ' inbox-counts-stale' : ''}`}
            label="Teil von Prüfen"
            stretch
            value={segmentCounts.shown}
            options={[
              {
                value: 'umsaetze',
                label: `Umsätze${REDESIGN_ENABLED ? '' : ' ·'} ${segmentCounts.counts.umsaetze}`,
              },
              {
                value: 'aufgaben',
                label: `Aufgaben${REDESIGN_ENABLED ? '' : ' ·'} ${segmentCounts.counts.aufgaben}`,
              },
            ]}
            onChange={(teil) =>
              void navigate({
                to: '/konten/pruefen',
                search: {
                  ...search,
                  teil,
                  gruppe: undefined,
                  ...(REDESIGN_ENABLED && teil === 'aufgaben'
                    ? { bankSource: undefined, bankRecap: undefined }
                    : {}),
                },
              } as never)
            }
          />
        </InboxHeaderItem>
      )}
      {segmentCounts && (
        <InboxHeaderItem slot="inbox-info">
          <InboxCountRule refreshing={refreshing} />
        </InboxHeaderItem>
      )}
      {REDESIGN_ENABLED ? (
        <>
          {!isPhone && <InboxHeaderItem slot="inbox-sort">{sortControl}</InboxHeaderItem>}
          <InboxHeaderItem slot="inbox-actions">
            <DocumentUploadButton />
            {!search.bankSource && (
              <AppLink
                className="btn btn-ghost"
                to="/konten/pruefen"
                search={{ ...search, modus: 'gefuehrt' }}
              >
                Prüfen durchgehen
              </AppLink>
            )}
          </InboxHeaderItem>
          <InboxHeaderItem slot="inbox-filters">
            <KontenMenu
              label="Filter"
              icon={<Filter size={16} aria-hidden="true" />}
              iconOnly={isPhone}
            >
              {filterControls}
            </KontenMenu>
          </InboxHeaderItem>
          {(search.aufgaben || search.fromDate) && (
            <div className="inbox-period-chip">
              {search.aufgaben === 'current'
                ? 'Aktueller Monat'
                : search.aufgaben === 'historical'
                  ? 'Historische Nacharbeit'
                  : `Ab ${longDay(search.fromDate!)}`}
            </div>
          )}
        </>
      ) : (
        filterControls
      )}
      {segmentCounts?.shown === 'aufgaben' && firstPage?.taskSources && (
        <section aria-label="Aufgaben nach Quelle">
          {fatalError && !entrySourceSelected && (
            <ErrorNote what="Aufgaben" error={fatalError} onRetry={() => void queue.refetch()} />
          )}
          {!queue.isPending && !fatalError && (
            <>
              {firstPage.readSourceSummaries && (
                <ReadSourceSummaries summaries={firstPage.readSourceSummaries} />
              )}
              <h2 className={REDESIGN_ENABLED ? 'sr-only' : undefined}>
                Offene Aufgaben · {segmentCounts.counts.aufgaben}
                {refreshing && <span aria-hidden="true"> (wird aktualisiert …)</span>}
              </h2>
              <p className={REDESIGN_ENABLED ? 'sr-only' : undefined}>
                Der Zeitraum gilt für Plan, Gehaltszettel und Weitere Aufgaben. Kontoprüfungen und
                Belege bleiben unabhängig davon sichtbar.
              </p>
              <TaskSourceSummary
                counts={firstPage.taskSources}
                selected={taskSource}
                onSelect={setTaskSource}
                planState={planState}
                renderDetail={
                  REDESIGN_ENABLED
                    ? (source) =>
                        source === 'accounts' ? (
                          <section aria-labelledby="account-reminder-title">
                            <h3 id="account-reminder-title" className="sr-only">
                              Konten prüfen
                            </h3>
                            <AccountReviewRows items={firstPage.accountReminders ?? []} />
                          </section>
                        ) : source === 'receipts' ? (
                          <ReceiptSection />
                        ) : null
                    : undefined
                }
              />
              {REDESIGN_ENABLED && <ContactQualityRows />}
              {!REDESIGN_ENABLED && taskSource === 'accounts' && (
                <section aria-labelledby="account-reminder-title">
                  <h3 id="account-reminder-title">Konten prüfen</h3>
                  <AccountReminderRows items={firstPage.accountReminders ?? []} />
                </section>
              )}
              {!REDESIGN_ENABLED && taskSource === 'receipts' && <ReceiptSection />}
              {!REDESIGN_ENABLED && <AutoResolvedHistory items={firstPage.autoResolved ?? []} />}
            </>
          )}
        </section>
      )}
      {(segmentCounts?.shown !== 'aufgaben' ||
        !firstPage?.taskSources ||
        taskSource === 'plan' ||
        taskSource === 'payslips' ||
        taskSource === 'other') && (
        <InboxBodyContent
          {...props}
          entries={entries}
          count={firstPage?.count}
          bankProgress={firstPage?.bankProgress}
          segmentCounts={segmentCounts}
          countsRefreshing={refreshing}
          readSourceSummaries={
            segmentCounts?.shown === 'umsaetze' || firstPage?.taskSources
              ? undefined
              : firstPage?.readSourceSummaries
          }
          totalEntries={firstPage?.totalEntries}
          countsByKind={firstPage?.countsByKind}
          countsByCause={firstPage?.countsByCause}
          pending={queue.isPending}
          error={queue.isError && !queue.isFetchNextPageError ? queue.error : null}
          nextPageError={queue.isFetchNextPageError ? queue.error : null}
          onRetry={() => void queue.refetch()}
          onRetryNextPage={() => void fetchNextPage()}
          showReceipts={
            !bankSource && segmentCounts?.shown !== 'umsaetze' && !firstPage?.taskSources
          }
          serverPaginated
          hasMore={queue.hasNextPage}
          loadingMore={queue.isFetching}
          loadMore={() => void fetchNextPage()}
        />
      )}
      {REDESIGN_ENABLED && firstPage && shown === 'umsaetze' && (
        <OverspentCategories month={firstPage.asOf.slice(0, 7)} />
      )}
      {REDESIGN_ENABLED && firstPage && (
        <p className="inbox-source-date">Stand {longDay(firstPage.asOf)}</p>
      )}
    </>
  );
}

/**
 * What the Prüfen number contains. Crypto movements are listed separately (Aufgaben, "Bewegungen in
 * Datenquellen", from the same queue response) and are not part of it.
 */
function InboxCountRule({ refreshing }: { refreshing: boolean }) {
  return (
    <div className="inbox-count-rule" aria-busy={refreshing}>
      <p className="inbox-counts-status" aria-hidden="true">
        {refreshing ? 'Zahlen werden aktualisiert …' : ''}
      </p>
      <KontenMenu
        label="Was zählt bei Prüfen?"
        icon={<CircleHelp size={16} aria-hidden="true" />}
        iconOnly
      >
        <p>
          Die Zahl bei „Prüfen“ ist die Summe aus Umsätzen und Aufgaben. „Bewegungen zu prüfen“ aus
          Datenquellen, etwa der Krypto-Lesequelle, stehen getrennt unter Aufgaben mit eigener
          Anzahl und sind in dieser Zahl nicht enthalten.
        </p>
      </KontenMenu>
    </div>
  );
}

/** Overspent categories are no Prüfen work, even if an old or mocked response still carries them. */
type TaskEntry = Exclude<InboxEntry, InboxEnvelope>;

function InboxBodyContent({
  entries: received,
  count,
  bankProgress,
  totalEntries,
  countsByKind,
  countsByCause,
  segmentCounts,
  countsRefreshing = false,
  detailView = false,
  groupByTitle = false,
  accountScoped = false,
  readSourceSummaries,
  pending,
  error,
  nextPageError,
  onRetry,
  onRetryNextPage,
  showReceipts,
  serverPaginated,
  hasMore,
  loadingMore,
  loadMore,
  onEdit,
  onTransferConfirmed,
  loadingId,
  onSavings,
}: InboxBodyProps & {
  entries: InboxEntry[];
  count: number | undefined;
  bankProgress?: { reviewed: number; total: number } | undefined;
  totalEntries: number | undefined;
  countsByKind: Partial<Record<InboxKind, number>> | undefined;
  countsByCause?: Record<string, number> | undefined;
  /** Konten › Prüfen: open work per part and the part shown. */
  segmentCounts?: { shown: InboxSegment; counts: Record<InboxSegment, number> } | undefined;
  /** The numbers shown belong to the state before a write; they are marked as not final. */
  countsRefreshing?: boolean;
  detailView?: boolean;
  groupByTitle?: boolean;
  accountScoped?: boolean;
  readSourceSummaries?: { sourceId: string | null; name: string; count: number }[] | undefined;
  pending: boolean;
  error: Error | null;
  nextPageError?: Error | null;
  onRetry: () => void;
  onRetryNextPage?: () => void;
  showReceipts: boolean;
  serverPaginated: boolean;
  hasMore: boolean | undefined;
  loadingMore: boolean;
  loadMore: () => void;
}) {
  useAmountPrivacy();
  const entries = received.filter((entry): entry is TaskEntry => entry.type !== 'envelope');
  const headingId = useId();
  const routeSearch = useSearch({ strict: false }) as InboxSearch;
  const search: Partial<InboxSearch> = accountScoped ? {} : routeSearch;
  const navigate = useNavigate();
  const writes = useLedgerWrites();
  const pendingPatches = usePendingBookingPatches();
  const write = useBudgetWrite();
  const [busy, setBusy] = useState<string | null>(null);
  const [learnBookingId, setLearnBookingId] = useState<string | null>(null);
  const offerBankRule = (id: string, transfer?: boolean) => {
    if (transfer) onTransferConfirmed(id);
    else setLearnBookingId(id);
  };
  const [shown, setShown] = useState(INBOX_PAGE_SIZE);
  const [expandedTitle, setExpandedTitle] = useState<string | null>(null);
  const [selectedBank, setSelectedBank] = useState<Set<string>>(new Set());
  const [preparedBank, setPreparedBank] = useState(
    new Map<string, PreparedBankSuggestion | undefined>(),
  );
  const prepareBank = useCallback((id: string, suggestion: PreparedBankSuggestion | undefined) => {
    setPreparedBank((previous) => {
      if (JSON.stringify(previous.get(id)) === JSON.stringify(suggestion)) return previous;
      const next = new Map(previous);
      next.set(id, suggestion);
      return next;
    });
  }, []);
  const resolve = async (item: InboxStored) => {
    if (busy) return;
    setBusy(item.id);
    await write(
      () => resolveInbox(item.id),
      () => 'Aufgabe als erledigt markiert.',
    );
    setBusy(null);
  };
  const groupAccounts =
    REDESIGN_ENABLED && !accountScoped && !detailView && segmentCounts?.shown === 'umsaetze';
  const recap = useQuery({
    queryKey: [...INBOX_KEY, 'bank-sync-recap'],
    queryFn: () => request<BankSyncRecapData>('GET', '/api/bank-sync/recap'),
    enabled: groupAccounts,
    refetchInterval: 30_000,
  });
  const [collapsed, setCollapsed] = useState(readCollapsedAccounts);
  const toggleAccount = (id: string) => {
    if (!collapsed.has(id)) {
      const ids = new Set(
        accountGroups.find((account) => account.id === id)?.entries.map((row) => row.id),
      );
      setPreparedBank((previous) => new Map([...previous].filter(([rowId]) => !ids.has(rowId))));
    }
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(BANK_COLLAPSE_KEY, JSON.stringify([...next]));
      } catch {
        /* Device storage can be unavailable. */
      }
      return next;
    });
  };
  const accountGroups = groupAccounts
    ? bankAccountGroups(
        entries,
        (recap.data?.accounts ?? []).filter(
          (account) => !search.bankSource || account.sourceId === search.bankSource,
        ),
      )
    : [];
  const bankLayout = REDESIGN_ENABLED && (groupAccounts || entries.some(isBankInboxRow));
  const groups: (Exclude<InboxKind, 'overspent'> | null)[] =
    bankLayout || accountScoped || search.bankSource || groupByTitle
      ? [null]
      : (Object.keys(LABELS) as Exclude<InboxKind, 'overspent'>[]);
  const displayGroups: InboxDisplayGroup[] = groupAccounts
    ? accountGroups.map((account) => ({ kind: null, account, all: account.entries }))
    : groups.flatMap((kind): InboxDisplayGroup[] => {
        const isHistorical = (item: (typeof entries)[number]) =>
          item.type === 'stored' && item.historical === true;
        if (kind !== 'stale_value')
          return [
            {
              kind,
              account: undefined,
              all: kind ? entries.filter((item) => item.kind === kind) : entries,
            },
          ];
        const stale = entries.filter((item) => item.kind === kind);
        return [
          { kind, account: undefined, all: stale.filter((item) => !isHistorical(item)) },
          { kind, account: undefined, historical: true, all: stale.filter(isHistorical) },
        ];
      });
  const visibleGroups = visibleInboxGroups(displayGroups, collapsed, serverPaginated, shown);
  const visibleBankRows = visibleGroups.flatMap(({ items }) =>
    items.filter((item) => {
      if (!isBankInboxRow(item)) return false;
      const cause =
        groupAccounts || !serverPaginated || detailView
          ? null
          : groupByTitle && item.type === 'stored'
            ? item.title
            : inboxCause(item);
      const total = cause
        ? (countsByCause?.[cause] ??
          items.filter(
            (member) =>
              (groupByTitle && member.type === 'stored' ? member.title : inboxCause(member)) ===
              cause,
          ).length)
        : 1;
      return (
        !(total > 1 || groupByTitle) ||
        (groupByTitle || accountScoped
          ? expandedTitle === cause
          : search.gruppe === items.find((member) => inboxCause(member) === cause)?.id)
      );
    }),
  );
  const visibleSelection = bankSelectionIds(visibleBankRows, selectedBank);
  if (visibleSelection.size !== selectedBank.size) setSelectedBank(visibleSelection);
  const canLoadMore = serverPaginated ? Boolean(hasMore) : entries.length > shown;
  const remaining = serverPaginated
    ? Math.max((totalEntries ?? entries.length) - entries.length, 0)
    : entries.length - shown;
  if (
    accountScoped &&
    !pending &&
    !error &&
    !nextPageError &&
    count === 0 &&
    !bankProgress?.total &&
    entries.length === 0 &&
    !learnBookingId
  )
    return null;
  const reviewProgress = (segmentCounts?.shown === 'umsaetze' || search.bankSource) &&
    bankProgress &&
    bankProgress.total > 0 && (
      <div className="bank-review-progress">
        <p>
          {bankProgress.total - bankProgress.reviewed} offen · {bankProgress.reviewed} von{' '}
          {bankProgress.total} geprüft
        </p>
        <progress
          value={bankProgress.reviewed}
          max={bankProgress.total}
          aria-label="Geprüfte Bankumsätze"
        />
      </div>
    );
  return (
    <section
      className={`kinbox${REDESIGN_ENABLED ? ' kinbox-v1' : ''}${bankLayout ? ' kinbox-bank-v1' : ''}`}
      aria-labelledby={headingId}
    >
      <SectionHead
        id={headingId}
        title={
          accountScoped
            ? 'Bankumsätze prüfen'
            : groupByTitle
              ? 'Bewegungen zu prüfen'
              : 'Offene Entscheidungen'
        }
        aside={(() => {
          const open =
            REDESIGN_ENABLED && search.bankRecap && count !== undefined
              ? count
              : segmentCounts
                ? segmentCounts.counts[segmentCounts.shown]
                : count;
          if (open === undefined) return undefined;
          return (
            <>
              {open} offen
              {countsRefreshing && <span aria-hidden="true"> · wird aktualisiert …</span>}
            </>
          );
        })()}
      />
      {!REDESIGN_ENABLED && reviewProgress}
      {pending && <LoadingNote what="Aufgaben" />}
      {groupAccounts && recap.isError && (
        <ErrorNote
          what="Kontenübersicht"
          error={recap.error}
          onRetry={() => void recap.refetch()}
        />
      )}
      {learnBookingId && <AssignmentLearnOffer bookingId={learnBookingId} />}
      {error && <ErrorNote what="Aufgaben" error={error} onRetry={onRetry} />}
      {!pending && !error && readSourceSummaries && (
        <ReadSourceSummaries summaries={readSourceSummaries} />
      )}
      {count === 0 &&
      REDESIGN_ENABLED &&
      !pending &&
      !error &&
      !accountScoped &&
      !readSourceSummaries?.length &&
      entries.length === 0 ? (
        <div className="inbox-empty-v1">
          <CircleCheck size={64} strokeWidth={1.2} aria-hidden="true" />
          <h2>{search.bankRecap ? 'Alle neuen Umsätze dieses Abrufs geprüft' : 'Alles geprüft'}</h2>
          <p>
            {search.bankRecap
              ? 'Frühere offene Aufgaben bleiben unter „Alle Aufgaben dieser Quelle“ verfügbar.'
              : 'Neue Buchungen aus dem Bank-Sync erscheinen hier.'}
          </p>
        </div>
      ) : (
        count === 0 && (
          <EmptyNote>
            {accountScoped
              ? 'Keine offenen Bankumsätze für dieses Konto.'
              : groupByTitle
                ? 'Keine offenen Bewegungen vorhanden.'
                : readSourceSummaries?.length
                  ? 'Keine offenen Entscheidungen vorhanden.'
                  : 'Prüfen leer. Es sind keine offenen Aufgaben vorhanden.'}
          </EmptyNote>
        )
      )}
      {!pending && !error && count !== 0 && entries.length === 0 && (
        <EmptyNote>
          {segmentCounts && segmentCounts.counts[segmentCounts.shown] === 0
            ? segmentCounts.shown === 'umsaetze'
              ? 'Keine offenen Umsätze.'
              : 'Keine offenen Aufgaben.'
            : 'Keine offenen Aufgaben in diesem Zeitraum.'}
        </EmptyNote>
      )}
      {(entries.length > 0 || accountGroups.length > 0) && (
        <>
          {search.bankSource && (
            <BankBulkActions
              rows={visibleBankRows}
              selected={visibleSelection}
              onSelect={setSelectedBank}
              prepared={(id) => preparedBank.get(id)}
              sourceId={search.bankSource}
            />
          )}
          <table className={`rev-table kinbox-table${bankLayout ? ' bank-v1-table' : ''}`}>
            <caption className="sr-only">
              {accountScoped
                ? 'Offene Bankumsätze dieses Kontos'
                : 'Offene Entscheidungen nach Typ'}
            </caption>
            {!bankLayout && REDESIGN_ENABLED && (
              <colgroup>
                <col className="inbox-col-mark" />
                <col />
                <col className="inbox-col-action" />
              </colgroup>
            )}
            {bankLayout ? (
              <thead>
                <tr>
                  <th scope="col">
                    <span className="sr-only">Auswahl</span>
                  </th>
                  <th scope="col">Empfänger</th>
                  <th scope="col">Konto · Quelle</th>
                  <th scope="col">Vorschlag</th>
                  <th scope="col" className="num">
                    Betrag
                  </th>
                  <th scope="col">Aktion</th>
                  <th scope="col">
                    <span className="sr-only">Weitere Aktionen</span>
                  </th>
                </tr>
              </thead>
            ) : (
              <thead>
                <tr>
                  <th className="tech" scope="col" colSpan={2}>
                    Aufgabe
                  </th>
                  <th className="tech rev-act" scope="col">
                    Aktion
                  </th>
                </tr>
              </thead>
            )}
            <tbody>
              {visibleGroups.flatMap(({ kind, account, all, items, historical }) => {
                if (!account && !items.length) return [];
                return [
                  <tr
                    className={
                      account ? 'bank-account-header' : `kgroup${bankLayout ? ' sr-only' : ''}`
                    }
                    data-account-id={account?.id}
                    key={
                      account?.id ?? `${kind ?? 'bank-source'}${historical ? '-historical' : ''}`
                    }
                  >
                    {!account && <td className="rev-mark" />}
                    <th scope="rowgroup" colSpan={account ? 7 : bankLayout ? 6 : 2}>
                      {account ? (
                        <BankAccountHeader
                          account={account}
                          collapsed={collapsed.has(account.id)}
                          onToggle={() => toggleAccount(account.id)}
                          scoped={Boolean(search.bankSource)}
                          hasMore={Boolean(hasMore)}
                        />
                      ) : (
                        <>
                          {kind
                            ? historical
                              ? 'Historische Bestände'
                              : LABELS[kind]
                            : accountScoped
                              ? 'Bankumsätze dieses Kontos'
                              : groupByTitle
                                ? 'Quellbewegungen'
                                : 'Aufgaben dieser Bankquelle'}{' '}
                          <span className="kgcount">
                            {kind
                              ? ((countsByKind as Record<string, number | undefined> | undefined)?.[
                                  historical ? 'stale_value_historical' : kind
                                ] ?? all.length)
                              : (totalEntries ?? all.length)}
                          </span>
                        </>
                      )}
                    </th>
                  </tr>,
                  ...(REDESIGN_ENABLED && kind === 'expected_payment' && !account && !bankLayout
                    ? (() => {
                        const proposals = items.filter(hasLinkProposalView);
                        return proposals.length
                          ? [
                              <tr className="link-proposal-holder" key="link-proposals">
                                <td className="rev-mark" />
                                <td colSpan={2}>
                                  <LinkProposalTable
                                    items={proposals}
                                    busyId={typeof busy === 'string' ? busy : null}
                                    onOpenBooking={onEdit}
                                    onReject={(entry) => void resolve(entry)}
                                  />
                                </td>
                              </tr>,
                            ]
                          : [];
                      })()
                    : []),
                  ...(account && collapsed.has(account.id)
                    ? []
                    : (kind === 'expected_payment' && REDESIGN_ENABLED && !bankLayout
                        ? items.filter((entry) => !hasLinkProposalView(entry))
                        : items
                      ).flatMap((item) => {
                        const causeOf = (entry: InboxEntry) =>
                          groupByTitle && entry.type === 'stored' ? entry.title : inboxCause(entry);
                        const cause =
                          groupAccounts || !serverPaginated || detailView ? null : causeOf(item);
                        const members = cause
                          ? items.filter((member) => causeOf(member) === cause)
                          : [item];
                        const total = cause ? (countsByCause?.[cause] ?? members.length) : 1;
                        if ((total > 1 || groupByTitle) && members[0]?.id !== item.id) return [];
                        const expanded =
                          groupByTitle || accountScoped
                            ? expandedTitle === cause
                            : search.gruppe === item.id;
                        const group =
                          total > 1 || groupByTitle ? (
                            <tr className="inbox-cause" key={`cause-${item.id}`}>
                              <td />
                              <td colSpan={bankLayout ? 6 : 2}>
                                <Button
                                  variant="ghost"
                                  aria-expanded={expanded}
                                  onClick={() =>
                                    groupByTitle || accountScoped
                                      ? setExpandedTitle(expanded ? null : cause)
                                      : void navigate({
                                          to: '.',
                                          search: {
                                            ...search,
                                            gruppe: expanded ? undefined : item.id,
                                          },
                                          replace: true,
                                        } as never)
                                  }
                                >
                                  {item.type === 'stored'
                                    ? groupByTitle
                                      ? item.title
                                      : `${item.title} · ${maskMoneyText(sourceWarningReason(item.detail, item.refType === 'read_source'))}`
                                    : 'Datenprüfung'}{' '}
                                  · {total} Aufgaben ·{' '}
                                  {expanded ? 'Einzelpunkte ausblenden' : 'Einzelpunkte anzeigen'}
                                </Button>
                                {members.length < total && (
                                  <p>
                                    {members.length} von {total} geladen · Weitere anzeigen lädt die
                                    nächsten Einzelpunkte.
                                  </p>
                                )}
                              </td>
                            </tr>
                          ) : null;
                        return [
                          group,
                          ...((total > 1 || groupByTitle) && !expanded
                            ? []
                            : members.map((item) => (
                                <InboxRow
                                  key={item.id}
                                  item={item}
                                  bankLayout={bankLayout}
                                  bankSelected={selectedBank.has(item.id)}
                                  onBankSelect={
                                    // Bulk actions need the source whose queue is shown.
                                    search.bankSource
                                      ? (checked) =>
                                          setSelectedBank((current) => {
                                            const next = new Set(current);
                                            if (checked && next.size < 100) next.add(item.id);
                                            else next.delete(item.id);
                                            return next;
                                          })
                                      : undefined
                                  }
                                  onBankPrepare={prepareBank}
                                  detailView={detailView || groupByTitle}
                                  onBankConfirmed={offerBankRule}
                                  busy={
                                    busy === item.id ||
                                    (loadingId !== null &&
                                      item.type === 'booking' &&
                                      loadingId === item.bookingId)
                                  }
                                  onEdit={onEdit}
                                  onSavings={onSavings}
                                  onResolve={() => {
                                    if (item.type === 'stored') void resolve(item);
                                  }}
                                  onConfirm={(id) =>
                                    writes.patch.mutate({
                                      id,
                                      patch: { status: 'confirmed', acceptInReview: true },
                                    })
                                  }
                                  onConfirmInline={(id, patch) =>
                                    writes.patch.mutate({ id, patch })
                                  }
                                  confirming={
                                    item.type === 'booking' && pendingPatches.has(item.bookingId)
                                  }
                                />
                              ))),
                        ];
                      })),
                ];
              })}
            </tbody>
          </table>
          {nextPageError && onRetryNextPage && (
            <ErrorNote what="weitere Aufgaben" error={nextPageError} onRetry={onRetryNextPage} />
          )}
          {canLoadMore && (
            <Button
              variant="ghost"
              className="inbox-more"
              disabled={loadingMore}
              onClick={() => {
                if (loadingMore) return;
                if (serverPaginated) loadMore();
                else setShown((rows) => rows + INBOX_PAGE_SIZE);
              }}
            >
              Weitere anzeigen ({remaining} von {totalEntries ?? entries.length} noch verborgen)
            </Button>
          )}
          <p className="inbox-hint">
            Eine Warnung nur als erledigt markieren, wenn ihre Ursache geklärt ist. Das Markieren
            ändert keine Buchung und repariert keine Datenquelle.
          </p>
        </>
      )}
      {REDESIGN_ENABLED && reviewProgress}
      {showReceipts && (
        <>
          <ReceiptSection />
        </>
      )}
    </section>
  );
}

function InboxRow({
  bankLayout = false,
  bankSelected,
  onBankSelect,
  onBankPrepare,
  detailView = false,
  onBankConfirmed,
  item,
  busy,
  onEdit,
  onSavings,
  onResolve,
  onConfirm,
  onConfirmInline,
  confirming,
}: {
  bankLayout?: boolean;
  bankSelected: boolean;
  onBankSelect: ((checked: boolean) => void) | undefined;
  onBankPrepare: (id: string, suggestion: PreparedBankSuggestion | undefined) => void;
  detailView?: boolean;
  onBankConfirmed: (id: string, transfer?: boolean) => void;
  item: TaskEntry;
  busy: boolean;
  onEdit: (id: string, prefill?: BookingPrefill) => void;
  onSavings: (proposal: SavingsExecutionProposal) => void;
  onResolve: () => void;
  onConfirm: (id: string) => void;
  onConfirmInline: (id: string, patch: BookingPatch) => void;
  confirming: boolean;
}) {
  useAmountPrivacy();
  const search = useSearch({ strict: false }) as InboxSearch;
  if (item.type === 'stored' && item.refType === 'spritmonitor' && item.refId)
    return (
      <tr className="rev-row" data-testid="inbox-row">
        <td className="rev-mark">
          <InboxTypeIcon entry={item} />
        </td>
        <td className="rev-what" colSpan={bankLayout ? 4 : undefined}>
          <strong>{item.title}</strong>
          {detailView ? <SpritmonitorReview rowKey={item.refId} /> : <span>{item.detail}</span>}
        </td>
        <td className="rev-act kact" colSpan={bankLayout ? 2 : undefined}>
          <div className="inbox-row-actions">
            {!detailView && (
              <AppLink
                className="btn btn-ghost btn-sm"
                to={`/konten/pruefen/${encodeURIComponent(item.id)}`}
                search={search}
                state={{ inboxOpenedInApp: true }}
              >
                Tankung prüfen
              </AppLink>
            )}
            <AppLink
              className="btn btn-ghost btn-sm"
              to="/einstellungen/datenquellen"
              hash="spritmonitor-source-title"
            >
              Datenquelle prüfen
            </AppLink>
          </div>
        </td>
      </tr>
    );
  if (isBankInboxRow(item))
    return (
      <BankInboxRow
        item={item}
        bankLayout={bankLayout}
        selected={bankSelected}
        onSelect={onBankSelect}
        onPrepared={onBankPrepare}
        onConfirmed={onBankConfirmed}
        onEdit={onEdit}
        onConfirm={onConfirm}
        onConfirmInline={onConfirmInline}
        onResolve={onResolve}
        busy={busy || confirming}
      />
    );
  return (
    <tr className={`rev-row${item.urgent ? ' is-urgent' : ''}`} data-testid="inbox-row">
      <td className="rev-mark">
        <div className="inbox-row-mark">
          <InboxTypeIcon entry={item} />
        </div>
      </td>
      <td className="rev-what" colSpan={bankLayout ? 4 : undefined}>
        <strong>
          {item.type === 'booking'
            ? `${item.payeeName ?? 'Buchung ohne Empfänger'} · ${nativeCurrency(item.amountCents, item.currency)}`
            : item.type === 'savings'
              ? `Sparplan: ${item.securityName} · ${nativeCurrency(item.amountCents, item.currency)}`
              : item.payslipDocument
                ? payslipDocumentTypeLabel(item.payslipDocument.documentType)
                : item.title}
        </strong>
        {item.type === 'stored' && item.payslipDocument ? (
          <PayslipDocumentCaption document={item.payslipDocument} />
        ) : item.type === 'stored' && item.kind === 'import' && !detailView ? (
          <span>
            {longDay(item.createdAt.slice(0, 10))} ·{' '}
            {maskMoneyText(sourceWarningReason(item.detail, item.refType === 'read_source'))}
          </span>
        ) : item.type === 'stored' &&
          item.kind === 'stale_value' &&
          item.refType === 'security' &&
          item.refId &&
          detailView ? (
          <QuoteCause securityId={item.refId} createdAt={item.createdAt} detail={item.detail} />
        ) : item.type === 'stored' && item.refType === 'read_source' ? (
          <ReadSourceDetail detail={item.detail} />
        ) : (
          <span>
            {item.type === 'booking'
              ? `${longDay(item.date)} · ${item.accountName} · ${item.missingSplits} ${item.missingSplits === 1 ? 'Anteil' : 'Anteile'} ohne Kategorie${item.status === 'pending' ? ' · vorgemerkt' : ''}${item.memo ? ` · ${item.memo}` : ''}`
              : item.type === 'savings'
                ? `${longDay(item.date)} · ${item.accountName} · Ausführung anhand der Abrechnung prüfen`
                : item.type === 'stored' &&
                    item.refType === 'security' &&
                    item.kind === 'stale_value'
                  ? storedQuoteWarningText(item.detail)
                  : maskMoneyText(item.detail ?? '')}
          </span>
        )}
        {item.type === 'booking' && <QueuedChangeStatus bookingId={item.bookingId} />}
        {item.type === 'booking' && item.status !== 'reconciled' && (
          <BookingAssignmentReview
            id={item.bookingId}
            onApplied={(canLearn) => {
              if (canLearn) onBankConfirmed(item.bookingId);
            }}
          />
        )}
        {item.type === 'stored' && item.refType === 'payslip-intake' && item.refId && (
          <PayslipIntakeDetail id={item.refId} />
        )}
        {item.type === 'stored' && item.refType === 'account-reconciliation' && item.refId && (
          <ReconciliationChanges accountId={item.refId} />
        )}
      </td>
      <td className="rev-act kact" colSpan={bankLayout ? 2 : undefined}>
        <div className="inbox-row-actions">
          {item.type === 'booking' ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => onEdit(item.bookingId)}
              >
                Zuordnen
              </Button>
              {item.status === 'pending' && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={confirming}
                  onClick={() => onConfirm(item.bookingId)}
                >
                  Bestätigen
                </Button>
              )}
              {item.status === 'pending' && item.source === 'bank' && (
                <BankBookingMerge bookingId={item.bookingId} />
              )}
            </>
          ) : item.type === 'savings' ? (
            <Button variant="ghost" onClick={() => onSavings(item)}>
              Ausführung prüfen
            </Button>
          ) : item.refType === 'payslip-intake' && item.refId ? (
            <AppLink className="btn btn-ghost btn-sm" to="/reports/gehalt">
              Gehaltsreport
            </AppLink>
          ) : (
            <>
              {item.refType === 'bank-sync-candidate' && item.refId && (
                <BankCandidate
                  id={item.refId}
                  disabled={busy}
                  description={item.title}
                  onConfirmed={onBankConfirmed}
                />
              )}
              {(item.kind === 'import' ||
                (item.kind === 'stale_value' && item.refType === 'security')) &&
                !detailView && (
                  <AppLink
                    className="btn btn-ghost btn-sm"
                    to={`/konten/pruefen/${encodeURIComponent(item.id)}`}
                    search={search}
                    state={{ inboxOpenedInApp: true }}
                  >
                    Warnung erklären
                  </AppLink>
                )}
              <LinkProposalAction item={item} disabled={busy} onOpenBooking={onEdit} />
              <SourceLink item={item} />
              {item.refType !== 'account-reconciliation' &&
                !(item.kind === 'stale_value' && item.refType === 'security') && (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={onResolve}>
                    {item.refType === 'bank-sync-candidate'
                      ? 'Nicht übernehmen'
                      : item.refType === 'expected_occurrence'
                        ? REDESIGN_ENABLED && item.linkProposal
                          ? 'Ablehnen'
                          : 'Nicht zuordnen'
                        : 'Als erledigt markieren'}
                  </Button>
                )}
            </>
          )}
        </div>
      </td>
    </tr>
  );
}

function BankInboxRow({
  bankLayout,
  item,
  selected,
  onSelect,
  onPrepared,
  onConfirmed,
  onEdit,
  onConfirm,
  onConfirmInline,
  onResolve,
  busy,
}: {
  bankLayout: boolean;
  item: TaskEntry;
  selected: boolean;
  onSelect: ((checked: boolean) => void) | undefined;
  onPrepared: (id: string, suggestion: PreparedBankSuggestion | undefined) => void;
  onConfirmed: (id: string, transfer?: boolean) => void;
  onEdit: (id: string, prefill?: BookingPrefill) => void;
  onConfirm: (id: string) => void;
  onConfirmInline: (id: string, patch: BookingPatch) => void;
  onResolve: () => void;
  busy: boolean;
}) {
  useAmountPrivacy();
  const isPhone = useIsPhone();
  const [candidate, setCandidate] = useState<PreparedBankSuggestion>();
  const [merge, setMerge] = useState<PreparedBankSuggestion>();
  const [rule, setRule] = useState<PreparedBankSuggestion>();
  // Bulk preparation skips untouched candidate renders, while handlers use the latest actions.
  const rowActions = useRef({ onSelect, onResolve });
  useLayoutEffect(() => {
    rowActions.current = { onSelect, onResolve };
  }, [onSelect, onResolve]);
  const selectRow = useCallback((checked: boolean) => rowActions.current.onSelect?.(checked), []);
  const resolveRow = useCallback(() => rowActions.current.onResolve(), []);
  const prepared = merge ?? rule;
  const prepareCandidate = useCallback(
    (suggestion: PreparedBankSuggestion | undefined) => {
      setCandidate(suggestion);
      onPrepared(item.id, suggestion);
    },
    [onPrepared, item.id],
  );
  const prepareRule = useCallback(
    (
      suggestion: Parameters<
        NonNullable<ComponentProps<typeof BookingAssignmentReview>['onPrepared']>
      >[0],
    ) =>
      setRule(
        suggestion
          ? {
              action: 'rule',
              ruleId: suggestion.id,
              revision: suggestion.revision,
              label: suggestion.name,
            }
          : undefined,
      ),
    [],
  );
  // Candidate preparation is reported by its form; booking preparation combines merge/rule paths.
  useEffect(() => {
    if (item.type === 'booking' && !bankLayout) onPrepared(item.id, prepared);
  }, [item.type, item.id, onPrepared, prepared, bankLayout]);
  const data =
    item.type === 'booking' ? item : item.type === 'stored' ? item.bankCandidate : undefined;
  const suggestion = item.type === 'stored' ? item.bankCandidate?.suggestion : undefined;
  const rowPrepared = item.type === 'booking' ? prepared : candidate;
  if (bankLayout && item.type === 'booking')
    return (
      <BankBookingRow
        item={item}
        selected={selected}
        onSelect={onSelect ? selectRow : undefined}
        onPrepared={onPrepared}
        onEdit={onEdit}
        onConfirmed={onConfirmed}
        onConfirmInline={onConfirmInline}
        busy={busy}
      />
    );
  if (bankLayout && item.type === 'stored' && item.refId)
    return (
      <BankCandidateRow
        item={item}
        selected={selected}
        onSelect={onSelect ? selectRow : undefined}
        onPrepared={onPrepared}
        onConfirmed={onConfirmed}
        onResolve={resolveRow}
        busy={busy}
      />
    );
  const actions = (
    <div className="inbox-row-actions">
      {item.type === 'stored' && item.refId ? (
        <>
          <BankCandidate
            id={item.refId}
            triggerLabel={bankLayout ? (candidate?.bulkSafe ? 'Bestätigen' : 'Prüfen') : undefined}
            disabled={busy}
            description={
              data
                ? `${data.payeeName || data.memo || 'Bankumsatz'} · ${nativeCurrency(data.amountCents, data.currency)} · ${longDay(data.date)} · ${data.accountName}`
                : item.title
            }
            onConfirmed={onConfirmed}
            onPrepared={prepareCandidate}
          />
          {!bankLayout && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={onResolve}>
              Nicht übernehmen
            </Button>
          )}
        </>
      ) : item.type === 'booking' ? (
        <BankReview suggestion={prepared}>
          <BookingAssignmentReview
            id={item.bookingId}
            onPrepared={prepareRule}
            onApplied={(canLearn) => {
              if (canLearn) onConfirmed(item.bookingId);
            }}
          />
          {item.status === 'pending' && (
            <BankBookingMerge bookingId={item.bookingId} onPrepared={setMerge} />
          )}
          <Button variant="ghost" disabled={busy} onClick={() => onEdit(item.bookingId)}>
            Zuordnen
          </Button>
          {item.status === 'pending' && (
            <Button variant="ghost" disabled={busy} onClick={() => onConfirm(item.bookingId)}>
              Bestätigen
            </Button>
          )}
        </BankReview>
      ) : null}
    </div>
  );
  if (bankLayout)
    return (
      <tr className="rev-row bank-inbox-row bank-v1-row" data-testid="inbox-row">
        <td className="bank-v1-select">
          {onSelect && !isPhone && (
            <label className="bank-select">
              <input
                type="checkbox"
                checked={selected}
                disabled={busy}
                aria-label={`Bankzeile auswählen: ${data?.payeeName ?? data?.memo ?? item.id}`}
                onChange={(event) => onSelect(event.target.checked)}
              />
            </label>
          )}
        </td>
        <td className="bank-v1-payee">
          <strong>
            {data?.payeeName || data?.memo || (item.type === 'stored' ? item.title : 'Bankumsatz')}
          </strong>
          <span>{data ? shortDay(data.date) : 'Datum nicht verfügbar'}</span>
          <small className="bank-v1-phone-source">
            {data?.accountName} · {item.type === 'stored' ? 'Bank-Sync' : 'Bankbuchung'}
          </small>
        </td>
        <td className="bank-v1-source">
          <span>{data?.accountName ?? 'Konto nicht verfügbar'}</span>
          <small>{item.type === 'stored' ? 'Bank-Sync' : 'Bankbuchung'}</small>
        </td>
        <td className="bank-v1-suggestion">
          <span
            title={suggestion?.label}
            className={`bank-suggestion-pill${rowPrepared?.bulkSafe ? ' is-safe' : ''}`}
          >
            {rowPrepared?.bulkSafe ? (
              <Check size={14} aria-hidden="true" />
            ) : (
              <CircleHelp size={14} aria-hidden="true" />
            )}
            {rowPrepared?.label ??
              (suggestion?.needsReview ? 'Unbekannt' : suggestion?.label) ??
              'Unbekannt'}
          </span>
        </td>
        <td className="bank-v1-amount num">
          {data ? nativeCurrency(data.amountCents, data.currency) : '—'}
        </td>
        <td className="bank-v1-action">{actions}</td>
        <td className="bank-v1-more">
          {(item.type === 'stored' || onSelect) && (
            <KontenMenu
              label="Weitere Aktionen"
              icon={<MoreHorizontal size={16} aria-hidden="true" />}
              iconOnly
            >
              {onSelect && isPhone && (
                <label className="bank-select">
                  <input
                    type="checkbox"
                    checked={selected}
                    disabled={busy}
                    aria-label={`Bankzeile auswählen: ${data?.payeeName ?? data?.memo ?? item.id}`}
                    onChange={(event) => onSelect(event.target.checked)}
                  />
                  Auswählen
                </label>
              )}
              {item.type === 'stored' && (
                <Button variant="ghost" disabled={busy} onClick={onResolve}>
                  Nicht übernehmen
                </Button>
              )}
            </KontenMenu>
          )}
        </td>
      </tr>
    );
  return (
    <tr className="rev-row bank-inbox-row" data-testid="inbox-row">
      <td className="rev-mark">
        <div className="inbox-row-mark">
          <InboxTypeIcon entry={item} />
          {onSelect && (
            <label className="bank-select">
              <input
                type="checkbox"
                checked={selected}
                disabled={busy}
                aria-label={`Bankzeile auswählen: ${data?.payeeName ?? data?.memo ?? item.id}`}
                onChange={(event) => onSelect(event.target.checked)}
              />
            </label>
          )}
        </div>
      </td>
      <td className="rev-what">
        <strong>
          {data
            ? `${data.payeeName || data.memo || 'Bankumsatz'} · ${nativeCurrency(data.amountCents, data.currency)}`
            : item.type === 'stored'
              ? item.title
              : 'Bankumsatz'}
        </strong>
        <span>
          {data
            ? `${longDay(data.date)} · ${data.accountName}${data.memo && data.memo !== data.payeeName ? ` · ${data.memo}` : ''}`
            : item.type === 'stored'
              ? maskMoneyText(item.detail ?? '')
              : ''}
        </span>
        {suggestion && <span>{suggestion.label}</span>}
        {item.type === 'booking' && <QueuedChangeStatus bookingId={item.bookingId} />}
      </td>
      <td className="rev-act kact">{actions}</td>
    </tr>
  );
}

/** Offer only connected repair views; unknown/legacy references stay readable without inert links. */
function SourceLink({ item }: { item: InboxStored }) {
  useAmountPrivacy();
  if (item.refType === 'account-reconciliation' && item.refId)
    return (
      <AppLink
        className="btn btn-ghost btn-sm"
        to={`/konten/${encodeURIComponent(item.refId)}`}
        search={{ pruefen: 'reconcile' }}
      >
        Kontostand prüfen
      </AppLink>
    );
  if (
    item.refType === 'bank-sync' &&
    item.refId &&
    item.kind === 'reconciliation' &&
    item.id.startsWith('bank-balance:')
  )
    return (
      <AppLink className="btn btn-ghost btn-sm" to={`/konten/${encodeURIComponent(item.refId)}`}>
        Kontostand prüfen
      </AppLink>
    );
  if (
    item.refType === 'read_source' ||
    item.refType === 'bank-sync' ||
    item.refType === 'payslip-source'
  )
    return (
      <AppLink className="btn btn-ghost btn-sm" to="/einstellungen/datenquellen">
        Datenquelle prüfen
      </AppLink>
    );
  if (item.refType === 'category')
    return (
      <AppLink className="btn btn-ghost btn-sm" to="/plan/monat">
        Im Plan prüfen
      </AppLink>
    );
  if (item.refType === 'expected_payment')
    return (
      <AppLink className="btn btn-ghost btn-sm" to="/plan/erwartet">
        Wiederkehrende Zahlung prüfen
      </AppLink>
    );
  if (item.refType === 'encrypted_backup')
    return (
      <AppLink className="btn btn-ghost btn-sm" to="/einstellungen/sicherheit">
        Sicherheit prüfen
      </AppLink>
    );
  if (item.refType === 'restore_test')
    return (
      <AppLink className="btn btn-ghost btn-sm" to="/einstellungen/export">
        Sicherung prüfen
      </AppLink>
    );
  return null;
}

function BankAccountHeader({
  account,
  collapsed,
  onToggle,
  scoped,
  hasMore,
}: {
  account: ReturnType<typeof bankAccountGroups>[number];
  collapsed: boolean;
  onToggle: () => void;
  scoped: boolean;
  hasMore: boolean;
}) {
  const meta = account.recap;
  const open = account.entries.length > 0 || (!scoped && (meta?.openTotal ?? 0) > 0);
  const summary = (
    <>
      <strong>{maskMoneyText(account.name)}</strong>
      <span className="text-muted">
        {meta?.syncedAt &&
          `${new Date(meta.syncedAt).toLocaleString('de-AT', { timeZone: 'Europe/Vienna' })} · `}
        {!open
          ? 'nichts offen'
          : meta?.result
            ? `${meta.result.fetched} abgerufen · ${meta.result.linked} verknüpft · ${meta.result.new} neu vorgemerkt`
            : null}
      </span>
    </>
  );
  return (
    <div className={`bank-account-summary${!open ? ' is-muted' : ''}`}>
      {open ? (
        <Button variant="ghost" aria-expanded={!collapsed} onClick={onToggle}>
          <ChevronDown
            size={16}
            aria-hidden="true"
            className={collapsed ? 'is-collapsed' : undefined}
          />
          {summary}
        </Button>
      ) : (
        <div>{summary}</div>
      )}
      {meta?.running && (
        <p role="status">Abruf läuft – angezeigt bleibt das letzte vollständige Ergebnis.</p>
      )}
      {meta?.status === 'error' && (
        <p>Abruf fehlgeschlagen – angezeigt bleibt das letzte vollständige Ergebnis.</p>
      )}
      {open && !account.entries.length && !collapsed && hasMore && (
        <p>Weitere anzeigen lädt die offenen Umsätze dieses Kontos.</p>
      )}
    </div>
  );
}
