import {
  useAmountPrivacy,
  maskMoneyText,
  TitleBlock,
  setAmountsHidden,
  WideDialog,
  MobileSheetContext,
} from '@budget/ui';
import { closeEntryMonth, matchesSearch, todayInVienna } from '@budget/domain';
import type { GlobalSearchPage, GlobalSearchResult, SearchKind } from '@budget/db';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useLocation, useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { Search } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { request } from '../api/http';
import { LEDGER_KEY } from '../ledger/queries';
import { AREAS } from '../nav/areas';
import { REPORTS, LIQUIDITY_FORECAST } from '../nav/reports-catalog';
import { hubReport } from '../reports/report-hub-model';
import { isTyping } from './capture-shortcut';
import { KeyboardShortcuts } from './keyboard-shortcuts';
import { PrivacyButton } from './privacy-button';
import { ThemeButton } from './theme-button';
import { REDESIGN_ENABLED } from './redesign-flag';
import { isMonth } from '../nav/month';
import { isZeitraum } from '../wealth/zeitraum';
import { BackButton } from './back-button';
import './global-search.css';

type PaletteItem = Omit<GlobalSearchResult, 'kind'> & {
  kind: SearchKind | 'page' | 'report' | 'action';
};
const LABELS: Record<PaletteItem['kind'], string> = {
  page: 'Seite',
  report: 'Report',
  action: 'Aktion',
  account: 'Konto',
  category: 'Kategorie',
  payee: 'Empfänger',
  contact: 'Kontakt',
  booking: 'Buchung',
};
const PAGES: PaletteItem[] = AREAS.flatMap((area) => [
  { kind: 'page' as const, id: area.to, label: area.label, detail: null },
  ...area.registers.map((r) => ({
    kind: 'page' as const,
    id: r.search ? `${r.to}?${new URLSearchParams(r.search).toString()}` : r.to,
    label: `${area.label} · ${r.label}`,
    detail: null,
  })),
]);
const COMMANDS: PaletteItem[] = [
  { kind: 'action', id: 'buchung', label: 'Neue Buchung', detail: 'N' },
  { kind: 'action', id: 'posteingang', label: 'Prüfen öffnen', detail: null },
  {
    kind: 'action',
    id: 'monatsabschluss',
    label: 'Monatsabschluss starten',
    detail: 'Zuerst Kontostände prüfen',
  },
  {
    kind: 'action',
    id: 'privacy',
    label: 'Datenschutz-Modus umschalten',
    detail: 'Strg Umschalt H / ⌘ Umschalt H',
  },
];
const STATIC_ITEMS: PaletteItem[] = [
  ...COMMANDS,
  ...PAGES,
  ...REPORTS.map((r) => ({
    kind: 'report' as const,
    id: r.id,
    label:
      REDESIGN_ENABLED && hubReport(r.id)?.id === r.id
        ? `${hubReport(r.id)!.no} ${hubReport(r.id)!.name}`
        : `${r.pos} ${r.name}`,
    detail: null,
  })),
];
// Exact everyday terms lead only to existing functions, never to ledger data.
const SEARCH_TERMS: Record<string, readonly string[]> = {
  'page:/plan/monat': ['budget', 'monatsplanung'],
  'page:/plan/jahr': ['jahresplanung'],
  'action:posteingang': ['posteingang'],
  'page:/konten/pruefen': ['posteingang'],
  'page:/plan/prognose': [
    'baby',
    'einkommenspause',
    'elternzeit',
    'karenz',
    'liquidität',
    'liquiditätsprognose',
  ],
  'page:/plan/erwartet': ['jahresvorschau zahlungen', 'vorschau'],
  'page:/plan/sparziele': ['sparen', 'sparziel', 'notgroschen', 'sparziele-fortschritt'],
  'page:/vermoegen/schulden': ['dispo', 'kredit', 'tilgung'],
  'report:kosten': ['gebühren', 'bankgebühren', 'zinskosten'],
};
// Additional names share the existing result IDs and matching pipeline, only in redesign builds.
const REDESIGN_SEARCH_TERMS: Record<string, readonly string[]> = {
  ...Object.fromEntries(
    REPORTS.map((report) => [
      `report:${report.id}`,
      [report.id, `${report.pos} ${report.name}`, hubReport(report.id)?.name ?? ''],
    ]),
  ),
  'page:/plan/prognose': [
    LIQUIDITY_FORECAST.id,
    `${LIQUIDITY_FORECAST.pos} ${LIQUIDITY_FORECAST.name}`,
  ],
  'page:/plan/erwartet': ['wiederkehrende zahlungen', 'erwartete zahlungen'],
  'page:/plan/jahr': ['jahresplan'],
  'page:/konten/buchungen': ['alle buchungen'],
};
// Only IDs in session memory; dynamic choices are revalidated by the server on opening.
let recent: Pick<PaletteItem, 'kind' | 'id'>[] = [];
const itemKey = (item: Pick<PaletteItem, 'kind' | 'id'>) => `${item.kind}:${item.id}`;
function destination(result: PaletteItem, source: URL) {
  const context: Record<string, unknown> = {};
  if (REDESIGN_ENABLED && (result.kind === 'page' || result.kind === 'report')) {
    const month = source.searchParams.get('monat');
    if (isMonth(month)) context['monat'] = month;
    if (result.kind === 'report' || result.id.startsWith('/vermoegen/')) {
      const period = source.searchParams.get('zeitraum');
      if (isZeitraum(period)) context['zeitraum'] = period;
    }
    if (result.kind === 'report') {
      const trend = source.searchParams.get('trend');
      if (trend === 'true' || trend === 'false') context['trend'] = trend === 'true';
      const period = source.searchParams.get('period');
      if (period) context['period'] = period;
    }
  }
  if (result.kind === 'page') {
    const target = new URL(result.id, source.origin);
    return {
      to: target.pathname,
      search: { ...context, ...Object.fromEntries(target.searchParams) },
    };
  }
  if (result.kind === 'report') return { to: `/reports/${result.id}`, search: context };
  if (result.kind === 'account')
    return { to: `/konten/${encodeURIComponent(result.id)}`, search: {} };
  if (result.kind === 'contact')
    return { to: `/konten/kontakte/${encodeURIComponent(result.id)}`, search: {} };
  const key =
    result.kind === 'category' ? 'kategorie' : result.kind === 'payee' ? 'empfaenger' : 'buchung';
  return { to: '/konten/buchungen', search: { [key]: result.id } };
}

