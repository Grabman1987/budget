import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useIsPhone } from '@budget/ui';
import { ClipboardCheck, PanelLeft, Plus } from 'lucide-react';
import { GlobalSearch } from './global-search';
import { PrivacyButton } from './privacy-button';
import { InboxHeaderLink } from '../inbox/navigation';
import { useInboxCount } from './inbox';
import { PanelLink } from './panel-link';
import { DocumentUploadButton } from '../document-intake/document-upload';
import { MobileProfile } from './mobile-chrome';
import { ASTRA_PREVIEW } from './astra-preview';
import { captureControlsFocus, restoreControlsFocus } from './controls-focus';
import './page-header.css';

/** One shell rail for every main area; optional controls never size the utility slots. */
export function PageHeader({
  title,
  mobileTitle,
  showProfile = false,
  mobileHeading = false,
  desktopHeading = false,
  controls,
  controlsOverflow = false,
  collapsed,
  onToggle,
  onSearchChange,
  onControlsPlacement,
}: {
  title: string;
  mobileTitle?: string | undefined;
  showProfile?: boolean;
  mobileHeading?: boolean;
  /** The title is the page's only h1 on desktop (areas without their own page heading). */
  desktopHeading?: boolean;
  controls?: ReactNode;
  /** The controls open a menu below themselves; the slot must not clip it. */
  controlsOverflow?: boolean;
  collapsed: boolean;
  onToggle: () => void;
  onSearchChange: (open: boolean) => void;
  /** Reports `body` when the page controls do not fit the header and must render in the page body. */
  onControlsPlacement?: (place: 'header' | 'body') => void;
}) {
  const phone = useIsPhone();
  const slot = useRef<HTMLDivElement>(null);
  const need = useRef(0);
  const [fits, setFits] = useState(true);
  const fitsRef = useRef(true);
  useEffect(() => {
    fitsRef.current = fits;
  }, [fits]);
  const hasControls = controls !== undefined && controls !== null;
  // Controls are never clipped: when the slot is too narrow they move to the page body.
  useLayoutEffect(() => {
    const el = slot.current;
    if (!el || !hasControls || phone) return;
    const check = () => {
      if (fits) {
        if (el.scrollWidth > el.clientWidth + 1) {
          need.current = el.scrollWidth;
          captureControlsFocus();
          setFits(false);
        }
      } else if (el.clientWidth >= need.current) {
        captureControlsFocus();
        setFits(true);
      }
    };
    check();
    if (typeof ResizeObserver === 'undefined') return;
    // The slot clips its content, so the content itself must be watched as well: a longer month
    // name changes its natural width without changing the slot.
    const observer = new ResizeObserver(check);
    const watch = () => {
      observer.observe(el);
      el.querySelectorAll('*').forEach((node) => observer.observe(node));
    };
    watch();
    const mutations =
      typeof MutationObserver === 'undefined'
        ? undefined
        : new MutationObserver(() => {
            watch();
            check();
          });
    mutations?.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      mutations?.disconnect();
    };
  }, [fits, hasControls, phone]);
  // Web fonts change the natural control width after the first measurement; retry once.
  useEffect(() => {
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live && !fitsRef.current) setFits(true);
    });
    return () => {
      live = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (fits) restoreControlsFocus(slot.current);
  }, [fits]);
  const placement = hasControls && !phone && !fits ? 'body' : 'header';
  useLayoutEffect(() => onControlsPlacement?.(placement), [placement, onControlsPlacement]);
  const inbox = useInboxCount();
  const waiting = ASTRA_PREVIEW && inbox.count !== undefined && inbox.count > 0;
  const detailTitle = phone && mobileTitle && mobileTitle !== title ? mobileTitle : undefined;
  const Title = (phone ? mobileHeading && !detailTitle : desktopHeading) ? 'h1' : 'p';
  const DetailTitle = mobileHeading ? 'h1' : 'p';
  return (
    <header className={`page-header ${phone ? 'm-head' : 'topbar'}`}>
      <div className="page-header-row">
        {!phone && (
          <button
            type="button"
            className="icon-btn page-header-sidebar"
            onClick={onToggle}
            aria-label={collapsed ? 'Seitenleiste ausklappen' : 'Seitenleiste einklappen'}
            aria-expanded={!collapsed}
            aria-controls="sidebar"
          >
            <PanelLeft size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
        <Title className={`page-header-title${detailTitle ? '' : ' m-title-text'}`}>{title}</Title>
        <div className={`page-header-controls${controlsOverflow ? ' has-menu' : ''}`} ref={slot}>
          {!phone && fits && controls}
        </div>
        <div className="page-header-search">
          <GlobalSearch mobile={phone} compactLabel onOpenChange={onSearchChange} />
        </div>
        {!phone && (
          <div className="page-header-upload">
            <DocumentUploadButton compact label="Neues Dokument hochladen" />
          </div>
        )}
        <div className="page-header-actions topbar-actions">
          <PrivacyButton />
          <InboxHeaderLink
            className={`review-pill${inbox.warning ? ' is-warning' : ''}${waiting ? ' has-work' : ''}`}
            aria-label={
              waiting
                ? 'Prüfen, offene Einträge'
                : ASTRA_PREVIEW && inbox.count === 0
                  ? 'Prüfen'
                  : inbox.label
            }
            title={inbox.warning ?? undefined}
            aria-description={inbox.warning ?? undefined}
          >
            {!phone && <span className="page-header-review-label">Prüfen</span>}
            {!ASTRA_PREVIEW && inbox.count !== undefined && inbox.count > 0 && (
              <span>{phone ? inbox.count : ` · ${inbox.count}`}</span>
            )}
            {!ASTRA_PREVIEW && inbox.count === undefined && (
              <span className="page-header-review-fallback" aria-hidden="true">
                …
              </span>
            )}
            {(ASTRA_PREVIEW || inbox.count === 0) && (
              <ClipboardCheck
                className="page-header-review-icon"
                size={16}
                strokeWidth={1.75}
                aria-hidden="true"
              />
            )}
          </InboxHeaderLink>
          {/* Phone: the floating + is the only capture entry (owner decision 13.11.2026). */}
          {!phone && (
            <PanelLink
              className="btn btn-primary page-header-booking"
              panel="buchung"
              aria-label="Buchung"
              aria-keyshortcuts="n"
              title="Buchung erfassen (N)"
            >
              <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
              <span>Buchung</span>
            </PanelLink>
          )}
        </div>
        {phone && showProfile && (
          <div className="page-header-profile">
            <MobileProfile privacy={false} />
          </div>
        )}
      </div>
      {detailTitle && (
        <DetailTitle className="page-header-detail-title m-title-text">{detailTitle}</DetailTitle>
      )}
    </header>
  );
}
