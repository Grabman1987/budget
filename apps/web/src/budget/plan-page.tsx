import { useCoverAllPreview } from './cover-all-preview';
import { usePlanGroupOrder } from './plan-group-order';
import { PlanContactAdvances } from './plan-contact-advances';
import { AllocationBar } from '../reports/allocation-bar';
import './plan-allocation-labels.css';
import './plan-redesign.css';
import {
  PlanMonthLead,
  PlanRowState,
  PlanReadUtilities,
  PlanUnclassifiedReadout,
  planMonthTerms,
  planRowState,
} from './plan-presentation';
import { IncomeTargetsCard } from './income-targets-card';
import {
  useAmountPrivacy,
  Button,
  ClassSwatch,
  DimensionChain,
  Select,
  TextInput,
  cx,
} from '@budget/ui';
import { coverShortfall, overspentEnvelopes, todayInVienna } from '@budget/domain';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../api/http';
import { useLocation, useNavigate, useSearch } from '@tanstack/react-router';
import { TriangleAlert, ArrowLeftRight, Check, CircleCheck, ChevronDown, Info } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { expectedQuery, incomeQuery, type MonthIncome } from '../expected/api';
import { PLAN_MONAT } from '../nav/pages';
import { PageFrame } from '../pages/placeholder-page';
import { SettingsFormDialog } from '../pages/settings-form-dialog';
import { eur, longDay } from '../ledger/format';
import { accountsQuery } from '../ledger/queries';
import { ErrorNote, LoadingNote } from '../ledger/states';
import { monthLabel, shiftMonth } from '../nav/month';
import { currentMonth, useMonth } from '../shell/use-month';
import { useInboxCount } from '../shell/inbox';
import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import { AppLink } from '../shell/app-link';
import { setMonthSpan, useIsPhone, useMonthSpan } from './month-span';
import { MultiTable } from './plan-multi';
import { ActivityLink } from './activity-link';
import { PlanUncategorizedRows } from './plan-uncategorized';
import { PlanAssignSheet } from './plan-assign-sheet';
import { DistributeFlow } from './distribute-flow';
import {
  categoryNameMatches,
  filterPlanRows,
  type PlanFilter,
  type PlanFilterSearch,
} from './plan-filters';
import { AssignCell, assignGhost, ghostSource } from './assign-cell';
import { OptionenMenu, VerteilenMenu } from './plan-menus';
import {
  assign,
  coverAll,
  budgetMonthsQuery,
  budgetQuery,
  budgetUncategorizedQuery,
  type BudgetMonthView,
} from './budget-api';
import { CategoryIcon } from './category-icon';
import { ASTRA_PREVIEW } from '../shell/astra-preview';
import { IncomeButton } from '../expected/income-panel';
import { PlanInspector } from './plan-inspector';
import { MonthStatement, NextMonthCoverage } from './plan-overview';
import { QuickAssignActions } from './quick-assign-actions';
import { patchCategory } from './api';
import {
  barFor,
  spendingBar,
  CLASS_TEXT,
  expectedDues,
  freeCoverCents,
  coverSourceLabel,
  groupStatus,
  isCard,
  isCashOver,
  monthStatus,
  moveGuard,
  planGroups,
  planMulti,
  planRows,
  shareText,
  splitState,
  statusText,
  suggestions,
  unassignPlan,
  type PlanContext,
  type PlanGroup,
  type PlanRow,
  type PlanView,
} from './plan-model';
import { BUDGET_KEY, categoriesQuery, useBudgetWrite } from './use-category-writes';
import { CategoryPanel, type PanelState } from './category-panel';
import { PlanPageFrame } from './plan-page-frame';
import { usePlanDensity } from './plan-density';
import { usePlanHistory } from './plan-history';
import { Undo2, Redo2, CircleAlert, Wallet } from 'lucide-react';
import { MonthSwitch } from '../shell/month-switch';