/** Header entry point; opening and typing never change the underlying page. */
export function GlobalSearch({
  mobile = false,
  compact = false,
  onOpenChange,
  compactLabel = false,
}: {
  mobile?: boolean;
  compact?: boolean;
  onOpenChange?: ((open: boolean) => void) | undefined;
  compactLabel?: boolean;
}) {
  const router = useRouter();
  const trigger = useRef<HTMLButtonElement>(null);
  const [source, setSource] = useState('');
  const [palette, setPalette] = useState(false);
  const changePalette = (open: boolean) => {
    setPalette(open);
    onOpenChange?.(open);
  };
  const [help, setHelp] = useState(false);
  const open = (preserveFocus = false) => {
    const href = router.state.location.href;
    const active = document.activeElement;
    const hasReturnTarget =
      active instanceof HTMLElement &&
      active !== document.body &&
      active !== document.documentElement;
    if (!preserveFocus || !hasReturnTarget) trigger.current?.focus({ preventScroll: true });
    setSource(href);
    changePalette(true);
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        window.matchMedia('(max-width: 767px)').matches !== mobile ||
        event.defaultPrevented ||
        document.querySelector('dialog[open]')
      )
        return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        open(true);
      } else if (
        event.key === '?' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.repeat &&
        !isTyping(event.target)
      ) {
        event.preventDefault();
        setHelp(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <>
      <button
        ref={trigger}
        id={mobile ? 'global-search-mobile' : 'global-search'}
        type="button"
        className={mobile ? 'icon-btn global-search-trigger' : 'search global-search-launch'}
        aria-label={
          mobile
            ? 'Suchen'
            : compact || compactLabel
              ? 'Suchen: Seiten, Reports, Buchungen, Aktionen'
              : undefined
        }
        aria-keyshortcuts="Control+k Meta+k"
        onClick={() => open()}
      >
        <Search className="icon" size={16} strokeWidth={1.75} aria-hidden="true" />
        {!mobile && (
          <>
            <span>
              {compact || compactLabel ? 'Suchen' : 'Suchen: Seiten, Reports, Buchungen, Aktionen'}
            </span>
            {!(compact || compactLabel) && (
              <span className="kbd" aria-hidden="true">
                Strg K
              </span>
            )}
          </>
        )}
      </button>
      <div className="search-overlay-host">
        <MobileSheetContext.Provider value={false}>
          <WideDialog open={palette} onClose={() => changePalette(false)} title="Suchen">
            {palette && <SearchResults sourceHref={source} onClose={() => changePalette(false)} />}
          </WideDialog>
        </MobileSheetContext.Provider>
      </div>
      <KeyboardShortcuts open={help} onClose={() => setHelp(false)} />
    </>
  );
}

