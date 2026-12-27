import { MobileSheetContext, ToastProvider, cx, useIsPhone } from '@budget/ui';
import { Outlet, useLocation, useRouterState } from '@tanstack/react-router';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { TITLE_ON_MOBILE_AREAS } from '../pages/area-head';
import { MobileHeader, TabBar, phoneTitle } from './mobile-chrome';
import { useActivePage } from './page-meta';
import { useCaptureShortcut } from './capture-shortcut';
import { PanelHost, preloadPanels } from './panel-host';
import { Sidebar } from './sidebar';
import { Topbar } from './topbar';
import { PageHeader } from './page-header';
import { areaById } from '../nav/areas';
import { findReport } from '../nav/reports-catalog';
import { useStoredFlag } from './use-stored-flag';
import { useSidebarWidth } from './use-sidebar-width';
import { QueueList } from '../pwa/queue-ui';
import { useStorageProtection } from '../pwa/storage-protection';
import { usePrivacyShortcut } from './privacy-button';
import { MobileStatusLine, OfflineStatus } from './header-status';
import { restoreControlsFocus } from './controls-focus';
import { HeuteShellHead, HeuteStatusFooter } from '../heute/overview';
import { ReportNavigation } from '../reports/report-navigation';
import { HeuteSourceReturn } from '../heute/return-context';
import { REDESIGN_ENABLED } from './redesign-flag';
import { ASTRA_PREVIEW } from './astra-preview';
import './mobile-sheets.css';

const APP_NAME = 'Budget';

/**
 * Application shell: sidebar and top bar on desktop, header, tab bar and + button on the phone.
 * Both use the same routes and the same order of areas.
 */