/** `05.10.` of `2026-10-05`. */
const dayMonth = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}.`;

const RAIL_LABEL = {
  stage: 'Wasserfall-Stufen',
  time: 'Fälligkeiten',
  group: 'Gruppen',
  class: 'Klassen',
  triage: 'Triage',
};

declare module '@tanstack/history' {
  interface HistoryState {
    planActivityReturn?: {
      month: string;
      view: PlanView;
      selectedIds: string[];
      collapsedKeys: string[];
      inspector: { id: string; month: string } | null;
      phoneSelection: boolean;
      compactHead?: boolean;
    };
  }
}

/**
 * Plan › Monat (port of `design/prototype/plan.html`): "Zu verteilen" with its dimension chain and
 * the 50/30/20 band, the triage bar when something needs action, the waterfall rail and the parts
 * list of the envelopes. Every figure comes from `/api/budget/:month`.
 */
export function PlanMonthPage() {
  useAmountPrivacy();
  const [month] = useMonth();
  const receivedIncome = useQuery(incomeQuery(month));
  const span = useMonthSpan();
  const months = useMemo(
    () => Array.from({ length: span }, (_, i) => shiftMonth(month, i)),
    [month, span],
  );
  // The leftmost month drives hero, triage, inspector and title block; the others only fill columns.
  // One month is the single-month call; several months are ONE batch call (the server derives the
  // facts and the history once, not once per month column).
  const first = useQuery({ ...budgetQuery(months[0]!), enabled: months.length === 1 });
  const batch = useQuery({ ...budgetMonthsQuery(months), enabled: months.length > 1 });
  const budget = months.length === 1 ? first : batch;
  const data = months.length === 1 ? first.data : batch.data?.months[months[0]!];
  const columns = months.map((m) => (months.length === 1 ? first.data : batch.data?.months[m]));
  const views = columns.every((v) => v) ? columns.map((v) => v!) : null;
  // The detail keeps received/expected progress separate from the budget-month basis.
  const navigate = useNavigate();
  const openIncome = () =>
    void navigate({
      to: '/plan/monat/einnahmen',
      search: { monat: month },
      state: { planDetailOpenedInApp: true },
    });
  const incomeCents = REDESIGN_ENABLED
    ? data?.summary.incomeCents
    : receivedIncome.data?.receivedCents;
  const income =
    incomeCents !== undefined ? <IncomeButton value={eur(incomeCents)} onOpen={openIncome} /> : '–';
  return (
    <MonthFrame month={month} income={income}>
      <div
        className={cx('plan plan-month', REDESIGN_ENABLED && 'plan-month-v2')}
        aria-busy={budget.isFetching}
      >
        {budget.isPending && <LoadingNote what="Kategorien" />}
        {data && budget.isFetching && <LoadingNote what="Monatswerte" />}
        {budget.isError && (
          <ErrorNote what="Kategorien" error={budget.error} onRetry={() => void budget.refetch()} />
        )}
        {data && (
          <PlanBody
            key={month}
            month={month}
            months={months}
            data={data}
            fromLastSession={budget.dataUpdatedAt === 0 && budget.isFetching}
            views={views}
            onIncome={openIncome}
            monthIncome={receivedIncome.data}
          />
        )}
      </div>
    </MonthFrame>
  );
}

function MonthFrame({
  month,
  income,
  children,
}: {
  month: string;
  income: ReactNode;
  children: ReactNode;
}) {
  if (!REDESIGN_ENABLED)
    return (
      <PageFrame meta={PLAN_MONAT} income={income}>
        {children}
      </PageFrame>
    );
  return (
    <PlanPageFrame
      page="monat"
      title={monthLabel(month)}
      heading={false}
      className="plan-month-frame"
      period={<MonthSwitch heading={monthLabel(month)} />}
      actions={
        <>
          {/* #1381: no empty "Einnahmen –" tile while the value is not known. */}
          {income !== '–' && (
            <span
              className="month-reference-income"
              title="Alles, was im Monat auf Zu verteilen eingeht (Budget-Einnahmen). Die Karte „Geplante Einnahmen“ zählt nur erwartete Zahlungen."
            >
              Einnahmen im Budget {income}
            </span>
          )}
          <AppLink
            className="btn btn-ghost btn-sm plan-close"
            to={`/monatsabschluss/${month}`}
            search={{}}
          >
            Monat abschließen
          </AppLink>
        </>
      }
    >
      {children}
      <p className="plan-v2-source">
        Stand {longDay(todayInVienna())} · Monatszuweisung {monthLabel(month)}
      </p>
    </PlanPageFrame>
  );
}

function PlanBody({
  month,
  months,
  data,
  fromLastSession = false,
  views,
  onIncome,
  monthIncome,
}: {
  month: string;
  /** The visible months, leftmost first (`month` is the first). */
  months: string[];
  data: BudgetMonthView;
  /** The figures come from the last session and are being read again. */
  fromLastSession?: boolean;
  /** All visible months once loaded. */
  views: BudgetMonthView[] | null;
  onIncome: () => void;
  monthIncome?: MonthIncome | undefined;
}) {
  useAmountPrivacy();
  const write = useBudgetWrite();
  const density = usePlanDensity();
  const history = usePlanHistory();
  const span = useMonthSpan();
  const qc = useQueryClient();
  const [previewChanged, setPreviewChanged] = useState(false);
  const computedAssign = async (items: Array<{ categoryId: string; assignedCents: number }>) => {
    try {
      // OFF and intentional absolute edits keep their existing writer. Never fall back
      // to an unguarded ON preview when an old/offline snapshot lacks its basis.
      if (REDESIGN_ENABLED && !data.previewBasis) throw new ApiError(409, 'plan_preview_changed');
      const result = await assign(
        month,
        items,
        undefined,
        REDESIGN_ENABLED ? data.previewBasis : undefined,
      );
      setPreviewChanged(false);
      return result;
    } catch (error) {
      if (error instanceof ApiError && error.code === 'plan_preview_changed') {
        setPreviewChanged(true);
        await qc.invalidateQueries({ queryKey: BUDGET_KEY });
      }
      throw error;
    }
  };
  const [categoryForm, setCategoryForm] = useState<PanelState>(null);
  const accounts = useQuery(accountsQuery()).data?.accounts ?? [];
  const expected = useQuery(expectedQuery()).data;
  const search = useSearch({ strict: false }) as PlanFilterSearch & {
    ansicht?: 'triage';
    kategorie?: string;
  };
  const navigate = useNavigate();
  const legacyTriage = search.ansicht === 'triage' && search.filter === undefined;
  const filter = search.filter ?? (legacyTriage ? 'overspent' : 'all');
  const filterChips = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if ((filter === 'attention' || filter === 'uncategorized') && filterChips.current)
      filterChips.current.scrollLeft = 0;
  }, [filter]);
  const nameQuery = search.q ?? '';
  const filterTuple = JSON.stringify([filter, nameQuery, legacyTriage]);
  const [capturedFilter, setCapturedFilter] = useState(filterTuple);
  const uncategorized = useInfiniteQuery({
    ...budgetUncategorizedQuery(month),
    enabled: filter === 'uncategorized',
  });
  const changeFilter = (next: PlanFilter, query = nameQuery) => {
    if (view === 'triage') setView('group');
    clearSelection();
    setCollapsed(new Set());
    void navigate({
      to: '/plan/monat',
      resetScroll: false,
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        ansicht: undefined,
        filter: next === 'all' ? undefined : next,
        q: query || undefined,
      }),
    });
  };
  const savedPlan = useLocation({ select: (location) => location.state.planActivityReturn });
  const restoredPlan = savedPlan?.month === month ? savedPlan : null;
  const liveIds = new Set(data.categories.map((category) => category.id));
  const [view, setView] = useState<PlanView>(
    legacyTriage
      ? 'triage'
      : restoredPlan?.view === 'triage'
        ? 'group'
        : (restoredPlan?.view ?? 'group'),
  );
  const phone = useIsPhone();
  const [distribute, setDistribute] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [targetPreview, setTargetPreview] = useState(false);
  const [applyingTargets, setApplyingTargets] = useState(false);
  const [targetPreviewError, setTargetPreviewError] = useState(false);
  const targetPreviewBusy = useRef(false);
  const targetPreviewReturn = useRef<HTMLElement | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => {
    const keys = new Set(
      planGroups(months.length > 1 ? 'group' : view, planRows(data), data, {
        month,
        today: todayInVienna(),
        cardName: () => 'Kreditkarte',
        ...(expected && { expected: expectedDues(expected) }),
      }).map((group) => group.key),
    );
    // Restored navigation state wins; otherwise the owner's remembered folding (review 26.11, #1358).
    return new Set(
      (restoredPlan ? restoredPlan.collapsedKeys : readStoredCollapsed()).filter((key) =>
        keys.has(key),
      ),
    );
  });
  useEffect(() => {
    if (REDESIGN_ENABLED) writeStoredCollapsed(collapsed);
  }, [collapsed]);
  const groupFocusAfterToggle = useRef<string | null>(null);
  useLayoutEffect(() => {
    const key = groupFocusAfterToggle.current;
    groupFocusAfterToggle.current = null;
    if (key !== null) {
      document
        .getElementById(`grp-${key}`)
        ?.querySelector<HTMLButtonElement>('.grp-toggle')
        ?.focus();
    }
  }, [collapsed]);
  const [editing, setEditing] = useState<string | null>(null);
  const savedInspector = useLocation({ select: (location) => location.state.planInspector });
  const candidateInspector = restoredPlan ? restoredPlan.inspector : savedInspector;
  const restored =
    candidateInspector &&
    months.includes(candidateInspector.month) &&
    liveIds.has(candidateInspector.id)
      ? candidateInspector
      : null;
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    new Set(
      restoredPlan
        ? restoredPlan.selectedIds.filter((id) => liveIds.has(id))
        : restored
          ? [restored.id]
          : [],
    ),
  );
  const [open, setOpen] = useState<{ id: string; month: string } | null>(restored);
  const [phoneSelection, setPhoneSelection] = useState(
    phone && Boolean(restoredPlan?.phoneSelection),
  );
  // Back/Forward changes URL state without going through changeFilter. Drop only this
  // component's stale selection before committing the new filtered list.
  if (capturedFilter !== filterTuple) {
    setCapturedFilter(filterTuple);
    setView(legacyTriage ? 'triage' : view === 'triage' ? 'group' : view);
    setSelected(new Set());
    setOpen(null);
    setPhoneSelection(false);
    setEditing(null);
    setCollapsed(new Set());
  }
  const historyFilter = useRef(filterTuple);
  useEffect(() => {
    if (historyFilter.current === filterTuple) return;
    historyFilter.current = filterTuple;
    if (!window.history.state?.planInspector && !window.history.state?.planActivityReturn) return;
    const state = { ...window.history.state };
    delete state.planInspector;
    delete state.planActivityReturn;
    window.history.replaceState(state, '');
  }, [filterTuple]);
  const selectionReturn = useRef<string | null>(null);
  // #1007: on the phone a tap on a category opens the full-screen "Zuweisen" instead of the inspector.
  const phoneRedesign = REDESIGN_ENABLED && phone;
  const [assignId, setAssignId] = useState<string | null>(null);
  const selectionBar = useRef<HTMLElement>(null);
  const [selectionHeight, setSelectionHeight] = useState(0);
  const [selectionTopbarHeight, setSelectionTopbarHeight] = useState(44);
  useLayoutEffect(() => {
    const bar = selectionBar.current;
    if (!phoneSelection || !bar) return;
    const topbar = bar.closest('.plan-grid')?.querySelector<HTMLElement>('.plan-topbar');
    const measure = () => {
      setSelectionHeight(bar.getBoundingClientRect().height);
      setSelectionTopbarHeight(topbar?.getBoundingClientRect().height ?? 44);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    if (topbar) observer.observe(topbar);
    return () => observer.disconnect();
  }, [phoneSelection]);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 767px)');
    const resetPhoneSelection = () => {
      if (phoneSelection && !window.matchMedia(query.media).matches) {
        setPhoneSelection(false);
        setSelected(new Set());
        setOpen(null);
      }
    };
    query.addEventListener('change', resetPhoneSelection);
    return () => query.removeEventListener('change', resetPhoneSelection);
  }, [phoneSelection]);
  const inspect = (id: string, selectedMonth = month) => {
    selectionReturn.current = id;
    setPhoneSelection(false);
    setSelected(new Set([id]));
    setOpen({ id, month: selectedMonth });
  };
  const clearSelection = (focus = false) => {
    if (window.history.state?.planInspector || window.history.state?.planActivityReturn) {
      const state = { ...window.history.state };
      delete state.planInspector;
      delete state.planActivityReturn;
      window.history.replaceState(state, '');
    }
    if (focus) {
      const id =
        open?.id ?? (phone && phoneSelection ? selectionReturn.current : null) ?? [...selected][0];
      const target =
        document.querySelector<HTMLButtonElement>(`.pname[data-category-id="${id}"]`) ??
        (phone ? document.querySelector<HTMLElement>('.plan-menu-optionen summary') : null);
      target?.focus();
    }
    setPhoneSelection(false);
    setSelected(new Set());
    setOpen(null);
  };
  const categoryTree = useQuery({
    ...categoriesQuery(),
    enabled: REDESIGN_ENABLED || categoryForm !== null || selected.size > 0 || open !== null,
  });
  const groupOrder = usePlanGroupOrder(categoryTree.data);
  useEffect(() => {
    if (!selected.size && !open && !phoneSelection) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !categoryForm &&
        !editing &&
        !document.querySelector('dialog[open], .plan-popover[open]')
      ) {
        event.preventDefault();
        clearSelection(true);
      }
    };
    const outside = (event: MouseEvent) => {
      // S3 puts phone privacy/theme controls in Search. Opening or using that
      // shell surface must retain the current category and its form/cover source.
      if (
        REDESIGN_ENABLED &&
        event.target instanceof Element &&
        event.target.closest('.m-head, [role="dialog"]')
      )
        return;
      if (
        phone &&
        (phoneSelection ||
          (event.target instanceof Element && event.target.closest('.plan-menu-optionen')))
      )
        return;
      // A control that was removed while handling this very click (e.g. the inspector's own
      // overview list swapping to the selection) is not an outside click.
      if (
        event.target instanceof Element &&
        event.target.isConnected &&
        !event.target.closest(
          '.plan-inspector, .prow, .pgroup, .plan-select, dialog, .toast, .quick-assign-actions, .plan-menu-verteilen, .plan-calm-toolbar, .m-profile',
        )
      )
        clearSelection();
    };
    window.addEventListener('keydown', escape);
    window.addEventListener('click', outside);
    return () => {
      window.removeEventListener('keydown', escape);
      window.removeEventListener('click', outside);
    };
  });
  const [bulkSource, setBulkSource] = useState('suggested');
  const [covering, setCovering] = useState(false);
  const coverPreview = useCoverAllPreview(month, data);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || categoryForm || open)
        return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest('input, textarea, select, [contenteditable], [role="textbox"], dialog[open]')
      )
        return;
      const key = event.key.toLowerCase();
      if (key === 'g') {
        event.preventDefault();
        setCategoryForm({ mode: 'group' });
      } else if (key === 'c' && data.groups[0]) {
        event.preventDefault();
        setCategoryForm({ mode: 'edit', groupId: data.groups[0].id });
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [categoryForm, open, data.groups]);

  const s = data.summary;
  const today = todayInVienna();
  const ctx: PlanContext = {
    month,
    today,
    cardName: (id) => accounts.find((a) => a.id === id)?.name ?? 'Kreditkarte',
    ...(expected && { expected: expectedDues(expected) }),
  };
  const rows = planRows(data);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const panelView = views?.find((v) => v.summary.month === open?.month) ?? data;
  const allRows = planRows({
    ...data,
    categories: data.categories.map((c) => ({ ...c, hiddenAt: null })),
  });
  const panelRows =
    panelView === data
      ? allRows
      : planRows({
          ...panelView,
          categories: panelView.categories.map((c) => ({ ...c, hiddenAt: null })),
        });
  // Several months show the "Gruppen" layout; starting to distribute goes back to one month.
  const multi = months.length > 1 && !distribute;
  const shownView: PlanView = multi ? 'group' : view;
  // Presentation only: the canonical rows continue to feed figures and existing money actions.
  const displayView = (source: BudgetMonthView): BudgetMonthView =>
    REDESIGN_ENABLED
      ? {
          ...source,
          groups: [...source.groups].sort((a, b) => {
            const rank = (id: string) => {
              const index = groupOrder.order.findIndex((group) => group.id === id);
              return index < 0 ? source.groups.length : index;
            };
            return rank(a.id) - rank(b.id);
          }),
          categories: showHidden
            ? source.categories.map((category) => ({ ...category, hiddenAt: null }))
            : source.categories,
        }
      : source;
  const displayed = displayView(data);
  const unfilteredGroups = planGroups(
    shownView,
    REDESIGN_ENABLED ? planRows(displayed) : rows,
    displayed,
    ctx,
  );
  const multiGroups = views ? planMulti(views.map(displayView)) : [];
  // Legacy triage's All segment exits triage; other layouts retain their original row universe.
  const filterRows =
    shownView === 'triage' ? rows : unfilteredGroups.flatMap((group) => group.rows);
  // Multi-month rows match once when any visible month matches; their cells stay unchanged.
  const entries = multi
    ? multiGroups.flatMap((group) => group.rows)
    : filterRows.map((row) => ({ ...row, cells: [row] }));
  const namedEntries = entries.filter((row) => categoryNameMatches(row.name, nameQuery));
  const idsFor = (value: PlanFilter) =>
    new Set(
      namedEntries
        .filter((row) => row.cells.some((cell) => cell && filterPlanRows([cell], value).length > 0))
        .map((row) => row.id),
    );
  const uncategorizedLoading = uncategorized.isFetching && !uncategorized.isFetchingNextPage;
  const uncategorizedPages =
    uncategorizedLoading || uncategorized.isError ? [] : (uncategorized.data?.pages ?? []);
  const counts = {
    all: idsFor('all').size,
    attention: idsFor('attention').size,
    underfunded: idsFor('underfunded').size,
    overfunded: idsFor('overfunded').size,
    overspent: idsFor('overspent').size,
    available: idsFor('available').size,
    uncategorized:
      filter === 'uncategorized' && !uncategorizedLoading && !uncategorized.isError
        ? (uncategorizedPages[0]?.total ?? data.summary.uncategorizedCount ?? null)
        : (data.summary.uncategorizedCount ?? null),
  };
  const matchingIds = idsFor(filter);
  const narrowed = filter !== 'all' || Boolean(nameQuery.trim());
  const hiddenGroupIds = new Set(
    (multi ? (views ?? []) : [data]).flatMap((source) =>
      source.categories.filter((category) => category.hiddenAt).map((category) => category.groupId),
    ),
  );
  const keepGroup = (group: { key: string; rows: unknown[] }) =>
    group.rows.length > 0 ||
    (!narrowed &&
      !(REDESIGN_ENABLED && shownView === 'group' && !showHidden && hiddenGroupIds.has(group.key)));
  const groups = unfilteredGroups
    .map((group) => ({ ...group, rows: group.rows.filter((row) => matchingIds.has(row.id)) }))
    .filter(keepGroup);
  const visibleMultiGroups = multiGroups
    .map((group) => ({ ...group, rows: group.rows.filter((row) => matchingIds.has(row.id)) }))
    .filter(keepGroup);
  const visibleGroupIds = (multi ? visibleMultiGroups : groups).map((group) => group.key);
  const groupSort = {
    ...groupOrder,
    handle: (id: string, name: string) => groupOrder.handle(id, name, visibleGroupIds),
  };
  const collapsibleKeys = groups
    .filter(
      (g) => multi || shownView !== 'group' || g.rows.length !== 1 || (REDESIGN_ENABLED && phone),
    )
    .map((g) => g.key);
  const shownRows = groups.flatMap((g) => g.rows);
  const shownIds = new Set(shownRows.map((r) => r.id));
  const orderedRows = [...shownRows, ...rows.filter((r) => !shownIds.has(r.id))];
  const toggleSelected = (id: string) => {
    selectionReturn.current = id;
    setOpen(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const selectRows = (items: PlanRow[]) => {
    setOpen(null);
    setSelected((prev) => {
      const next = new Set(prev);
      const all = items.every((r) => prev.has(r.id));
      for (const r of items) {
        if (all) next.delete(r.id);
        else next.add(r.id);
      }
      return next;
    });
  };
  const startPhoneSelection = (id?: string) => {
    if (!phone) return;
    setOpen(null);
    if (!phoneSelection) setSelected(new Set(id ? [id] : []));
    else if (id) setSelected((previous) => new Set([...previous, id]));
    if (id) selectionReturn.current = id;
    setPhoneSelection(true);
  };
  const selectedIds = shownRows.filter((row) => selected.has(row.id)).map((row) => row.id);
  const tba = s.toBeAssignedCents;
  // The disabled "Geld verteilen" / "Wasserfall-Assistent" say why, in words next to them.
  const distributeBlock =
    tba < 0
      ? 'Zu viel zugewiesen'
      : tba === 0
        ? 'Nichts zu verteilen'
        : distribute
          ? 'Verteilung läuft'
          : null;
  const startDistribute = () => {
    setDistribute(true);
    setView('stage');
  };
  // #1055: the guided routine lives on the same URL (`?ablauf=verteilen`), ON only.
  const guided = REDESIGN_ENABLED && search.ablauf === 'verteilen';
  const setGuided = (open: boolean) =>
    void navigate({
      to: '/plan/monat',
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        ablauf: open ? 'verteilen' : undefined,
      }),
    });
  const sug = targetPreview
    ? Object.fromEntries(
        rows
          .filter((row) => !isCard(row) && row.needCents > 0)
          .map((row) => [row.id, row.needCents]),
      )
    : distribute
      ? suggestions(rows, tba)
      : {};
  const targetPreviewTotal = Object.values(sug).reduce((sum, value) => sum + value, 0);
  const closeTargetPreview = () => {
    setTargetPreview(false);
    window.requestAnimationFrame(() => targetPreviewReturn.current?.focus());
  };
  const urgent = overspentEnvelopes({ envelopes: rows });

  const setAssigned = (r: PlanRow, value: number) =>
    value !== r.assignedCents &&
    void write(
      () => assign(month, [{ categoryId: r.id, assignedCents: value }]),
      () => `${r.name}: ${eur(r.assignedCents)} → ${eur(value)} zugewiesen`,
    );
  const take = (ids: string[], awaitRefresh = true) => {
    const list = ids.filter((id) => sug[id]);
    const sum = list.reduce((a, id) => a + (sug[id] ?? 0), 0);
    if (!list.length) return Promise.resolve(undefined);
    return write(
      () =>
        computedAssign(
          list.map((id) => ({
            categoryId: id,
            assignedCents: byId.get(id)!.assignedCents + sug[id]!,
          })),
        ),
      () => `${eur(sum)} verteilt`,
      { awaitRefresh },
    ).then((done) => {
      if (done && sum >= tba) setDistribute(false);
      return done;
    });
  };
  const applyTargetPreview = () => {
    if (targetPreviewBusy.current || targetPreviewTotal <= 0) return;
    targetPreviewBusy.current = true;
    setApplyingTargets(true);
    setTargetPreviewError(false);
    void take(Object.keys(sug), false)
      .then((done) => {
        if (done) closeTargetPreview();
        else setTargetPreviewError(true);
      })
      .finally(() => {
        targetPreviewBusy.current = false;
        setApplyingTargets(false);
      });
  };
  const coverPool = rows
    .filter((r) => !isCard(r) && freeCoverCents(r) > 0)
    .sort((a, b) => freeCoverCents(b) - freeCoverCents(a));
  const missing = coverShortfall(
    rows.reduce((sum, r) => sum + r.overspentCents, 0),
    coverPool.map(freeCoverCents),
    tba,
    data.budgetMoney?.coverCapCents,
  );
  const source =
    bulkSource === 'suggested' ||
    (bulkSource === '' && tba > 0) ||
    coverPool.some((r) => r.id === bulkSource)
      ? bulkSource
      : 'suggested';
  const coverLabel =
    source === 'suggested'
      ? 'verfügbaren Kategorien'
      : source === ''
        ? 'Zu verteilen'
        : byId.get(source)!.name;
  const coverMonth = async () => {
    setCovering(true);
    await write(
      () => coverAll(month, source === 'suggested' ? undefined : source === '' ? null : source),
      (res) =>
        `${res.coveredCount} gedeckt, ${res.openCount} offen · ${eur(res.missingCents)} fehlen${res.openCount > 0 ? ' · auf freies Geld begrenzt' : ''}`,
    );
    setCovering(false);
  };
  const unassign = () => {
    const plan = unassignPlan(rows, -tba);
    void write(
      () =>
        computedAssign(
          plan.map(([id, v]) => ({
            categoryId: id,
            assignedCents: byId.get(id)!.assignedCents - v,
          })),
        ),
      () => `${eur(-tba)} zurückgenommen`,
    );
  };
  const toggleGroup = (key: string) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const jump = (key: string) => {
    setCollapsed((c) => new Set([...c].filter((k) => k !== key)));
    const row = document.getElementById(`grp-${key}`);
    if (!row) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    row.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    row.classList.add('is-flash');
    window.setTimeout(() => row.classList.remove('is-flash'), 900);
  };

  const coverControls = (urgent.length > 0 || tba < 0) && (
    <section className="triage" aria-labelledby="triage-title">
      <div className="head">
        <h2 id="triage-title">
          {urgent.length} {urgent.length === 1 ? 'Kategorie' : 'Kategorien'} überzogen ·{' '}
          {eur(rows.reduce((sum, r) => sum + r.overspentCents, 0))} zu decken
        </h2>
      </div>
      <p className="panel-sub">
        Decken verschiebt freies Geld zwischen Kategorien; die Summe auf deinen Konten bleibt
        gleich.
      </p>
      {missing > 0 && (
        <div className="cover-missing" role="note">
          <p>
            Es fehlen {eur(missing)} – Geld kommt nur durch Einnahmen oder Umbuchungen auf ein
            Budget-Konto (z. B. aus Tagesgeld oder Depot).
          </p>
          <p>
            Überziehungen werden im laufenden Monat gedeckt: Einnahme buchen oder Geld aus
            Tagesgeld/Depot auf ein Budget-Konto umbuchen. Ungedeckte Barüberziehungen mindern sonst
            im Folgemonat „Zu verteilen“; ungedeckte Kartenausgaben bleiben Kartenschuld.
          </p>
        </div>
      )}
      {urgent.length > 0 && (
        <div className="cover-all-controls">
          <label className="sr-only" htmlFor="cover-all-source">
            Quelle für alle Überziehungen
          </label>
          <Select
            id="cover-all-source"
            value={source}
            onChange={(e) => setBulkSource(e.target.value)}
          >
            <option value="suggested">Vorschläge · größtes Guthaben zuerst</option>
            {tba > 0 && <option value="">Zu verteilen · {eur(tba)}</option>}
            {coverPool.map((r) => (
              <option key={r.id} value={r.id}>
                {coverSourceLabel(r)}
              </option>
            ))}
          </Select>
          <Button
            variant="ghost"
            disabled={covering || (!coverPool.length && tba <= 0)}
            onClick={() => void coverMonth()}
          >
            Alle aus {coverLabel} decken
          </Button>
        </div>
      )}
      {tba < 0 && (
        <div className="cover-all-controls">
          <strong>Zu viel zugewiesen · {eur(-tba)} fehlen</strong>
          <Button variant="ghost" onClick={unassign}>
            Zurücknehmen
          </Button>
        </div>
      )}
    </section>
  );
  const distributeMenu = (
    <VerteilenMenu
      month={month}
      multi={multi}
      emptyIds={shownRows
        .filter((r) => r.assignedCents === 0 && (r.quickAssign?.ghostCents ?? 0) > 0)
        .map((r) => r.id)}
      selectedIds={selectedIds}
      distributeBlock={distributeBlock}
      dock={phoneRedesign}
      onDistribute={startDistribute}
      onGuided={() => setGuided(true)}
      onFillTargets={() => {
        targetPreviewReturn.current = document.querySelector<HTMLElement>(
          '.plan-menu-verteilen > summary',
        );
        setTargetPreviewError(false);
        setTargetPreview(true);
      }}
      cover={
        urgent.length > 0
          ? {
              count: urgent.length,
              reason: !coverPool.length && tba <= 0 ? 'Kein freies Geld zum Decken' : undefined,
              covering,
              sourceLabel: coverLabel,
              onCover: () => (REDESIGN_ENABLED ? coverPreview.show(source) : void coverMonth()),
            }
          : null
      }
    />
  );
  const topbar = (
    <PlanTopBar
      data={data}
      month={month}
      unfunded={groupStatus(rows).need}
      distributeBlock={distributeBlock}
      onIncome={onIncome}
      onDistribute={startDistribute}
      coverControls={filter === 'overspent' ? null : coverControls}
      monthIncome={monthIncome}
      compactOnRestore={REDESIGN_ENABLED && Boolean(restoredPlan?.compactHead)}
    />
  );
  const toolbar = (
    <div
      className={cx('plan-filterbar', REDESIGN_ENABLED && 'ptoolbar plan-calm-toolbar')}
      aria-label="Kategorien filtern"
    >
      <label className="plan-category-search" htmlFor="plan-category-search">
        <span className="sr-only">Kategorie suchen</span>
        <TextInput
          id="plan-category-search"
          type="search"
          placeholder="Kategorie suchen"
          value={nameQuery}
          disabled={filter === 'uncategorized'}
          aria-describedby={filter === 'uncategorized' ? 'plan-filter-scope' : undefined}
          maxLength={100}
          onChange={(event) => changeFilter(filter, event.target.value)}
        />
      </label>
      {REDESIGN_ENABLED && phone ? null : REDESIGN_ENABLED ? (
        <div
          ref={filterChips}
          className="plan-filter-chips"
          role="group"
          aria-label="Kategoriefilter"
        >
          {(filter === 'attention' || filter === 'uncategorized') && (
            <button type="button" aria-pressed="true" onClick={() => changeFilter('all')}>
              {filter === 'attention' ? 'Braucht Aufmerksamkeit' : 'Ohne Kategorie'}{' '}
              <span>({counts[filter] ?? '…'})</span>
              <span aria-hidden="true"> ×</span>
              <span className="sr-only"> · Filter entfernen</span>
            </button>
          )}
          {(
            [
              ['all', 'Alle', counts.all],
              ['overspent', 'Überzogen', counts.overspent],
              ['underfunded', 'Unterfinanziert', counts.underfunded],
              ['overfunded', 'Überfinanziert', counts.overfunded],
              ['available', 'Verfügbar', counts.available],
            ] as const
          ).map(([value, label, count]) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              className={cx(value === 'overspent' && count > 0 && 'has-overspending')}
              onClick={() => changeFilter(value)}
            >
              {label} <span>({count})</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="seg plan-filter-segments" role="group" aria-label="Kategoriefilter">
          {(
            [
              ['all', 'Alle', counts.all],
              ['underfunded', 'Unterfinanziert', counts.underfunded],
              ['overspent', 'Überzogen', counts.overspent],
              ['available', 'Verfügbar', counts.available],
              ['uncategorized', 'Ohne Kategorie', counts.uncategorized],
            ] as const
          ).map(([value, label, count]) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              className={cx(value === 'overspent' && (count ?? 0) > 0 && 'has-overspending')}
              onClick={() => changeFilter(value)}
            >
              {label} ({count ?? '…'})
            </button>
          ))}
        </div>
      )}
      {REDESIGN_ENABLED && !phone && (
        <>
          <div className="month-reference-count">
            <span>Monate</span>
            <div className="seg" role="group" aria-label="Sichtbare Monate">
              {([1, 2, 3] as const).map((count) => (
                <button
                  key={count}
                  type="button"
                  aria-pressed={span === count}
                  onClick={() => setMonthSpan(count)}
                >
                  {count}
                </button>
              ))}
            </div>
          </div>
          <div className="plan-history" role="group" aria-label="Änderungen">
            {(
              [
                ['Rückgängig', Undo2],
                ['Wiederholen', Redo2],
              ] as const
            ).map(([label, Icon]) => (
              <Button
                key={label}
                variant="ghost"
                aria-label={label}
                title={label}
                disabled={history?.label !== label}
                onClick={() => history?.run()}
              >
                <Icon size={20} strokeWidth={1.5} aria-hidden="true" />
              </Button>
            ))}
          </div>
          {distributeMenu}
        </>
      )}

      <OptionenMenu
        hiddenControl={
          REDESIGN_ENABLED
            ? { shown: showHidden, toggle: () => setShowHidden((value) => !value) }
            : undefined
        }
        chipText={phoneRedesign ? 'Ansicht' : undefined}
        chipDetail={phoneRedesign && filter !== 'all' ? FILTER_LABEL[filter] : undefined}
        filters={
          REDESIGN_ENABLED ? (
            <div role="group" aria-label="Weitere Filter" className="plan-menu-group">
              {(phone
                ? ([
                    ['all', 'Alle', counts.all],
                    ['overspent', 'Überzogen', counts.overspent],
                    ['underfunded', 'Unterfinanziert', counts.underfunded],
                    ['overfunded', 'Überfinanziert', counts.overfunded],
                    ['available', 'Verfügbar', counts.available],
                    ['attention', 'Braucht Aufmerksamkeit', counts.attention],
                    ['uncategorized', 'Ohne Kategorie', counts.uncategorized],
                  ] as const)
                : ([
                    ['attention', 'Braucht Aufmerksamkeit', counts.attention],
                    ['uncategorized', 'Ohne Kategorie', counts.uncategorized],
                  ] as const)
              ).map(([value, label, count]) => (
                <button
                  key={value}
                  type="button"
                  className="plan-menu-item"
                  aria-pressed={filter === value}
                  onClick={() => changeFilter(value)}
                >
                  {label} ({count ?? '?'})
                </button>
              ))}
              {phone &&
                (
                  [
                    ['Rückgängig', Undo2],
                    ['Wiederholen', Redo2],
                  ] as const
                ).map(([label, Icon]) => (
                  <button
                    key={label}
                    type="button"
                    className="plan-menu-item"
                    aria-disabled={history?.label !== label || undefined}
                    onClick={() => history?.label === label && history.run()}
                  >
                    <Icon size={16} strokeWidth={1.75} aria-hidden="true" /> {label}
                  </button>
                ))}
              <button
                type="button"
                className="plan-menu-item"
                onClick={() => setCategoryForm({ mode: 'group' })}
              >
                + Kategoriegruppe
              </button>
            </div>
          ) : undefined
        }
        readUtilities={
          REDESIGN_ENABLED ? (
            <PlanReadUtilities
              summary={s}
              month={month}
              unfunded={groupStatus(rows).need}
              onUnderfunded={() => {
                clearSelection();
                focusIncomeInspector();
              }}
            />
          ) : undefined
        }
        month={month}
        view={shownView}
        multi={multi}
        phone={phone}
        selectionMode={phoneSelection}
        onSelectionMode={() => (phoneSelection ? clearSelection(true) : startPhoneSelection())}
        collapsed={collapsed.size > 0}
        onView={(next) => {
          if (legacyTriage) changeFilter('all');
          setView(next);
        }}
        onToggleAll={() => setCollapsed(collapsed.size ? new Set() : new Set(collapsibleKeys))}
      />
    </div>
  );
  // A figure restored from the last session (dataUpdatedAt 0) is read again first: the flow
  // reconciles unfinished writes against the read model once, when it opens.
  if (guided && fromLastSession) return <LoadingNote what="Monatswerte" />;
  if (guided)
    return (
      <DistributeFlow
        month={month}
        data={data}
        monthIncome={monthIncome}
        assign={computedAssign}
        onIncome={onIncome}
        onClose={() => setGuided(false)}
      />
    );
  return (
    <div
      onClickCapture={(event) => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
          return;
        const anchor = event.target instanceof Element ? event.target.closest('a') : null;
        if (!anchor) return;
        const target = new URL(anchor.href);
        if (
          target.origin !== window.location.origin ||
          !target.pathname.startsWith('/plan/monat/envelope/')
        )
          return;
        window.history.replaceState(
          {
            ...window.history.state,
            planActivityReturn: {
              month,
              view,
              selectedIds: [...selected],
              collapsedKeys: [...collapsed],
              inspector: open,
              phoneSelection,
              ...(REDESIGN_ENABLED && {
                compactHead:
                  event.currentTarget
                    .querySelector('.plan-topbar-v2')
                    ?.classList.contains('is-compact') ?? false,
              }),
            },
          },
          '',
        );
      }}
      className={cx(
        'plan-grid',
        REDESIGN_ENABLED && `plan-density-${density}`,
        multi && 'is-wide',
        phone && phoneSelection && 'has-phone-selection',
      )}
      style={
        phone && phoneSelection
          ? ({
              '--plan-selection-clearance': `${selectionHeight}px`,
              '--plan-selection-topbar-height': `${selectionTopbarHeight}px`,
            } as CSSProperties)
          : undefined
      }
    >
      {REDESIGN_ENABLED && topbar}
      {REDESIGN_ENABLED && toolbar}
      <div className="plan-main">
        {previewChanged && (
          <p role="alert">
            Der Plan hat sich geändert. Vorschau aktualisiert. Bitte prüfen und erneut bestätigen.
          </p>
        )}
        {!REDESIGN_ENABLED && topbar}
        <section className="ptable-wrap card" aria-labelledby="table-title">
          <h2 className="sr-only" id="table-title">
            Kategorien im Monat
          </h2>
          {!REDESIGN_ENABLED && toolbar}
          {filter === 'overspent' && (
            <div className="plan-filter-cover">{coverControls || <p>Nichts ist überzogen.</p>}</div>
          )}
          {REDESIGN_ENABLED && phone && filter !== 'overspent' && counts.overspent > 0 && (
            <button
              type="button"
              className="plan-overspent-jump"
              onClick={() => changeFilter('overspent')}
            >
              <span>
                {counts.overspent} {counts.overspent === 1 ? 'Kategorie' : 'Kategorien'} überzogen
              </span>
              <span aria-hidden="true">Anzeigen →</span>
            </button>
          )}
          {REDESIGN_ENABLED && (
            <p className="sr-only" role="status" aria-live="polite">
              {groupOrder.announcement}
            </p>
          )}
          <p className="sr-only" role="status">
            {filter === 'uncategorized'
              ? uncategorized.isError
                ? 'Buchungen ohne Kategorie konnten nicht aktuell geladen werden.'
                : uncategorized.isPending || uncategorizedLoading
                  ? 'Buchungen ohne Kategorie werden geladen.'
                  : `${uncategorizedPages.reduce((sum, page) => sum + page.items.length, 0)} von ${counts.uncategorized ?? '…'} Buchungen ohne Kategorie geladen.`
              : `${matchingIds.size} passende ${matchingIds.size === 1 ? 'Kategorie' : 'Kategorien'}.`}
          </p>
          {(multi || filter === 'uncategorized') && (
            <p id="plan-filter-scope" className="plan-filter-scope">
              {filter === 'uncategorized'
                ? `Buchungen ohne Kategorie im ${monthLabel(month)}. Die Kategoriesuche gilt für die anderen Filter.`
                : `Jede Kategorie zählt einmal, wenn sie in einem sichtbaren Monat zutrifft. Decken bezieht sich auf ${monthLabel(month)}.`}
            </p>
          )}
          {narrowed && filter !== 'uncategorized' && matchingIds.size === 0 && (
            <p className="plan-filter-empty">Keine passende Kategorie.</p>
          )}
          {(!REDESIGN_ENABLED || distribute) && (
            <div className={REDESIGN_ENABLED ? 'plan-distribution-actions' : 'ptoolbar'}>
              {!REDESIGN_ENABLED && distributeMenu}
              <span className="spacer" />
              <div className="dist-actions">
                {distribute && (
                  <>
                    <span className="dist-left">noch {eur(tba)}</span>
                    {Object.keys(sug).length > 0 && (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={(event) => {
                          targetPreviewReturn.current = event.currentTarget;
                          setTargetPreviewError(false);
                          setTargetPreview(true);
                        }}
                      >
                        Alle Ziele füllen
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => setDistribute(false)}>
                      Fertig
                    </Button>
                  </>
                )}
              </div>
              {!REDESIGN_ENABLED && (
                <AppLink
                  className="btn btn-ghost btn-sm plan-close"
                  to={`/monatsabschluss/${month}`}
                  search={{}}
                >
                  Monat abschließen
                </AppLink>
              )}
            </div>
          )}
          {multi && filter !== 'uncategorized' && (
            <div className="plan-grid-head">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setCollapsed(collapsed.size ? new Set() : new Set(collapsibleKeys))}
              >
                {collapsed.size ? 'Alle ausklappen' : 'Alle einklappen'}
              </Button>
              <Button
                variant="ghost"
                className="plan-add"
                onClick={() => setCategoryForm({ mode: 'group' })}
              >
                + Gruppe
              </Button>
            </div>
          )}
          {filter === 'uncategorized' ? (
            <PlanUncategorizedRows
              month={month}
              pages={uncategorizedPages}
              pending={uncategorized.isPending || uncategorizedLoading}
              error={uncategorized.error}
              hasMore={uncategorized.hasNextPage}
              loadingMore={uncategorized.isFetchingNextPage}
              onMore={() => void uncategorized.fetchNextPage()}
              onReload={() => void uncategorized.refetch()}
            />
          ) : multi ? (
            views ? (
              <MultiTable
                months={months}
                views={views}
                groups={visibleMultiGroups}
                collapsed={collapsed}
                onToggle={toggleGroup}
                groupSort={REDESIGN_ENABLED ? groupSort : undefined}
                onAdd={(groupId) => setCategoryForm({ mode: 'edit', groupId })}
                onOpen={inspect}
              />
            ) : (
              <LoadingNote what="Folgemonate" />
            )
          ) : (
            <div className="pmulti-scroll">
              <table className={cx('ptable ptable-zero', distribute && 'is-distributing')}>
                <caption className="sr-only">
                  Kategorien mit Zugewiesen, Aktivität und Verfügbar
                </caption>
                <thead
                  className={cx(phoneRedesign && !phoneSelection && 'sr-only')}
                  inert={phoneRedesign && !phoneSelection ? true : undefined}
                >
                  <tr>
                    <th className="tech col-name" scope="col">
                      <div className="group-heading">
                        <PlanSelection
                          phone={phone}
                          mode={phoneSelection}
                          label="Alle Kategorien auswählen"
                          rows={shownRows}
                          selected={selected}
                          onChange={() => selectRows(shownRows)}
                        />
                        <button
                          type="button"
                          className="grp-toggle"
                          aria-label={collapsed.size ? 'Alle ausklappen' : 'Alle einklappen'}
                          onClick={() =>
                            setCollapsed(collapsed.size ? new Set() : new Set(collapsibleKeys))
                          }
                        >
                          <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                        {!phoneRedesign && (
                          <>
                            <span>Kategoriegruppe</span>
                            <Button
                              variant="ghost"
                              className="plan-add"
                              aria-label="Gruppe anlegen"
                              onClick={() => setCategoryForm({ mode: 'group' })}
                            >
                              +
                            </Button>
                          </>
                        )}
                      </div>
                    </th>
                    <th className="tech col-num" scope="col">
                      Zugewiesen
                    </th>
                    <th className="tech col-num" scope="col">
                      Aktivität
                    </th>
                    <th className="tech col-num" scope="col">
                      Verfügbar
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g, index) => {
                    const st = groupStatus(g.rows);
                    const singleBand =
                      shownView === 'group' && g.rows.length === 1 && !(REDESIGN_ENABLED && phone);
                    const isCollapsed = !singleBand && collapsed.has(g.key);
                    const band = singleBand;
                    const sugSum = g.rows.reduce((a, r) => a + (sug[r.id] ?? 0), 0);
                    const toggle = (event: ReactMouseEvent<HTMLButtonElement>) => {
                      // The shared category row and collapsed parent have different React keys.
                      // Keep keyboard focus on the equivalent native control after that remount.
                      if (event.currentTarget === document.activeElement)
                        groupFocusAfterToggle.current = g.key;
                      toggleGroup(g.key);
                    };
                    const groupHeading = (
                      <div className="group-heading">
                        {REDESIGN_ENABLED &&
                          shownView === 'group' &&
                          groupSort.handle(g.key, g.title)}
                        <PlanSelection
                          phone={phone}
                          mode={phoneSelection}
                          label={`${shownView === 'group' && g.rows.length > 1 ? 'Gruppe ' : ''}${g.title} auswählen`}
                          rows={g.rows}
                          selected={selected}
                          onChange={() => selectRows(g.rows)}
                        />
                        <button
                          type="button"
                          className="grp-toggle"
                          aria-label={
                            shownView === 'group' && g.rows.length > 1
                              ? `Gruppe ${g.title}`
                              : undefined
                          }
                          aria-expanded={!isCollapsed}
                          title={`${g.sub ?? g.title} · ${statusText(g, st)}`}
                          onClick={toggle}
                        >
                          <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
                          <span className="grp-text">
                            <span className="grp-title">{g.title}</span>
                          </span>
                        </button>
                        {shownView === 'group' && (
                          <Button
                            variant="ghost"
                            className="plan-add"
                            aria-label={`Kategorie in ${g.title} anlegen`}
                            onClick={() => setCategoryForm({ mode: 'edit', groupId: g.key })}
                          >
                            +
                          </Button>
                        )}
                        {distribute && sugSum > 0 && (
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => take(g.rows.map((r) => r.id))}
                          >
                            {g.stage ? 'Stufe füllen' : 'Übernehmen'} · {eur(sugSum)}
                          </Button>
                        )}
                      </div>
                    );
                    return [
                      ...(index
                        ? [
                            <tr key={`${g.key}-gap`} className="pgroup-gap" aria-hidden="true">
                              <td colSpan={4} />
                            </tr>,
                          ]
                        : []),
                      !band && (
                        <tr
                          key={g.key}
                          {...(REDESIGN_ENABLED && shownView === 'group'
                            ? groupOrder.dropTarget(g.key)
                            : {})}
                          className={cx('pgroup', isCollapsed && 'is-collapsed')}
                          data-plan-class={
                            REDESIGN_ENABLED ? (g.rows[0]?.cls ?? undefined) : undefined
                          }
                          id={`grp-${g.key}`}
                        >
                          <td className="col-name">{groupHeading}</td>
                          <td className="col-num col-assign" data-label="Zugewiesen">
                            {eur(st.assigned)}
                          </td>
                          <td className="col-num col-act" data-label="Aktivität">
                            {eur(st.activity)}
                          </td>
                          <td className="col-num col-avail" data-label="Verfügbar">
                            {REDESIGN_ENABLED && phone ? (
                              <span
                                className={cx(
                                  'pill plan-group-available',
                                  st.available < 0 && 'is-bad',
                                )}
                              >
                                <span className="sr-only">Verfügbar </span>
                                <span className="plan-group-available-amount">
                                  {eur(st.available)}
                                </span>
                              </span>
                            ) : (
                              eur(st.available)
                            )}
                          </td>
                        </tr>
                      ),
                      ...(g.rows.length === 0 && !isCollapsed && (g.emptyNote ?? g.emptyText)
                        ? [
                            <tr key={`${g.key}-empty`} className="prow is-empty">
                              <td className="col-name" colSpan={4}>
                                <span className="pempty">
                                  <CircleCheck size={16} strokeWidth={1.75} aria-hidden="true" />
                                  {g.emptyNote ?? g.emptyText}
                                </span>
                              </td>
                            </tr>,
                          ]
                        : []),
                      ...(isCollapsed
                        ? []
                        : g.rows.map((r, rowIndex) => (
                            <EnvelopeRow
                              key={r.id}
                              row={r}
                              groupSort={REDESIGN_ENABLED && band ? groupSort : undefined}
                              band={band && rowIndex === 0 ? g : undefined}
                              bandHeading={
                                band && rowIndex === 0 && !singleBand ? groupHeading : undefined
                              }
                              bandSummary={band && rowIndex === 0 && !singleBand ? st : undefined}
                              onAdd={() => setCategoryForm({ mode: 'edit', groupId: g.key })}
                              ctx={ctx}
                              suggestion={distribute ? sug[r.id] : undefined}
                              tba={tba}
                              editing={editing === r.id}
                              onEdit={(on) => setEditing(on ? r.id : null)}
                              onCommit={(v) => {
                                setEditing(null);
                                setAssigned(r, v);
                              }}
                              onTake={() => take([r.id])}
                              selected={selected.has(r.id)}
                              phoneSelection={phoneSelection}
                              onHold={() => startPhoneSelection(r.id)}
                              onSelect={() => toggleSelected(r.id)}
                              onCover={() => inspect(r.id)}
                              onInspect={() => inspect(r.id)}
                              onAssign={phoneRedesign ? () => setAssignId(r.id) : undefined}
                            />
                          ))),
                    ];
                  })}
                </tbody>
              </table>
            </div>
          )}
          {REDESIGN_ENABLED && <PlanContactAdvances />}
        </section>
      </div>
      {phoneRedesign && <div className="plan-distribute-dock">{distributeMenu}</div>}
      {phoneRedesign && assignId && byId.get(assignId) && (
        <PlanAssignSheet
          key={assignId}
          row={byId.get(assignId)!}
          tba={tba}
          onCommit={(value) => setAssigned(byId.get(assignId)!, value)}
          onDetails={() => {
            setAssignId(null);
            inspect(assignId);
          }}
          onClose={() => setAssignId(null)}
        />
      )}
      {phone && phoneSelection && (
        <section ref={selectionBar} className="plan-selection-bar" aria-label="Kategorienauswahl">
          <div className="plan-selection-head">
            <p aria-live="polite">
              {selected.size} {selected.size === 1 ? 'Kategorie' : 'Kategorien'} ausgewählt
            </p>
            <Button variant="ghost" onClick={() => clearSelection(true)}>
              Auswahl beenden
            </Button>
          </div>
          <QuickAssignActions month={month} emptyIds={[]} selectedIds={selectedIds} inline />
        </section>
      )}
      <PlanInspector
        month={open?.month ?? month}
        rows={panelRows}
        visibleRows={shownRows}
        multi={multi && !open}
        focusSelection={!phoneSelection}
        restoredSelection={REDESIGN_ENABLED && Boolean(restoredPlan || restored)}
        selected={(open
          ? panelRows.filter((r) => r.id === open.id)
          : orderedRows.filter((r) => selected.has(r.id))
        ).map((r) => planGroups('time', [r], panelView, ctx).flatMap((g) => g.rows)[0] ?? r)}
        tba={panelView.summary.toBeAssignedCents}
        category={categoryTree.data?.categories.find(
          (c) => c.id === (open?.id ?? [...selected][0]),
        )}
        onClear={() => clearSelection(true)}
        onCategory={setCategoryForm}
        onHide={(category) =>
          void write(
            () => patchCategory(category.id, { hidden: !category.hiddenAt }),
            () => `„${category.name}“ ${category.hiddenAt ? 'eingeblendet' : 'ausgeblendet'}.`,
          )
        }
        overview={
          <>
            <ul className="insp-status" aria-label="Zustand des Monats">
              {monthStatus(data.summary, rows).map((l) => (
                <li key={l.text} className={`is-${l.tone}`}>
                  {l.tone === 'good' ? (
                    <CircleCheck size={16} strokeWidth={1.75} aria-hidden="true" />
                  ) : (
                    <TriangleAlert size={16} strokeWidth={1.75} aria-hidden="true" />
                  )}
                  {l.text}
                </li>
              ))}
            </ul>
            <MonthStatement data={data} />
          </>
        }
        next={
          <NextMonthCoverage
            month={shiftMonth(month, 1)}
            view={views?.find((view) => view.summary.month === shiftMonth(month, 1))}
          />
        }
        split={<SplitBand data={data} rows={rows} />}
        income={
          data.incomeTargets ? (
            <IncomeTargetsCard data={data.incomeTargets} rows={allRows} onOpen={inspect} />
          ) : (
            <p>Keine Planungswerte verfügbar.</p>
          )
        }
        money={
          data.budgetMoney && (
            <details className="plan-budget-money inspector-section">
              <summary
                title={data.budgetMoney.accounts
                  .map(
                    (a) =>
                      `${a.name}: ${eur(a.balanceCents)}${a.usedCreditCents > 0 ? ` · Kredit genutzt ${eur(-a.usedCreditCents)}${a.creditLineCents !== null ? ` · Rahmen ${eur(a.creditLineCents)}` : ' · Rahmen nicht hinterlegt'}` : ''}`,
                  )
                  .join(' · ')}
              >
                <ChevronDown
                  className="insp-chev"
                  size={16}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                Geld auf Budget-Konten · {eur(data.budgetMoney.totalCents)}
                {data.budgetMoney.usedCreditCents > 0 && (
                  <> · davon Dispo/Kreditrahmen genutzt {eur(-data.budgetMoney.usedCreditCents)}</>
                )}
              </summary>
              <ul>
                {data.budgetMoney.accounts.map((a) => (
                  <li key={a.id}>
                    {a.name} · {eur(a.balanceCents)}
                    {a.usedCreditCents > 0 && (
                      <>
                        {' '}
                        · Kredit genutzt {eur(-a.usedCreditCents)} ·{' '}
                        {a.creditLineCents !== null
                          ? `Rahmen ${eur(a.creditLineCents)}`
                          : 'Rahmen nicht hinterlegt'}
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )
        }
        rail={
          <Rail
            view="stage"
            groups={planGroups('stage', rows, data, ctx)}
            data={data}
            onJump={(key) => {
              if (multi) setMonthSpan(1);
              setView('stage');
              setCollapsed((c) => new Set([...c].filter((k) => k !== key)));
              window.requestAnimationFrame(() => jump(key));
            }}
          />
        }
      />
      {REDESIGN_ENABLED && coverPreview.dialog}
      <SettingsFormDialog
        open={targetPreview}
        onClose={closeTargetPreview}
        beforeClose={() => !targetPreviewBusy.current}
        title="Alle Ziele füllen"
      >
        {targetPreview && (
          <div className="kform">
            <p>
              {monthLabel(month)} · Vorschau für alle offenen Ziele, unabhängig von Auswahl und
              Filter. Die aktuelle Ansicht bleibt erhalten.
            </p>
            <dl className="kv-list">
              {rows
                .filter((row) => (sug[row.id] ?? 0) > 0)
                .map((row) => (
                  <div key={row.id}>
                    <dt>{row.name}</dt>
                    <dd>{eur(sug[row.id]!)}</dd>
                  </div>
                ))}
            </dl>
            {targetPreviewTotal === 0 && <p>Keine offenen Ziele.</p>}
            {targetPreviewTotal > 0 && moveGuard(targetPreviewTotal, tba).message && (
              <p className="panel-sub" role="status">
                {moveGuard(targetPreviewTotal, tba).message}
              </p>
            )}
            {targetPreviewError && (
              <p role="alert">
                {previewChanged
                  ? 'Der Plan hat sich geändert. Die aktualisierte Vorschau bitte prüfen und erneut bestätigen.'
                  : 'Verteilung nicht übernommen. Bitte den aktuellen Stand prüfen und erneut versuchen.'}
              </p>
            )}
            <div className="panel-actions">
              <Button
                variant="primary"
                disabled={applyingTargets || targetPreviewTotal <= 0}
                onClick={applyTargetPreview}
              >
                {eur(targetPreviewTotal)} zuweisen
              </Button>
              <Button variant="ghost" disabled={applyingTargets} onClick={closeTargetPreview}>
                Abbrechen
              </Button>
            </div>
          </div>
        )}
      </SettingsFormDialog>
      {categoryForm && categoryTree.isPending && <LoadingNote what="Kategorien" />}
      {categoryForm && categoryTree.isError && (
        <ErrorNote
          what="Kategorien"
          error={categoryTree.error}
          onRetry={() => void categoryTree.refetch()}
        />
      )}
      {categoryTree.data && (
        <CategoryPanel
          state={categoryForm}
          tree={categoryTree.data}
          onClose={() => setCategoryForm(null)}
          onSwitch={setCategoryForm}
        />
      )}
    </div>
  );
}

/** Sticky month controls; native disclosures keep the derivation and cover actions nearby. */
function focusIncomeInspector() {
  window.requestAnimationFrame(() => {
    document.querySelector<HTMLDetailsElement>('.inspector-fold')?.setAttribute('open', '');
    const section = document.querySelector<HTMLDetailsElement>('#inspector-income');
    document
      .querySelector<HTMLButtonElement>('.month-overview-head [aria-expanded="false"]')
      ?.click();
    section?.setAttribute('open', '');
    window.requestAnimationFrame(() => section?.querySelector('summary')?.focus());
  });
}

const FILTER_LABEL: Partial<Record<PlanFilter, string>> = {
  overspent: 'Überzogen',
  underfunded: 'Unterfinanziert',
  overfunded: 'Überfinanziert',
  available: 'Verfügbar',
  attention: 'Aufmerksamkeit',
  uncategorized: 'Ohne Kategorie',
};

function PlanTopBar({
  data,
  month,
  unfunded,
  distributeBlock,
  onIncome,
  onDistribute,
  coverControls,
  monthIncome,
  compactOnRestore = false,
}: {
  data: BudgetMonthView;
  month: string;
  unfunded: number;
  distributeBlock: string | null;
  onIncome: () => void;
  onDistribute: () => void;
  coverControls: React.ReactNode;
  monthIncome?: MonthIncome | undefined;
  compactOnRestore?: boolean;
}) {
  const [active, setActive] = useState<string | null>(null);
  const head = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(compactOnRestore);
  const restoringCompact = useRef(compactOnRestore);
  const stickyStart = useRef(0);
  const scrollCompact = useRef(compactOnRestore);
  useLayoutEffect(() => {
    const element = head.current;
    const grid = element?.closest<HTMLElement>('.plan-grid');
    if (!REDESIGN_ENABLED || !element || !grid) return;
    // Reserve the expanded lead's row so collapsing cannot clamp scrollY at the
    // document end, reverse the detected direction and repeatedly reopen it.
    const measure = () => {
      // Measure before paint even when Back restores the compact presentation.
      element.classList.remove('is-compact');
      const height = element.getBoundingClientRect().height;
      element.classList.toggle('is-compact', compact);
      grid.style.setProperty('--plan-head-height', `${height}px`);
      document.documentElement.style.setProperty('--plan-scroll-head-height', `${height}px`);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      document.documentElement.style.removeProperty('--plan-scroll-head-height');
    };
  }, [compact]);
  const setCompactMode = useCallback((next: boolean) => setCompact(next), []);
  const naturalTop = useCallback(() => {
    const element = head.current;
    const grid = element?.closest<HTMLElement>('.plan-grid');
    return grid
      ? grid.getBoundingClientRect().top + window.scrollY
      : (element?.getBoundingClientRect().top ?? 0) + window.scrollY;
  }, []);
  const shouldCompact = useCallback(
    () => scrollCompact.current || Boolean(head.current?.querySelector('details[open]')),
    [],
  );
  const updatePopoverPosition = useCallback(() => {
    const element = head.current;
    if (!element?.querySelector('details[open]')) {
      element?.style.removeProperty('--plan-popover-top');
      return;
    }
    requestAnimationFrame(() => {
      const current = head.current;
      if (current?.querySelector('details[open]'))
        current.style.setProperty(
          '--plan-popover-top',
          `${current.getBoundingClientRect().bottom}px`,
        );
    });
  }, []);
  const pinOpenHead = useCallback(() => {
    const current = head.current;
    if (current)
      current.style.setProperty(
        '--plan-popover-top',
        `${current.getBoundingClientRect().bottom}px`,
      );
    setCompactMode(true);
    requestAnimationFrame(() => {
      const element = head.current;
      if (!element) return;
      const stickyTop = Number.parseFloat(getComputedStyle(element).top) || 0;
      const offset = element.getBoundingClientRect().top - stickyTop;
      if (offset > 1) window.scrollBy({ top: offset, behavior: 'instant' });
      updatePopoverPosition();
    });
  }, [setCompactMode, updatePopoverPosition]);
  useEffect(() => {
    const element = head.current;
    if (!REDESIGN_ENABLED || !element) return;
    const stickyTop = Number.parseFloat(getComputedStyle(element).top) || 0;
    let start = naturalTop() - stickyTop;
    stickyStart.current = start;
    let previousY = Math.max(0, window.scrollY);
    let direction = 0;
    let travel = 0;
    const sync = () => {
      const y = Math.max(0, window.scrollY);
      const delta = y - previousY;
      previousY = y;
      if (delta !== 0) {
        const nextDirection = Math.sign(delta);
        travel = nextDirection === direction ? travel + Math.abs(delta) : Math.abs(delta);
        direction = nextDirection;
        // Ignore tiny trackpad/bounce movements; expand even when still deep in the list.
        if (travel >= 12) scrollCompact.current = direction > 0 && y > stickyStart.current + 1;
      }
      if (y <= stickyStart.current + 1) scrollCompact.current = false;
      setCompactMode(shouldCompact());
      updatePopoverPosition();
    };
    const resize = () => {
      start = naturalTop() - stickyTop;
      stickyStart.current = start;
      sync();
    };
    // Keep the saved header height while the router restores scroll; collapsing afterward moves its anchor.
    if (!restoringCompact.current) sync();
    restoringCompact.current = false;
    window.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', resize, { passive: true });
    return () => {
      window.removeEventListener('scroll', sync);
      window.removeEventListener('resize', resize);
    };
  }, [naturalTop, setCompactMode, shouldCompact, updatePopoverPosition]);
  const disclosureToggle = (element: HTMLDetailsElement, key: string) => {
    if (element.open) {
      if (REDESIGN_ENABLED) pinOpenHead();
      document
        .querySelectorAll<HTMLDetailsElement>('.plan-topbar details[open]')
        .forEach((other) => {
          if (other !== element) other.open = false;
        });
      setActive(key);
    } else {
      if (REDESIGN_ENABLED) setCompactMode(shouldCompact());
      updatePopoverPosition();
      setActive((current) => (current === key ? null : current));
    }
  };
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !(event.target instanceof Element)) return;
      const panel = event.target.closest('.plan-topbar .plan-popover-content');
      const disclosure =
        event.target.closest<HTMLDetailsElement>('.plan-popover[open]') ??
        (panel
          ? document.querySelector<HTMLDetailsElement>(
              `.plan-topbar details[open]:has(summary[aria-controls="${panel.id}"])`,
            )
          : null);
      if (disclosure) {
        disclosure.open = false;
        disclosure.querySelector('summary')?.focus();
      }
    };
    const outside = (event: MouseEvent) => {
      if (!(event.target instanceof Node)) return;
      if (event.target instanceof Element && event.target.closest('.plan-popover-content')) return;
      document.querySelectorAll<HTMLDetailsElement>('.plan-popover[open]').forEach((disclosure) => {
        if (!disclosure.contains(event.target as Node)) disclosure.open = false;
      });
    };
    window.addEventListener('keydown', escape);
    window.addEventListener('click', outside);
    return () => {
      window.removeEventListener('keydown', escape);
      window.removeEventListener('click', outside);
    };
  }, []);
  useAmountPrivacy();
  const s = data.summary;
  const tba = s.toBeAssignedCents;
  const terms = planMonthTerms(s, onIncome);
  const tbaControl = (
    <details
      className="plan-popover"
      onToggle={(event) => disclosureToggle(event.currentTarget, 'plan-chip-panel-0')}
    >
      <summary
        aria-controls="plan-chip-panel-0"
        className={cx('plan-tba', tba > 0 && 'is-positive', tba < 0 && 'is-negative')}
      >
        <span className="plan-tba-label">Zu verteilen</span>
        <strong data-testid="to-be-assigned" aria-live="polite">
          {eur(tba)}
        </strong>
      </summary>
    </details>
  );
  const underfundedControl = (
    <button
      type="button"
      className="plan-chip"
      title="Summe der fehlenden Zielbeträge"
      onClick={focusIncomeInspector}
    >
      Unterfinanziert {eur(unfunded)}
    </button>
  );
  const pendingControl = (
    <details
      className="plan-popover"
      onToggle={(event) => disclosureToggle(event.currentTarget, 'plan-chip-panel-2')}
    >
      <summary
        aria-controls="plan-chip-panel-2"
        className="plan-chip"
        title="Buchungen mit vorgemerktem Status oder mindestens einem Anteil ohne Kategorie. Jede Buchung wird einmal gezählt."
      >
        {s.unclassified?.count ?? 0} vorgemerkt / ohne Kategorie
      </summary>
    </details>
  );
  const distributeControl = (
    <Button
      variant="primary"
      size="sm"
      disabled={Boolean(distributeBlock)}
      aria-label="Geld verteilen"
      aria-describedby={distributeBlock ? 'plan-distribute-hint' : undefined}
      onClick={onDistribute}
    >
      <span className="plan-distribute-full-label">Geld verteilen</span>
      <span className="plan-distribute-compact-label" aria-hidden="true">
        Verteilen
      </span>
    </Button>
  );
  const hint = distributeBlock && (
    <span
      id="plan-distribute-hint"
      className={cx('plan-hint', tba < 0 && 'is-negative')}
      data-testid="distribute-hint"
    >
      {distributeBlock}
    </span>
  );
  return (
    <section
      ref={head}
      className={cx(
        'plan-topbar',
        REDESIGN_ENABLED && 'plan-topbar-v2',
        REDESIGN_ENABLED && compact && 'is-compact',
      )}
      aria-label={REDESIGN_ENABLED ? 'Monatsbudget' : 'Monat planen'}
      data-testid="plan-topbar"
    >
      {REDESIGN_ENABLED ? (
        <>
          <div className="plan-reference-lead-layout">
            <PlanMonthLead
              summary={s}
              data={data}
              controls={
                <>
                  {tbaControl}
                  {hint}
                  <UncategorizedHint month={month} />
                </>
              }
            />
            {monthIncome && (
              <aside className="plan-reference-income" aria-label="Geplante Einnahmen im Planmonat">
                <div>
                  <strong>Geplante Einnahmen · {monthLabel(month)}</strong>
                  <button type="button" onClick={onIncome}>
                    Details →
                  </button>
                </div>
                <p>
                  erhalten <strong>{eur(monthIncome.receivedCents)}</strong> von erwartet{' '}
                  {eur(monthIncome.expectedCents)}
                  <span className="sr-only">
                    {' '}
                    Nur erwartete Zahlungen, ohne Kapitalerträge und Erstattungen.
                  </span>
                </p>
                <progress
                  aria-label="Erhaltene Einnahmen"
                  max={Math.max(1, monthIncome.expectedCents)}
                  value={Math.max(0, monthIncome.receivedCents)}
                />
                <AppLink to="/plan/erwartet" search={{ monat: month }}>
                  Zahlungen →
                </AppLink>
              </aside>
            )}
          </div>
        </>
      ) : (
        <div className="plan-chip-scroll">
          {tbaControl}
          {underfundedControl}
          {pendingControl}
          {distributeControl}
          {hint}
          <UncategorizedHint month={month} />
        </div>
      )}
      <div
        className="plan-popover-content"
        id="plan-chip-panel-0"
        hidden={active !== 'plan-chip-panel-0'}
        aria-label="Herleitung Zu verteilen"
      >
        <DimensionChain terms={terms} precision="cent" label="Maßkette Zu verteilen" />
        {/* Owner decision 18.10.2026: no overspending chip in the head; the cover actions live
            here and in "Verteilen ▾" ("Überzogene decken"), the overspent rows stay marked in the list. */}
        {coverControls}
      </div>
      <div
        className="plan-popover-content"
        id="plan-chip-panel-2"
        hidden={active !== 'plan-chip-panel-2'}
      >
        <PlanUnclassifiedReadout summary={s} month={month} />
      </div>
    </section>
  );
}

/** Inspector: the 50/30/20 band of what was assigned, against the month's income. */
/** Quiet line under "Zu verteilen": open uncategorised bookings distort it until they are processed. */
function UncategorizedHint({ month }: { month: string }) {
  useAmountPrivacy();
  const { openUncategorizedCents } = useInboxCount();
  if (month !== currentMonth() || openUncategorizedCents === 0) return null;
  return (
    <p className="plan-uncategorized-hint" data-testid="plan-uncategorized-hint">
      Enthält {eur(openUncategorizedCents, { sign: true })} ohne Kategorie ·{' '}
      <AppLink to="/konten/pruefen">Prüfen</AppLink>
    </p>
  );
}

export function SplitBand({ data, rows }: { data: BudgetMonthView; rows: PlanRow[] }) {
  useAmountPrivacy();
  const state = splitState(data.summary, rows);
  const current = todayInVienna().slice(0, 7);
  const provisional = data.summary.month >= current;
  const shares = state.kind === 'shares' ? state : null;
  const inSoll = shares !== null && shares.need <= 50 && shares.want <= 30 && shares.future >= 20;
  const reason =
    state.kind === 'no-income'
      ? 'Ohne Einnahmen im Monat gibt es keine Anteile.'
      : state.kind === 'empty'
        ? 'Noch nichts zugewiesen.'
        : '';
  return (
    <section className="insp-card card split-band" aria-labelledby="split-title">
      <div className="insp-head">
        <h2 className="insp-title" id="split-title">
          50/30/20
        </h2>
        <span className="tbd-state">
          {provisional ? (
            <span className="muted">Eingeschränkte Vergleichsbasis</span>
          ) : shares === null ? (
            <span className="muted">–</span>
          ) : inSoll ? (
            <span className="ok">
              <CircleCheck size={16} strokeWidth={1.75} aria-hidden="true" />
              im Soll
            </span>
          ) : (
            <span className="ink">
              <TriangleAlert size={16} strokeWidth={1.75} aria-hidden="true" />
              {shares.need > 50
                ? 'Bedarf über 50 %'
                : shares.want > 30
                  ? 'Wunsch über 30 %'
                  : 'Zukunft unter 20 %'}
            </span>
          )}
        </span>
      </div>
      <p className="sb-note">
        Ist-Einnahmen im Planmonat {monthLabel(data.summary.month)}: {eur(data.summary.incomeCents)}
        . Erwartete Einnahmen sind nicht enthalten.
      </p>
      {provisional && (
        <p className="sb-note sb-comparison">
          Der Monat ist noch nicht abgeschlossen. Kleine bisherige Einnahmen können die Anteile
          stark erhöhen; daraus folgt noch keine Monatsbewertung.{' '}
          <AppLink to="/reports/onepager" search={{ monat: shiftMonth(current, -1) }}>
            Abgeschlossenen Monat {monthLabel(shiftMonth(current, -1))} vergleichen
          </AppLink>
        </p>
      )}
      {shares ? (
        <AllocationBar
          data={{
            incomeCents: 10000,
            needCents: shares.need * 100,
            wantCents: shares.want * 100,
            futureCents: shares.future * 100,
            restCents: (100 - shares.need - shares.want - shares.future) * 100,
          }}
          label={`Zugewiesen: Bedarf ${shareText(shares.need, shares.tiny.need)}, Wunsch ${shareText(shares.want, shares.tiny.want)}, Zukunft ${shareText(shares.future, shares.tiny.future)} der Einnahmen. Soll 50, 30, 20.`}
        />
      ) : (
        <p>{reason}</p>
      )}
      <div className="sb-legend">
        {(['need', 'want', 'future'] as const).map((k) => (
          <span key={k}>
            <ClassSwatch kind={k} />
            {CLASS_TEXT[k]} <b>{shares ? shareText(shares[k], shares.tiny[k]) : '–'}</b>
          </span>
        ))}
      </div>
      {reason && (
        <p className="sb-note">
          <Info size={16} strokeWidth={1.75} aria-hidden="true" />
          {reason}
        </p>
      )}
    </section>
  );
}

function Rail({
  view,
  groups,
  data,
  onJump,
}: {
  view: PlanView;
  groups: PlanGroup[];
  data: BudgetMonthView;
  onJump: (key: string) => void;
}) {
  useAmountPrivacy();
  const s = data.summary;
  const next =
    view === 'stage' ? groups.find((g) => g.stage && groupStatus(g.rows).need > 0) : undefined;
  return (
    <nav className="rail" aria-label={RAIL_LABEL[view]}>
      <ol className={cx('rail-list', view === 'stage' && 'is-flow')}>
        <li className="rail-io">
          <span className="tech">Zufluss</span>
          <strong>{eur(s.incomeCents)}</strong>
        </li>
        {s.uncoveredCents > 0 && (
          <li className="rail-io rail-io-sub">
            <span className="tech">Ungedeckt Vormonat</span>
            <strong>{eur(-s.uncoveredCents)}</strong>
          </li>
        )}
        {groups.map((g) => {
          const st = groupStatus(g.rows);
          const text = statusText(g, st);
          const isNext = next?.key === g.key;
          return [
            isNext && (
              <li key={`${g.key}-level`} className="rail-level" aria-hidden="true">
                <svg viewBox="0 0 12 10">
                  <path d="M0.5 0.5h11L6 9.5Z" />
                </svg>
                <span>Wasserstand</span>
              </li>
            ),
            <li key={g.key} className={cx('rail-item', `is-${st.state}`, isNext && 'is-next')}>
              <button
                type="button"
                className="rail-btn"
                aria-label={`${g.no} ${g.title}${g.sub ? ` ${g.sub}` : ''} ${text}${isNext ? ', hier endet das Geld' : ''}`}
                onClick={() => onJump(g.key)}
              >
                <span className="rail-no">{g.no}</span>{' '}
                <span className="rail-name">
                  {g.title}
                  {g.sub && <small> {g.sub}</small>}
                </span>{' '}
                <span className="rail-fill" aria-hidden="true">
                  <i style={{ width: `${st.fill * 100}%` }} />
                </span>
                <span className="rail-status">
                  {st.state === 'over' ? (
                    <span className="neg-alert">{text}</span>
                  ) : st.state === 'full' ? (
                    <>
                      <Check size={16} strokeWidth={1.75} aria-hidden="true" />
                      gedeckt
                    </>
                  ) : (
                    text
                  )}
                </span>
              </button>
            </li>,
          ];
        })}
        <li className="rail-io">
          <span className="tech">Noch frei</span>
          <strong className={cx(s.toBeAssignedCents < 0 && 'neg-alert')}>
            {eur(s.toBeAssignedCents)}
          </strong>
        </li>
      </ol>
    </nav>
  );
}

function PlanSelection({
  phone,
  mode,
  label,
  rows,
  selected,
  onChange,
}: {
  phone: boolean;
  mode: boolean;
  label: string;
  rows: PlanRow[];
  selected: ReadonlySet<string>;
  onChange: () => void;
}) {
  const count = rows.filter((r) => selected.has(r.id)).length;
  if (phone)
    return mode ? (
      <button
        type="button"
        className="plan-select-toggle"
        aria-label={`${label} · ${count}/${rows.length}`}
        title={label}
        aria-pressed={
          count > 0 && count < rows.length ? 'mixed' : rows.length > 0 && count === rows.length
        }
        disabled={!rows.length}
        onClick={onChange}
      >
        <span aria-hidden="true">
          {count}/{rows.length}
        </span>
      </button>
    ) : null;
  return (
    <label className="plan-select">
      <input
        type="checkbox"
        aria-label={label}
        checked={rows.length > 0 && count === rows.length}
        disabled={!rows.length}
        ref={(input) => {
          if (input) input.indeterminate = count > 0 && count < rows.length;
        }}
        onChange={onChange}
      />
    </label>
  );
}

function BandValue({
  combined,
  kind,
  children,
}: {
  combined: boolean;
  kind: 'assigned' | 'activity' | 'available';
  children: ReactNode;
}) {
  return combined ? <div className={`band-category-${kind}`}>{children}</div> : children;
}

function BandTotal({ group, metric, value }: { group: string; metric: string; value: number }) {
  return (
    <span
      className="band-total"
      data-label={metric}
      title={`Gruppe ${group} · ${metric}: ${eur(value)}`}
    >
      <span className="band-total-kind">Gruppe </span>
      <span className="sr-only">
        {group} · {metric}:{' '}
      </span>
      {eur(value)}
    </span>
  );
}

/** Only category-name touch input can enter phone mode; pending holds never block scrolling. */
function usePhoneSelectionHold(phone: boolean, month: string, onHold: () => void) {
  const callback = useRef(onHold);
  useLayoutEffect(() => {
    callback.current = onHold;
  });
  const cleanup = useRef<(() => void) | null>(null);
  const accepted = useRef(false);
  const clearCompatibilityClick = useRef<(() => void) | null>(null);
  const cancelPending = () => {
    cleanup.current?.();
    cleanup.current = null;
  };
  useEffect(
    () => () => {
      cleanup.current?.();
      cleanup.current = null;
      clearCompatibilityClick.current?.();
      accepted.current = false;
    },
    [phone, month],
  );
  const start = (event: ReactPointerEvent<HTMLButtonElement>) => {
    cancelPending();
    clearCompatibilityClick.current?.();
    accepted.current = false;
    if (!phone || event.pointerType !== 'touch' || !event.isPrimary) return;
    const id = event.pointerId;
    const button = event.currentTarget;
    const x = event.clientX;
    const y = event.clientY;
    // Aborting the hold timer never releases an already accepted gesture's click shield.
    const cancel = () => cancelPending();
    const move = (next: PointerEvent) => {
      if (next.pointerId === id && Math.hypot(next.clientX - x, next.clientY - y) > 10) cancel();
    };
    const another = (next: PointerEvent) => {
      if (next.pointerId !== id) cancel();
    };
    const release = (next: PointerEvent) => {
      if (next.pointerId === id) cancelPending();
    };
    cleanup.current = () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerdown', another);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('scroll', cancel, true);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('resize', cancel);
    };
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('pointerdown', another, { passive: true });
    window.addEventListener('pointerup', release, { passive: true });
    window.addEventListener('pointercancel', cancel, { passive: true });
    window.addEventListener('scroll', cancel, { passive: true, capture: true });
    window.addEventListener('blur', cancel);
    window.addEventListener('resize', cancel);
    const timer = window.setTimeout(() => {
      // Capture only an accepted hold before the bar mounts; pending touch scrolling stays native.
      try {
        button.setPointerCapture?.(id);
      } catch {
        cancelPending();
        return;
      }
      accepted.current = true;
      // The bar can appear under the held finger. Consume only this gesture's compatibility
      // click at capture time, including when its target is now a bulk action. A fresh down or
      // keyboard/switch activation clears the guard without consuming that new action.
      const clear = () => {
        accepted.current = false;
        window.removeEventListener('click', followClick, true);
        window.removeEventListener('pointerdown', clear, true);
        clearCompatibilityClick.current = null;
      };
      const followClick = (click: MouseEvent) => {
        const suppress = accepted.current && click.detail > 0;
        clear();
        if (suppress) {
          click.preventDefault();
          click.stopImmediatePropagation();
        }
      };
      clearCompatibilityClick.current = clear;
      window.addEventListener('click', followClick, true);
      window.addEventListener('pointerdown', clear, { capture: true, passive: true });
      callback.current();
    }, 500);
  };
  return {
    start,
    cancelPending,
    accepted: () => accepted.current,
    consume: (event: ReactMouseEvent<HTMLButtonElement>) => {
      const suppress = accepted.current && event.detail > 0;
      accepted.current = false;
      if (suppress) {
        event.preventDefault();
        event.stopPropagation();
      }
      return suppress;
    },
  };
}

function EnvelopeRow({
  row: r,
  band,
  bandHeading,
  bandSummary,
  groupSort,
  onAdd,
  ctx,
  suggestion,
  tba,
  editing,
  onEdit,
  onCommit,
  onTake,
  selected,
  phoneSelection,
  onHold,
  onSelect,
  onCover,
  onInspect,
  onAssign,
}: {
  row: PlanRow;
  band: PlanGroup | undefined;
  bandHeading: ReactNode | undefined;
  bandSummary: ReturnType<typeof groupStatus> | undefined;
  groupSort?: ReturnType<typeof usePlanGroupOrder> | undefined;
  onAdd: () => void;
  ctx: PlanContext;
  suggestion: number | undefined;
  /** "Zu verteilen" for the non-blocking assignment preview. */
  tba: number;
  editing: boolean;
  onEdit: (on: boolean) => void;
  onCommit: (value: number) => void;
  onTake: () => void;
  selected: boolean;
  phoneSelection: boolean;
  onHold: () => void;
  onSelect: () => void;
  onCover: () => void;
  onInspect: () => void;
  /** Phone (#1007): the name and row open the full-screen "Zuweisen". */
  onAssign?: (() => void) | undefined;
}) {
  useAmountPrivacy();
  const cash = isCashOver(r);
  const credit = !cash && r.creditOverspentCents > 0;
  const over = r.overspentCents > 0;
  const bar = barFor(r, ctx);
  const spending = spendingBar(r);
  const assignment = assignGhost(r);
  const phone = useIsPhone();
  const hold = usePhoneSelectionHold(phone, ctx.month, onHold);
  const openRow = () =>
    phone && phoneSelection ? onSelect() : phone && onAssign ? onAssign() : onInspect();
  const ghost = suggestion !== undefined && (
    <button
      type="button"
      className="ghost"
      aria-label={`Vorschlag ${eur(suggestion)} für ${r.name} übernehmen`}
      onClick={onTake}
    >
      +{eur(suggestion).replace(/\s?€$/, '')}
    </button>
  );
  return (
    <tr
      data-plan-state={REDESIGN_ENABLED ? planRowState(r).state : undefined}
      data-plan-class={REDESIGN_ENABLED ? (r.cls ?? undefined) : undefined}
      className={cx(
        'prow',
        band && 'pgroup psingle',
        !!bandHeading && 'pmulti',
        over && 'is-over',
        credit && 'is-credit',
        selected && 'is-selected',
      )}
      {...(band && groupSort ? groupSort.dropTarget(band.key) : {})}
      id={band ? `grp-${band.key}` : undefined}
      onClick={(event) => {
        if (
          event.target instanceof Element &&
          (band || event.target.closest('.col-name')) &&
          !event.target.closest(
            'a, button, input, label, .band-parent, .band-total, .band-parent-totals',
          )
        )
          openRow();
      }}
    >
      <td className="col-name">
        {band && groupSort?.handle(band.key, band.title)}
        {bandHeading && <div className="band-parent">{bandHeading}</div>}
        {bandSummary && (
          <div className="band-parent-totals">
            <BandTotal group={band!.title} metric="Zugewiesen" value={bandSummary.assigned} />
            <BandTotal group={band!.title} metric="Aktivität" value={bandSummary.activity} />
            <BandTotal group={band!.title} metric="Verfügbar" value={bandSummary.available} />
          </div>
        )}
        {!phone && (
          <label className="plan-select">
            <input
              type="checkbox"
              checked={selected}
              onChange={onSelect}
              aria-label={`${r.name} auswählen`}
            />
          </label>
        )}
        <button
          type="button"
          className="pname"
          title={[
            ASTRA_PREVIEW && r.name,
            r.cls && CLASS_TEXT[r.cls],
            bar.meta,
            bar.pace !== null && 'Markierung: heute',
            r.due?.source === 'expected' &&
              `erwartet ${dayMonth(r.due.date)} · ${r.due.name ?? ''} ${r.due.amountCents ? eur(r.due.amountCents) : ''}`,
          ]
            .filter(Boolean)
            .join(' · ')}
          data-category-id={r.id}
          aria-pressed={selected}
          onPointerDown={hold.start}
          onBlur={hold.cancelPending}
          onContextMenu={(event) => {
            if (hold.accepted()) event.preventDefault();
          }}
          onClick={(event) => {
            if (hold.consume(event)) return;
            openRow();
          }}
        >
          {band && !bandHeading ? (
            <span className="band-number" aria-hidden="true">
              {band.no.padStart(2, '0')}
            </span>
          ) : (
            <CategoryIcon icon={r.icon} name={r.name} />
          )}
          <span className="category-name">{band && !bandHeading ? band.title : r.name}</span>
          {band && !bandHeading && band.title !== r.name && (
            <span className="sr-only"> · {r.name}</span>
          )}
        </button>
        {band && !bandHeading && (
          <Button
            variant="ghost"
            className="plan-add"
            aria-label={`Kategorie in ${band.title} anlegen`}
            onClick={onAdd}
          >
            +
          </Button>
        )}
        <span
          className={cx('spending-status', spending.over && 'neg-alert')}
          title={spending.status}
        >
          {REDESIGN_ENABLED ? (
            <>
              <PlanRowState row={r} />
              <span className="plan-spending-copy">{spending.status}</span>
            </>
          ) : (
            spending.status
          )}
        </span>
        <span className={cx('pbar spending-bar', spending.over && 'is-over')} aria-hidden="true">
          <i className="pbar-fill" style={{ width: `${spending.spentShare * 100}%` }} />
          {bar.fill !== null && bar.pace !== null && (
            <i className="pbar-tick" style={{ left: `${bar.pace * 100}%` }}></i>
          )}
        </span>
      </td>
      <td className="col-num col-assign" data-label="Zugewiesen">
        {bandSummary && (
          <BandTotal group={band!.title} metric="Zugewiesen" value={bandSummary.assigned} />
        )}
        <BandValue combined={!!bandHeading} kind="assigned">
          {phone ? (
            <span
              className="phone-assigned"
              title={assignment ? ghostSource(assignment) : undefined}
            >
              Zugewiesen {eur(r.assignedCents)}
              {assignment ? ` · Vorschlag ≈ ${eur(assignment.ghostCents)}` : ''}
            </span>
          ) : (
            <>
              <AssignCell
                row={r}
                tba={tba}
                editing={editing}
                monthKey={ctx.month}
                onEdit={onEdit}
                onCommit={onCommit}
              />
            </>
          )}
          {!phone && ghost}
        </BandValue>
      </td>
      <td className="col-num col-act" data-label="Aktivität">
        {bandSummary && (
          <BandTotal group={band!.title} metric="Aktivität" value={bandSummary.activity} />
        )}
        <BandValue combined={!!bandHeading} kind="activity">
          <ActivityLink month={ctx.month} id={r.id} name={r.name} cents={r.activityCents} />
        </BandValue>
      </td>
      <td className="col-num col-avail" data-label="Verfügbar">
        {bandSummary && (
          <BandTotal group={band!.title} metric="Verfügbar" value={bandSummary.available} />
        )}
        <BandValue combined={!!bandHeading} kind="available">
          {phone && ghost}
          {phone ? (
            <button
              type="button"
              onClick={over ? onCover : onInspect}
              aria-label={`${over ? `Deckung für ${r.name} wählen` : `Details für ${r.name} öffnen`} · Verfügbar ${eur(r.availableCents)}`}
              className={cx(
                'plan-available pill',
                over ? 'is-bad' : r.availableCents > 0 && 'is-good',
              )}
            >
              {REDESIGN_ENABLED && <AvailableIcon row={r} />}
              {eur(r.availableCents)}
              {!REDESIGN_ENABLED && over && (
                <ArrowLeftRight size={16} strokeWidth={1.75} aria-hidden="true" />
              )}
            </button>
          ) : REDESIGN_ENABLED && over ? (
            <span className="plan-available-action">
              <span
                className="pill is-bad"
                id={`plan-available-${r.id}`}
                title={credit ? 'neue Kartenschuld' : undefined}
              >
                {REDESIGN_ENABLED && <AvailableIcon row={r} />}
                {eur(r.availableCents)}
              </span>
              <button
                type="button"
                className="cover-row"
                aria-label={`${r.name} decken`}
                aria-describedby={`plan-available-${r.id}`}
                title={credit ? 'neue Kartenschuld' : `${r.name} decken`}
                onClick={onCover}
              />
            </span>
          ) : (
            <>
              <span
                className={cx('pill', over ? 'is-bad' : r.availableCents > 0 && 'is-good')}
                title={credit ? 'neue Kartenschuld' : undefined}
              >
                {REDESIGN_ENABLED && <AvailableIcon row={r} />}
                {eur(r.availableCents)}
              </span>
              {over && (
                <button
                  type="button"
                  className="cover-row"
                  aria-label={`${r.name} decken`}
                  onClick={onCover}
                >
                  <ArrowLeftRight size={16} strokeWidth={1.75} aria-hidden="true" />
                </button>
              )}
            </>
          )}
        </BandValue>
      </td>
    </tr>
  );
}

function AvailableIcon({ row }: { row: PlanRow }) {
  const Icon = row.overspentCents > 0 ? CircleAlert : row.availableCents > 0 ? Check : Wallet;
  return <Icon size={16} strokeWidth={1.75} aria-hidden="true" />;
}

const COLLAPSED_KEY = 'budget-plan-collapsed-groups';

/** Remembered folded category groups (per browser); storage may be blocked, then all stay open. */
function readStoredCollapsed(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

function writeStoredCollapsed(collapsed: ReadonlySet<string>) {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
  } catch {
    /* storage unavailable */
  }
}