export function SearchPage() {
  const search = useSearch({ strict: false }) as { q?: string; von?: string };
  return (
    <section className="search-page">
      <TitleBlock title="Suchen" />
      <nav aria-label="Brotkrumen">
        <SearchBack source={search.von} />
        {' › '}
        <span aria-current="page">Suchen</span>
      </nav>
      <SearchResults />
    </section>
  );
}

function SearchBack({ source }: { source?: string | undefined }) {
  const url = new URL(source ?? '/', 'https://budget.invalid');
  return (
    <BackButton
      to={url.pathname}
      search={Object.fromEntries(url.searchParams)}
      label="Zurück zur vorherigen Ansicht"
    />
  );
}

/** Reuses the existing provider, ranking, privacy and arrow/Enter selection. */
export function SearchResults({
  sourceHref,
  onClose,
}: { sourceHref?: string; onClose?: () => void } = {}) {
  const palette = onClose !== undefined;
  const routeSearch = useSearch({ strict: false }) as { q?: string; von?: string; typ?: string };
  const source = new URL(sourceHref ?? routeSearch.von ?? '/', 'https://budget.invalid');
  const hidden = useAmountPrivacy();
  const input = useRef<HTMLInputElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const router = useRouter();
  const openedInApp = useLocation({
    select: (location) => location.state.searchOpenedInApp === true,
  });
  const leaving = useRef(false);
  const [open, setOpen] = useState(true);
  const [help, setHelp] = useState(false);
  const [value, setValue] = useState(palette ? '' : (routeSearch.q ?? ''));
  const [kind, setKind] = useState(routeSearch.typ ?? '');
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [previousSearch, setPreviousSearch] = useState({ q: routeSearch.q, typ: routeSearch.typ });
  if (!palette && (previousSearch.q !== routeSearch.q || previousSearch.typ !== routeSearch.typ)) {
    setPreviousSearch({ q: routeSearch.q, typ: routeSearch.typ });
    setValue(routeSearch.q ?? '');
    setKind(routeSearch.typ ?? '');
    setActive(0);
  }
  const text = value.trim();
  const listId = useId();
  // A search opened from inside the app is a history entry of its own: leaving it steps back
  // (like the panels) instead of stacking the source page a second time.
  const close = () => {
    if (onClose) {
      onClose();
      return;
    }
    if (!openedInApp) {
      void navigate({
        to: source.pathname,
        search: Object.fromEntries(source.searchParams),
      } as never);
    } else if (!leaving.current) {
      leaving.current = true;
      router.history.back();
    }
  };

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(text), 180);
    return () => window.clearTimeout(timer);
  }, [text]);
  useEffect(() => {
    if (!palette) {
      input.current?.focus();
      return;
    }
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [palette]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        open &&
        !help &&
        event.target instanceof Node &&
        container.current?.contains(event.target)
      ) {
        event.preventDefault();
        input.current?.focus();
        setOpen(false);
        close();
        return;
      }
      if (
        event.key === '?' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.repeat &&
        !isTyping(event.target) &&
        !event.defaultPrevented &&
        !document.querySelector('dialog[open]')
      ) {
        event.preventDefault();
        setHelp(true);
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
      if (document.querySelector('dialog[open]') && (!palette || !open || help)) return;
      event.preventDefault();
      setOpen(true);
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const history = recent.filter(
    (r) => r.kind !== 'page' && r.kind !== 'report' && r.kind !== 'action',
  );
  const search = useInfiniteQuery({
    queryKey: [...LEDGER_KEY, 'global-search', query, history],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      request<GlobalSearchPage>(
        'GET',
        `/api/search?q=${encodeURIComponent(query)}${history.length ? `&recent=${encodeURIComponent(JSON.stringify(history))}` : ''}${pageParam ? `&bookingCursor=${encodeURIComponent(pageParam)}` : ''}`,
      ),
    getNextPageParam: (page) => page.nextBookingCursor ?? undefined,
    enabled: open && (text.length === 0 || text.length >= 2) && query === text,
    retry: false,
    gcTime: 0,
  });
  const loading =
    (text.length === 0 || text.length >= 2) &&
    (query !== text || search.isPending || (search.isFetching && !search.isFetchingNextPage));
  const pages = !loading && query === text ? (search.data?.pages ?? []) : [];
  const remote = pages.flatMap((page) => page.results);
  const bookingTotal =
    palette || !kind || kind === 'booking' ? (pages.at(-1)?.bookingTotal ?? 0) : 0;
  const canLoadMore = bookingTotal > 0 && search.hasNextPage;
  const candidates = [
    ...remote.filter(
      (item) => !palette || text || recent.some((r) => itemKey(r) === itemKey(item)),
    ),
    ...STATIC_ITEMS.filter(
      (item) =>
        (!palette ||
          text ||
          item.kind === 'action' ||
          recent.some((r) => itemKey(r) === itemKey(item))) &&
        (matchesSearch(`${item.label} ${item.id}`, text) ||
          SEARCH_TERMS[itemKey(item)]?.includes(text.toLocaleLowerCase('de-AT')) ||
          (REDESIGN_ENABLED &&
            REDESIGN_SEARCH_TERMS[itemKey(item)]?.some((term) => matchesSearch(term, text)))),
    ),
  ];
  const results = [...new Map(candidates.map((item) => [itemKey(item), item])).values()].filter(
    (item) => palette || !kind || item.kind === kind,
  );
  const preferActions = COMMANDS.some(
    (command) => command.label.toLocaleLowerCase('de-AT') === text.toLocaleLowerCase('de-AT'),
  );
  const groupName = (item: PaletteItem) =>
    !text && item.kind !== 'action'
      ? 'Zuletzt verwendet'
      : item.kind === 'action'
        ? 'Aktionen'
        : item.kind === 'page' || item.kind === 'report'
          ? 'Seiten'
          : item.kind === 'booking'
            ? 'Buchungen'
            : 'Konten/Kategorien';
  const groups = palette
    ? ['Aktionen', 'Zuletzt verwendet', 'Seiten', 'Konten/Kategorien', 'Buchungen']
    : [
        preferActions ? 'Globale Aktionen' : 'Passende Treffer',
        preferActions ? 'Passende Treffer' : 'Globale Aktionen',
      ];
  const group = (item: PaletteItem) =>
    palette ? groupName(item) : item.kind === 'action' ? 'Globale Aktionen' : 'Passende Treffer';
  results.sort((a, b) => {
    if (palette && group(a) !== group(b))
      return groups.indexOf(group(a)) - groups.indexOf(group(b));
    if ((a.kind === 'action') !== (b.kind === 'action'))
      return (a.kind === 'action') === preferActions ? -1 : 1;
    const rank = (item: PaletteItem) => {
      if (text && item.kind === 'booking') return recent.length;
      const position = recent.findIndex((r) => itemKey(r) === itemKey(item));
      return position < 0 ? recent.length : position;
    };
    return rank(a) - rank(b);
  });
  const hits = results.filter((r) => r.kind !== 'action').length;
  const actions = results.length - hits;
  const displayedBookings = results.filter((r) => r.kind === 'booking').length;
  const totalHits = hits + Math.max(0, bookingTotal - displayedBookings);
  const index = Math.min(active, results.length - 1);
  useEffect(() => {
    if (open && index >= 0)
      document.getElementById(`${listId}-${index}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, index, listId]);
  const select = (result: PaletteItem) => {
    recent = [
      { kind: result.kind, id: result.id },
      ...recent.filter((r) => itemKey(r) !== itemKey(result)),
    ].slice(0, 8);
    if (result.kind === 'action' && result.id === 'privacy') {
      setAmountsHidden(!hidden);
      input.current?.focus();
      return;
    }
    setOpen(false);
    onClose?.();
    setActive(0);
    input.current?.blur();
    if (result.kind === 'action') {
      if (result.id === 'privacy') setAmountsHidden(!hidden);
      else if (result.id === 'posteingang')
        void navigate({
          to: '/konten/pruefen',
          search: { von: sourceHref ?? routeSearch.von },
        });
      else if (result.id === 'monatsabschluss')
        void navigate({
          to: `/monatsabschluss/${closeEntryMonth(todayInVienna()) ?? todayInVienna().slice(0, 7)}`,
          search: {},
        } as never);
      else
        void navigate({
          to: source.pathname,
          search: { ...Object.fromEntries(source.searchParams), panel: result.id } as never,
          state: { panelOpenedInApp: true } as never,
        });
    } else void navigate(destination(result, source) as never);
  };

  const field = (
    <div className="global-search is-mobile" ref={container}>
      <label className="global-search-field">
        <span className="sr-only">Suchen</span>
        <Search className="icon" size={16} strokeWidth={1.75} aria-hidden="true" />
        <input
          ref={input}
          id={palette ? 'palette-search-query' : 'search-query'}
          type="search"
          role="combobox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={open && index >= 0 ? `${listId}-${index}` : undefined}
          aria-keyshortcuts="Control+k Meta+k"
          aria-describedby={open ? `${listId}-status` : undefined}
          placeholder="Suchen: Seiten, Reports, Buchungen, Aktionen"
          autoComplete="off"
          maxLength={200}
          value={value}
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setValue(event.target.value);
            if (!palette)
              void navigate({
                to: '/suche',
                search: { ...routeSearch, q: event.target.value || undefined },
                replace: true,
                state: true as never,
              });
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              setOpen(false);
              close();
              return;
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              setOpen(true);
              if (results.length)
                setActive(
                  (index + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length,
                );
            } else if (event.key === 'Enter' && open && results[index]) {
              event.preventDefault();
              select(results[index]);
            }
          }}
        />
      </label>
      {!palette && (
        <label className="search-type-filter">
          Ergebnistyp
          <select
            value={kind}
            onChange={(event) => {
              setKind(event.target.value);
              setActive(0);
              void navigate({
                to: '/suche',
                search: { ...routeSearch, typ: event.target.value || undefined },
                replace: true,
                state: true as never,
              });
            }}
          >
            <option value="">Alle Ergebnisse</option>
            {Object.entries(LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      {open && (
        <div className="global-search-popup">
          <div className="global-search-status" id={`${listId}-status`} role="status">
            {loading
              ? 'Suche wird geladen …'
              : search.isError && !search.isFetchNextPageError
                ? 'Die Suche ist nicht verfügbar.'
                : results.length === 0
                  ? 'Keine Treffer.'
                  : `${totalHits} Treffer${bookingTotal ? ` · ${bookingTotal} ${bookingTotal === 1 ? 'Buchung' : 'Buchungen'}` : ''} · ${actions} globale Aktionen · ? Tastenkürzel`}
          </div>
          {query === text && search.isError && !search.isFetchNextPageError && (
            <button type="button" className="btn btn-ghost" onClick={() => void search.refetch()}>
              Erneut versuchen
            </button>
          )}
          <div id={listId} role="listbox" aria-label="Suchergebnisse" aria-busy={loading}>
            {groups
              .filter((name) => results.some((r) => group(r) === name))
              .map((name) => (
                <div key={name} role="group" aria-label={name}>
                  <div className="global-search-group" aria-hidden="true">
                    {name}
                  </div>
                  {results.map((result, i) =>
                    group(result) === name ? (
                      <button
                        key={`${result.kind}-${result.id}`}
                        id={`${listId}-${i}`}
                        type="button"
                        role="option"
                        aria-selected={i === index}
                        tabIndex={-1}
                        className="global-search-result"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => select(result)}
                      >
                        <span className="global-search-kind">{LABELS[result.kind]}</span>
                        <span className="global-search-label">
                          {maskMoneyText(result.label)}
                          {result.detail && <small>{maskMoneyText(result.detail)}</small>}
                        </span>
                      </button>
                    ) : null,
                  )}
                </div>
              ))}
          </div>
          {canLoadMore && (
            <>
              {search.isFetchNextPageError && (
                <p role="status">Weitere Buchungen konnten nicht geladen werden.</p>
              )}
              <button
                type="button"
                className="btn btn-ghost"
                aria-disabled={search.isFetchingNextPage}
                onClick={(event) => {
                  if (search.isFetchingNextPage) return;
                  const button = event.currentTarget;
                  void search.fetchNextPage().then((page) => {
                    if (!page.hasNextPage && document.activeElement === button)
                      input.current?.focus({ preventScroll: true });
                  });
                }}
              >
                {search.isFetchingNextPage ? 'Weitere Buchungen werden geladen …' : 'Weitere laden'}
              </button>
            </>
          )}
          {palette && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                onClose?.();
                void navigate({ to: '/suche', search: { q: value || undefined, von: sourceHref } });
              }}
            >
              Alle Ergebnisse
            </button>
          )}
          <button type="button" className="btn btn-ghost" onClick={() => setHelp(true)}>
            Tastenkürzel anzeigen (?)
          </button>
        </div>
      )}
      {REDESIGN_ENABLED && (
        <div className="redesign-search-utilities" role="group" aria-label="Darstellung">
          <PrivacyButton text />
          <ThemeButton variant="side" />
        </div>
      )}
    </div>
  );
  return (
    <>
      <KeyboardShortcuts open={help} onClose={() => setHelp(false)} />
      {field}
    </>
  );
}