export function AppShell() {
  useStorageProtection();
  usePrivacyShortcut();
  const [collapsed, setCollapsed] = useStoredFlag('budget-sidebar-collapsed');
  const [sidebarWidth, setSidebarWidth] = useSidebarWidth();
  const page = useActivePage();
  const pathname = useLocation({ select: (location) => location.pathname });
  const analysis = useLocation({ select: (location) => location.search['ansicht'] === 'analyse' });
  // Migrated Wealth frames own their h1; retained analyses use the phone title. Freiheit and the
  // contacts sit in the shared frames only with Astra.
  const wealthPageHeading =
    REDESIGN_ENABLED &&
    page?.area === 'vermoegen' &&
    (ASTRA_PREVIEW || page.register !== 'freiheit') &&
    pathname !== '/vermoegen/portfolio/kennzahlen' &&
    !(
      analysis &&
      (pathname === '/vermoegen/nettovermoegen' || pathname === '/vermoegen/portfolio')
    );
  const heuteControls = pathname === '/' || pathname.startsWith('/heute/details/');
  const contactsPage = pathname.startsWith('/konten/kontakte');
  const kontenPageHeading = page?.area === 'konten' && !contactsPage;
  // Report frames carry their own visible heading on desktop and phone.
  const reportPageHeading = page?.area === 'reports' && !!findReport(pathname.split('/')[2] ?? '');
  // Reports: the report switcher sits in the page header (desktop); the phone keeps it in the frame.
  const reportHeaderId = reportPageHeading ? pathname.split('/')[2] : undefined;
  const [searchOpen, setSearchOpen] = useState(false);
  const [controlsInBody, setControlsInBody] = useState(false);
  const phone = useIsPhone();
  // Slow route loads keep the old view; show a thin bar so a clicked link visibly reacts (#1348).
  const routeLoading = useRouterState({ select: (state) => state.status === 'pending' });
  const headerControls = heuteControls ? (
    <HeuteShellHead showStand={false} showPeriod={pathname !== '/'} />
  ) : REDESIGN_ENABLED && reportHeaderId ? (
    <ReportNavigation id={reportHeaderId} />
  ) : undefined;
  const searching = searchOpen || pathname === '/suche';
  const area = searching ? undefined : page?.area;
  const main = useRef<HTMLElement>(null);
  const controlsRow = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (controlsInBody) restoreControlsFocus(controlsRow.current);
  }, [controlsInBody]);
  const title = page?.title ?? APP_NAME;
  useCaptureShortcut();
  useEffect(() => preloadPanels(), []);

  useEffect(() => {
    document.title = title === APP_NAME ? APP_NAME : `${title} · ${APP_NAME}`;
  }, [title]);

  return (
    <MobileSheetContext.Provider value={REDESIGN_ENABLED}>
      <ToastProvider>
        <div
          className={cx('app', collapsed && 'is-collapsed')}
          data-budget-redesign={REDESIGN_ENABLED ? '1' : undefined}
          data-budget-astra={ASTRA_PREVIEW ? '2' : undefined}
          style={{ '--sidebar-width': `${sidebarWidth}px` } as CSSProperties}
        >
          <a
            className="skip-link"
            href="#main"
            onClick={(event) => {
              event.preventDefault();
              main.current?.focus();
            }}
          >
            Zum Inhalt springen
          </a>
          <Sidebar
            area={area}
            sidebarWidth={sidebarWidth}
            onSidebarWidthChange={setSidebarWidth}
            collapsed={collapsed}
          />
          <div className="main">
            {REDESIGN_ENABLED && page ? (
              <PageHeader
                title={searching ? 'Suchen' : areaById(page.area).label}
                mobileTitle={
                  searching ? 'Suchen' : kontenPageHeading ? undefined : phoneTitle(page, title)
                }
                desktopHeading={page.area === 'einstellungen'}
                showProfile={pathname === '/'}
                mobileHeading={
                  page.area === 'einstellungen' ||
                  (!TITLE_ON_MOBILE_AREAS.has(page.area) &&
                    !wealthPageHeading &&
                    !kontenPageHeading &&
                    !(ASTRA_PREVIEW && contactsPage) &&
                    !reportPageHeading)
                }
                controls={headerControls}
                controlsOverflow={!!reportHeaderId}
                onControlsPlacement={(place) => setControlsInBody(place === 'body')}
                collapsed={collapsed}
                onToggle={() => setCollapsed(!collapsed)}
                onSearchChange={setSearchOpen}
              />
            ) : (
              <>
                <Topbar
                  collapsed={collapsed}
                  onToggle={() => setCollapsed(!collapsed)}
                  onSearchChange={setSearchOpen}
                />
                <MobileHeader
                  title={searching ? 'Suchen' : phoneTitle(page, title)}
                  asHeading={!(page && TITLE_ON_MOBILE_AREAS.has(page.area)) && !wealthPageHeading}
                  onSearchChange={setSearchOpen}
                />
              </>
            )}
            {REDESIGN_ENABLED &&
              page &&
              (page.area === 'heute' || page.area === 'plan') &&
              pathname !== '/' &&
              !kontenPageHeading && <MobileStatusLine />}
            <OfflineStatus />
            <main className="sheet" id="main" tabIndex={-1} ref={main}>
              {REDESIGN_ENABLED && heuteControls && controlsInBody && !phone && (
                <div className="page-controls-row" ref={controlsRow}>
                  <HeuteShellHead showPeriod={pathname !== '/'} />
                </div>
              )}
              {REDESIGN_ENABLED && reportHeaderId && controlsInBody && !phone && (
                <div className="page-controls-row" ref={controlsRow}>
                  {headerControls}
                </div>
              )}
              {/* Every page: the offline chip links here, and a refused change needs a decision. */}
              <QueueList />
              {REDESIGN_ENABLED && <HeuteSourceReturn />}
              {routeLoading && <div className="route-progress" aria-hidden="true" />}
              <Outlet />
              {REDESIGN_ENABLED && heuteControls && <HeuteStatusFooter />}
            </main>
          </div>
        </div>
        <TabBar area={area} />
        <PanelHost />
        {/* Announces the new page to screen readers after client-side navigation. */}
        <div className="sr-only" role="status" aria-live="polite">
          {title}
        </div>
      </ToastProvider>
    </MobileSheetContext.Provider>
  );
}
