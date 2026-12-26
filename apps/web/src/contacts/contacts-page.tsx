import { budgetQuery } from '../budget/budget-api';
import { SettingsFormDialog } from '../pages/settings-form-dialog';
import {
  useAmountPrivacy,
  AmountInput,
  Button,
  Field,
  maskMoneyText,
  Segmented,
  Select,
  TextInput,
  useToast,
} from '@budget/ui';
import {
  allocateContactReceipt,
  allocateContactReceiptWithPrepayment,
  cents,
  PREPAYMENT_MONTH,
  formatDecimal,
  parseAmount,
  suggestContactAllocation,
  todayInVienna,
  type AllocationReason,
  type ContactAllocation,
  type ContactMovement,
  type ContactCredit,
  type OpenContactOutlay,
} from '@budget/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useBlocker, useLocation, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { ASTRA_PREVIEW } from '../shell/astra-preview';
import { KontenFrame } from '../ledger/konten-frame';
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Info, Pencil } from 'lucide-react';
import { request } from '../api/http';
import { AccountOptions } from '../ledger/account-options';
import { undoGroup } from '../ledger/api';
import { eur, longDay } from '../ledger/format';
import { errorText } from '../ledger/labels';
import { accountsQuery, lookupsQuery, LEDGER_KEY } from '../ledger/queries';
import type { ListedBooking } from '../ledger/types';
import { EmptyNote, ErrorNote, LoadingNote } from '../ledger/states';
import { PAGES } from '../nav/pages';
import { PageFrame } from '../pages/placeholder-page';
import { AppLink } from '../shell/app-link';
import { BackButton } from '../shell/back-button';
import { contactBalanceLine, contactBalanceWords, contactSignLegend } from './contact-balance';
import { ContactActionsMenu } from './contact-menu';
import { ContactOpenSince } from './contact-open-since';
import { ContactSettle } from './contact-settle';
import { ContactAdvanceReport } from './contact-advance-report';
import { allocationReasonText, settledSplitIds } from './contact-statement-rows';
import { exportItems } from './contact-export';
import { ContactMerchantGroups, ContactSummary } from './contact-summary';
import {
  ContactBookingSource,
  ContactMovementTable,
  noteOf,
  prepaymentLabel,
  recipient,
  type ContactSourceOpening,
} from './contact-movement-table';
import './contacts.css';
import '../ledger/ledger.css';
interface ContactRow {
  id: string;
  name: string;
  balanceCents: number;
  creditCents: number;
  /** The stored settlement of this contact contradicts its bookings (#1174). */
  allocationNeedsReview?: boolean;
}
interface ContactReviewTotals {
  reviewCount?: number;
  reviewBalanceCents?: number;
}
export function contactReviewNote(totals: ContactReviewTotals | undefined): string | null {
  const count = totals?.reviewCount ?? 0;
  if (!count) return null;
  return `${count} ${count === 1 ? 'Kontakt' : 'Kontakte'} mit unklarer Verrechnung · Saldo ${eur(
    totals?.reviewBalanceCents ?? 0,
  )} nicht in den Summen enthalten`;
}
export interface Statement {
  contact: { id: string; name: string };
  asOf: string;
  balanceCents: number;
  creditCents: number;
  credits?: ContactCredit[];
  creditChoices?: (ContactCredit & {
    availableCents: number;
    automaticallyUsedCents: number;
  })[];
  movements: ContactMovement[];
  outlays: OpenContactOutlay[];
  receipts: {
    receiptSplitId: string;
    allocations: ContactAllocation[];
    creditCents: number;
    recorded: boolean;
    allocatable?: boolean;
  }[];
  creditUses?: { receiptSplitId: string; outlaySplitId: string; amountCents: number }[];
  closedThroughSplitId: string | null;
}
const META = PAGES.find((p) => p.path === '/konten/kontakte')!;

function ContactsFrame({ children }: { children: ReactNode }) {
  return ASTRA_PREVIEW ? (
    <KontenFrame meta={META} view="contacts" phoneTitle="Kontakte">
      {children}
    </KontenFrame>
  ) : (
    <PageFrame meta={META}>{children}</PageFrame>
  );
}
const contactUrl = (id: string) => `/api/contacts/${encodeURIComponent(id)}`;
const decimal = (value: number) => formatDecimal(cents(value));

export function useContactWrite() {
  const qc = useQueryClient();
  const toast = useToast();
  const refresh = () => qc.invalidateQueries();
  const failed = (error: unknown) => toast.show({ message: errorText(error) });
  const undo = (groupId: string) =>
    void undoGroup(groupId).then(async (result) => {
      await refresh();
      toast.show({
        message: 'Rückgängig gemacht.',
        actionLabel: 'Wiederholen',
        onAction: () => void undoGroup(result.groupId).then(refresh, failed),
      });
    }, failed);
  return async (run: () => Promise<{ groupId: string }>, message: string) => {
    // A previous Undo must not remain actionable while a newer write or its reads are pending.
    toast.dismiss();
    try {
      const result = await run();
      // #1201: the dialog closes on the write response. Reads refresh in the background and the
      // Undo toast appears once they are in, so Undo is never offered over stale lists.
      void refresh()
        .catch(() => undefined)
        .then(() =>
          toast.show({ message, actionLabel: 'Rückgängig', onAction: () => undo(result.groupId) }),
        );
      return true;
    } catch (error) {
      failed(error);
      return false;
    }
  };
}

export function ContactsPage() {
  useAmountPrivacy();
  const location = useLocation();
  const historyParam = new URLSearchParams(location.searchStr).get('verlauf');
  const history = historyParam === '1' || historyParam === '"1"';
  const search = useSearch({ strict: false }) as { kontakt?: string };
  const navigate = useNavigate();
  const setHistory = (visible: boolean) =>
    void navigate({
      to: '/konten/kontakte',
      search: { verlauf: visible ? 1 : undefined } as never,
      replace: true,
    });
  useEffect(() => {
    if (search.kontakt)
      void navigate({
        to: '/konten/kontakte/$id',
        params: { id: search.kontakt },
        search: { verlauf: history ? 1 : undefined },
        replace: true,
      });
  }, [search.kontakt, history, navigate]);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [writeOff, setWriteOff] = useState<ContactRow | null>(null);
  const contacts = useQuery({
    queryKey: [...LEDGER_KEY, 'contacts', history],
    queryFn: () =>
      request<{ contacts: ContactRow[]; totals?: ContactReviewTotals }>(
        'GET',
        `/api/contacts?history=${history ? '1' : '0'}`,
      ),
  });
  const currentWriteOff = contacts.data?.contacts.find((contact) => contact.id === writeOff?.id);
  return (
    <ContactsFrame>
      <div className="contacts-page">
        <div className="ptoolbar">
          <Segmented
            label="Kontakte anzeigen"
            options={[
              { value: 'open', label: 'Offen' },
              { value: 'all', label: 'Alle', description: 'Auch ausgeglichene Kontakte' },
            ]}
            value={history ? 'all' : 'open'}
            onChange={(value) => setHistory(value === 'all')}
          />
          <span className="spacer" />
          <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
            Neuer Kontakt
          </Button>
        </div>
        {(contacts.isPending || contacts.isFetching) && <LoadingNote what="Kontakte" />}
        {contacts.isError && (
          <ErrorNote
            what="Kontakte"
            error={contacts.error}
            onRetry={() => void contacts.refetch()}
          />
        )}
        {contacts.data && !contacts.isFetching && contactReviewNote(contacts.data.totals) && (
          <p className="contact-review-note" role="status">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() =>
                document
                  .getElementById('contact-review-first')
                  ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
              }
            >
              {maskMoneyText(contactReviewNote(contacts.data.totals) ?? '')}
            </button>
          </p>
        )}
        {contacts.data &&
          !contacts.isFetching &&
          !contacts.isError &&
          (contacts.data.contacts.length === 0 ? (
            <EmptyNote>
              Keine offenen Kontaktbeträge. Ausgeglichene Kontakte bleiben mit ihrem Verlauf
              erhalten.
            </EmptyNote>
          ) : (
            <div className="contacts-card">
              <table className="contacts-table">
                <caption className="sr-only">Kontaktübersicht</caption>
                <thead>
                  <tr>
                    <th scope="col">Kontakt</th>
                    <th scope="col" className="num">
                      Saldo
                    </th>
                    <th scope="col">
                      <span className="sr-only">Aktionen</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {contacts.data.contacts.map((c, index, all) => {
                    const balance = contactBalanceWords(c.balanceCents);
                    const firstReview =
                      !!c.allocationNeedsReview &&
                      all.findIndex((other) => other.allocationNeedsReview) === index;
                    return (
                      <tr key={c.id} id={firstReview ? 'contact-review-first' : undefined}>
                        <td>
                          <div className="contact-name-cell">
                            <AppLink
                              className="btn btn-ghost"
                              to={`/konten/kontakte/${encodeURIComponent(c.id)}`}
                              search={history ? { verlauf: 1 } : {}}
                            >
                              {c.name}
                            </AppLink>
                            <ContactRename contact={c} onOpen={() => setRenaming(c)} />
                            {c.allocationNeedsReview && (
                              <AppLink
                                className="contact-review-hint"
                                to={`/konten/kontakte/${encodeURIComponent(c.id)}`}
                                search={history ? { verlauf: 1 } : {}}
                              >
                                Verrechnung prüfen
                              </AppLink>
                            )}
                          </div>
                        </td>
                        <td className="num">
                          <AppLink
                            className={`contact-balance-link is-${balance.tone}`}
                            aria-label={maskMoneyText(
                              `${contactBalanceLine(c.balanceCents)}, Saldo ${c.name}`,
                            )}
                            to={`/konten/kontakte/${encodeURIComponent(c.id)}`}
                            search={history ? { verlauf: 1 } : {}}
                          >
                            {contactBalanceLine(c.balanceCents)}
                          </AppLink>
                        </td>
                        <td className="contacts-actions-cell">
                          {c.balanceCents !== 0 && (
                            <ContactActionsMenu name={c.name} onSettle={() => setWriteOff(c)} />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}
        <SettingsFormDialog
          open={creating}
          onClose={() => setCreating(false)}
          title="Neuer Kontakt"
        >
          {creating && (
            <NewContact
              onClose={() => setCreating(false)}
              onDone={() => {
                setCreating(false);
                setHistory(true);
              }}
            />
          )}
        </SettingsFormDialog>
        {writeOff && (
          <ContactWriteOffDialog
            contact={currentWriteOff ?? writeOff}
            ready={!contacts.isFetching && !contacts.isError && !!currentWriteOff}
            onClose={() => setWriteOff(null)}
          />
        )}
        <ContactRenameDialog contact={renaming} onClose={() => setRenaming(null)} />
      </div>
    </ContactsFrame>
  );
}

function ContactRename({
  contact,
  onOpen,
}: {
  contact: { id: string; name: string };
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className="icon-btn contact-rename"
      aria-label={`${contact.name} umbenennen`}
      onClick={onOpen}
    >
      <Pencil size={16} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}

export function ContactRenameDialog({
  contact,
  onClose,
}: {
  contact: { id: string; name: string } | null;
  onClose: () => void;
}) {
  return (
    <SettingsFormDialog open={contact !== null} onClose={onClose} title="Kontakt umbenennen">
      {contact && <NewContact contact={contact} onClose={onClose} onDone={onClose} />}
    </SettingsFormDialog>
  );
}

export function NewContact({
  onDone,
  onClose,
  contact,
}: {
  onDone: () => void;
  onClose: () => void;
  contact?: { id: string; name: string };
}) {
  useAmountPrivacy();
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => nameInput.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  const [name, setName] = useState(contact?.name ?? '');
  const [busy, setBusy] = useState(false);
  const write = useContactWrite();
  return (
    <form
      className="bkform"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || !name.trim() || (contact && name.trim() === contact.name)) return;
        setBusy(true);
        void write(
          () =>
            request(
              contact ? 'PATCH' : 'POST',
              contact ? contactUrl(contact.id) : '/api/contacts',
              { name: name.trim() },
            ),
          contact ? 'Kontakt umbenannt.' : 'Kontakt angelegt.',
        ).then((ok) => {
          setBusy(false);
          if (ok) onDone();
        });
      }}
    >
      <div className="bk-head">
        <h2 className="bk-kind-fixed">{contact ? 'Kontakt umbenennen' : 'Neuer Kontakt'}</h2>
        <button type="button" className="icon-btn" aria-label="Schließen" onClick={onClose}>
          ×
          <span className="control-label" aria-hidden="true">
            Schließen
          </span>
        </button>
      </div>
      <div className="bk-body contacts-form">
        <Field label="Name">
          {({ id }) => (
            <TextInput
              id={id}
              ref={nameInput}
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={200}
              required
            />
          )}
        </Field>
      </div>
      <div className="bk-foot">
        <Button variant="ghost" onClick={onClose}>
          Abbrechen
        </Button>
        <Button
          variant="primary"
          type="submit"
          disabled={busy || !name.trim() || (!!contact && name.trim() === contact.name)}
        >
          {contact ? 'Speichern' : 'Kontakt anlegen'}
        </Button>
      </div>
    </form>
  );
}

export function ContactStatementPage() {
  useAmountPrivacy();
  const { id } = useParams({ strict: false }) as { id: string };
  const { verlauf } = useSearch({ strict: false }) as { verlauf?: number };
  const context = verlauf === 1 ? { verlauf } : {};
  // Stichtag: null = today (no parameter, the plain statement).
  const [stichtag, setStichtag] = useState<string | null>(null);
  const [stichtagUsed, setStichtagUsed] = useState(false);
  const statement = useQuery({
    queryKey: stichtag ? [...LEDGER_KEY, 'contact', id, stichtag] : [...LEDGER_KEY, 'contact', id],
    enabled: !!id,
    queryFn: () =>
      request<Statement>(
        'GET',
        stichtag ? `${contactUrl(id)}?asOf=${encodeURIComponent(stichtag)}` : contactUrl(id),
      ),
  });
  return (
    <ContactsFrame>
      <section className="contacts-page contacts-statement card" aria-label="Kontaktkontoauszug">
        <nav aria-label="Brotkrumen">
          <BackButton to="/konten/kontakte" search={context} label="Zurück zu Kontakte" />
        </nav>
        {/* Outside the statement body, so it stays mounted (and focused) while the statement reloads. */}
        <label className="contacts-asof">
          Stand am
          <input
            className="input"
            type="date"
            value={stichtag ?? todayInVienna()}
            onChange={(event) => {
              if (/^\d{4}-\d{2}-\d{2}$/.test(event.target.value)) {
                setStichtagUsed(true);
                setStichtag(event.target.value === todayInVienna() ? null : event.target.value);
              }
            }}
          />
        </label>
        {(statement.isPending || statement.isFetching) && <LoadingNote what="Kontoblatt" />}
        {statement.isError && (
          <ErrorNote
            what="Kontoblatt"
            error={statement.error}
            onRetry={() => void statement.refetch()}
          />
        )}
        {/* A read refresh hides statement figures, but must not discard an open editor/draft. */}
        {statement.data && (
          <ContactBody
            key={id}
            statement={statement.data}
            ready={!statement.isFetching && !statement.isError}
            focusHeading={!stichtagUsed}
          />
        )}
      </section>
    </ContactsFrame>
  );
}

/** First month after the given day's month (`YYYY-MM`), the default month of a prepayment. */
function nextMonth(day: string) {
  const [year, month] = day.split('-').map(Number) as [number, number];
  return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
}

const SHOW_SETTLED_KEY = 'contacts.showSettled';
/** Per-viewer toggle; storage may be unavailable, then it only lasts for the visit. */
function useShowSettled() {
  const [show, setShow] = useState(() => {
    try {
      return localStorage.getItem(SHOW_SETTLED_KEY) === '1';
    } catch {
      return false;
    }
  });
  return [
    show,
    (next: boolean) => {
      setShow(next);
      try {
        localStorage.setItem(SHOW_SETTLED_KEY, next ? '1' : '0');
      } catch {
        // Remembering is a convenience only.
      }
    },
  ] as const;
}

const VIEW_KEY = 'contacts.view';
type ContactView = 'chronological' | 'merchant';
/** Per-viewer view choice; storage may be unavailable, then it only lasts for the visit. */
function useContactView() {
  const [view, setView] = useState<ContactView>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === 'merchant' ? 'merchant' : 'chronological';
    } catch {
      return 'chronological';
    }
  });
  return [
    view,
    (next: ContactView) => {
      setView(next);
      try {
        localStorage.setItem(VIEW_KEY, next);
      } catch {
        // Remembering is a convenience only.
      }
    },
  ] as const;
}

export function ContactBody({
  statement,
  ready,
  reportReader = false,
  focusHeading = true,
}: {
  statement: Statement;
  ready: boolean;
  reportReader?: boolean;
  /** False after the Stichtag input was used: the body remounts on reload and must not steal focus. */
  focusHeading?: boolean;
}) {
  useAmountPrivacy();
  const heading = useRef<HTMLHeadingElement>(null);
  const readerRoot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!reportReader && focusHeading) heading.current?.focus({ preventScroll: true });
    // Only on mount / contact change; `focusHeading` is read as of that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statement.contact.id, reportReader]);
  const settleWrite = useContactWrite();
  const [receipt, setReceipt] = useState(false);
  const [writeOff, setWriteOff] = useState(false);
  const [info, setInfo] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const noteId = useId();
  const [sourceOpening, setSourceOpening] = useState<ContactSourceOpening | null>(null);
  const [giftOutlay, setGiftOutlay] = useState<OpenContactOutlay | null>(null);
  const [allocationReceipt, setAllocationReceipt] = useState<string | null>(null);
  // #1445: each click is a new request (seq), so the same row can open the credit dialog again.
  const [creditFor, setCreditFor] = useState<{ id: string; seq: number } | null>(null);
  const requestCredit = (id: string) => setCreditFor((r) => ({ id, seq: (r?.seq ?? 0) + 1 }));
  const sourceGeneration = useRef(0);
  const openSource = (movement: ContactMovement) =>
    setSourceOpening({ movement, generation: ++sourceGeneration.current });
  const balance = contactBalanceWords(statement.balanceCents);
  const currentMonth = statement.asOf.slice(0, 7);
  const monthTitle = `Zahlungen im ${new Intl.DateTimeFormat('de-AT', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${currentMonth}-01T00:00:00Z`))}`;
  const closureIndex = statement.movements.findIndex(
    (movement) => movement.splitId === statement.closedThroughSplitId,
  );
  const closingMovement = closureIndex >= 0 ? statement.movements[closureIndex]! : null;
  // Settled pairs are hidden by default (display only: balances and totals use the full statement).
  const [showSettled, setShowSettled] = useShowSettled();
  const settledIds = useMemo(() => settledSplitIds(statement), [statement]);
  const [view, setView] = useContactView();
  const showMerchants = !reportReader && view === 'merchant';
  const hideSettled = !reportReader && !showSettled;
  const isHidden = (movement: ContactMovement) => hideSettled && settledIds.has(movement.splitId);
  const settledCount = reportReader
    ? 0
    : statement.movements.filter((movement) => settledIds.has(movement.splitId)).length;
  const allCurrentMonthMovements = statement.movements.filter(
    (movement) => movement.date.slice(0, 7) === currentMonth,
  );
  const currentMonthMovements = allCurrentMonthMovements.filter((movement) => !isHidden(movement));
  const archived =
    closureIndex < 0
      ? []
      : statement.movements
          .slice(0, closureIndex + 1)
          .filter((movement) => movement.date.slice(0, 7) !== currentMonth && !isHidden(movement));
  const postClosure = statement.movements
    .slice(closureIndex + 1)
    .filter((movement) => movement.date.slice(0, 7) !== currentMonth && !isHidden(movement));
  const openOlderOutlays = statement.outlays.filter(
    (outlay) => outlay.remainingCents > 0 && outlay.date.slice(0, 7) !== currentMonth,
  );
  const openOlderIds = new Set(openOlderOutlays.map((outlay) => outlay.splitId));
  const visibleHistory = (closureIndex < 0 ? statement.movements : postClosure).filter(
    (movement) =>
      movement.date.slice(0, 7) !== currentMonth &&
      !openOlderIds.has(movement.splitId) &&
      !isHidden(movement),
  );
  const items = exportItems(
    statement,
    (movement) => ({
      label: prepaymentLabel(movement) ?? recipient(movement, statement.contact.name),
      note: noteOf(movement),
    }),
    hideSettled ? settledIds : new Set(),
  );
  return (
    <div className="contacts-form" ref={readerRoot}>
      {!reportReader && (
        <div className="contacts-title">
          <h2 ref={heading} tabIndex={-1}>
            {statement.contact.name}
          </h2>
          <ContactRename contact={statement.contact} onOpen={() => setRenaming(true)} />
        </div>
      )}
      {ready && !reportReader && (
        <>
          <p className={`contacts-balance is-${balance.tone}`}>
            <span className="contacts-balance-words">{balance.words}</span>{' '}
            <span className="contacts-balance-amount">{balance.amount}</span>
          </p>
          <p className="contacts-sign-legend">
            {contactSignLegend(maskMoneyText(statement.contact.name))}
          </p>
          <div className="contacts-actions">
            <Button variant="primary" onClick={() => setReceipt((r) => !r)}>
              {receipt ? 'Rückzahlung schließen' : 'Rückzahlung buchen'}
            </Button>
            {statement.balanceCents !== 0 && (
              <ContactActionsMenu
                name={statement.contact.name}
                onSettle={() => setWriteOff(true)}
              />
            )}
            <ContactOpenSince contactId={statement.contact.id} asOf={statement.asOf} />
            <button
              type="button"
              className="icon-btn contact-info"
              aria-expanded={info}
              aria-controls={noteId}
              aria-label="Erläuterung zu Rückzahlung und Ausgleich"
              onClick={() => setInfo((open) => !open)}
            >
              <Info size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
          {info && (
            <p id={noteId} className="contacts-note">
              Auslagen und Rückzahlungen bewegen Geld. Ein Ausgleich übernimmt Guthaben ins Budget
              oder erlässt eine Forderung als Ausgabe, ohne Geldbewegung.
            </p>
          )}
        </>
      )}
      {ready && !reportReader && statement.asOf === todayInVienna() && (
        <ContactSettle statement={statement} write={settleWrite} />
      )}
      {ready && !reportReader && (
        <ContactAdvanceReport contactId={statement.contact.id} asOf={statement.asOf} />
      )}
      {ready && !!(statement.creditChoices ?? statement.credits)?.length && (
        <ContactCredits statement={statement} requested={creditFor} />
      )}
      {allocationReceipt && (
        <ContactAllocationDialog
          contactId={statement.contact.id}
          receiptSplitId={allocationReceipt}
          ready={ready}
          onClose={() => setAllocationReceipt(null)}
        />
      )}
      {receipt && (
        <ReceiptForm statement={statement} ready={ready} onDone={() => setReceipt(false)} />
      )}
      {writeOff && (
        <ContactWriteOffDialog
          contact={{ ...statement.contact, balanceCents: statement.balanceCents }}
          ready={ready}
          onClose={() => setWriteOff(false)}
        />
      )}
      {giftOutlay && (
        <ContactGiftDialog
          statement={statement}
          outlay={giftOutlay}
          ready={ready}
          onClose={() => setGiftOutlay(null)}
          onOpenSource={() => {
            openSource(giftOutlay);
            setGiftOutlay(null);
          }}
        />
      )}
      {ready && (
        <>
          {!reportReader && (
            <div className="contacts-view-tools">
              <Segmented
                label="Ansicht"
                options={[
                  { value: 'chronological', label: 'Chronologisch' },
                  { value: 'merchant', label: 'Nach Händler' },
                ]}
                value={view}
                onChange={setView}
              />
            </div>
          )}
          {settledCount > 0 && (
            <Button
              variant="ghost"
              className="contacts-show-settled"
              aria-pressed={showSettled}
              onClick={() => setShowSettled(!showSettled)}
            >
              {showSettled ? 'Erledigte ausblenden' : 'Erledigte zeigen'}
            </Button>
          )}
          {showMerchants ? (
            <ContactMerchantGroups items={items} />
          ) : (
            <>
              {currentMonthMovements.length === 0 ? (
                <>
                  <h3>{monthTitle}</h3>
                  <p>
                    {allCurrentMonthMovements.length > 0
                      ? 'Alle Buchungen dieses Monats sind erledigt.'
                      : 'In diesem Monat gibt es noch keine Kontaktbuchungen.'}
                  </p>
                </>
              ) : (
                <ContactMovementTable
                  statement={statement}
                  movements={currentMonthMovements}
                  title={monthTitle}
                  caption="Kontaktbuchungen im aktuellen Monat"
                  carry
                  {...(visibleHistory.length === 0
                    ? { opening: { closing: closingMovement } }
                    : {})}
                  onOpen={openSource}
                  onAllocate={setAllocationReceipt}
                  onCredit={requestCredit}
                  onGift={reportReader ? undefined : setGiftOutlay}
                />
              )}
              {openOlderOutlays.length > 0 && (
                <section aria-labelledby="contacts-open-older">
                  <ContactMovementTable
                    statement={statement}
                    movements={openOlderOutlays}
                    title="Offene ältere Auslagen"
                    headingId="contacts-open-older"
                    caption="Noch offene Auslagen aus früheren Monaten"
                    onOpen={openSource}
                    onAllocate={setAllocationReceipt}
                    onCredit={requestCredit}
                    onGift={reportReader ? undefined : setGiftOutlay}
                  />
                </section>
              )}
              {visibleHistory.length === 0 ? (
                <>
                  <h3>Verlauf</h3>
                  <p>Noch keine ältere oder spätere Kontaktbewegung.</p>
                </>
              ) : (
                <ContactMovementTable
                  statement={statement}
                  movements={visibleHistory}
                  title="Verlauf außerhalb des aktuellen Monats"
                  heading="Verlauf"
                  caption="Kontaktbuchungen außerhalb des aktuellen Monats"
                  carry
                  opening={{ closing: closingMovement }}
                  onOpen={openSource}
                  onAllocate={setAllocationReceipt}
                  onCredit={requestCredit}
                  onGift={reportReader ? undefined : setGiftOutlay}
                />
              )}
              {archived.length > 0 && (
                <details className="contacts-closed-history">
                  <summary>
                    Abgeschlossene Historie bis zum Ausgleich anzeigen ({archived.length} Buchungen)
                  </summary>
                  <ContactMovementTable
                    statement={statement}
                    movements={archived}
                    title="Abgeschlossene Historie bis zum Ausgleich"
                    heading={false}
                    caption="Abgeschlossene Kontaktbuchungen bis zum Ausgleich"
                    carry
                    onOpen={openSource}
                    onAllocate={setAllocationReceipt}
                    onCredit={requestCredit}
                    onGift={reportReader ? undefined : setGiftOutlay}
                  />
                </details>
              )}
            </>
          )}
          {!reportReader && <ContactSummary statement={statement} items={items} />}
        </>
      )}
      <ContactRenameDialog
        contact={renaming ? statement.contact : null}
        onClose={() => setRenaming(false)}
      />
      <ContactBookingSource
        opening={sourceOpening}
        onClose={() => {
          const split = sourceOpening?.movement.splitId;
          setSourceOpening(null);
          if (reportReader && split)
            requestAnimationFrame(() => {
              const replacement = [
                ...(readerRoot.current?.querySelectorAll<HTMLButtonElement>(
                  '[data-contact-source]',
                ) ?? []),
              ].find((element) => element.dataset['contactSource'] === split);
              (
                replacement ??
                readerRoot.current?.closest('details')?.querySelector<HTMLElement>('summary')
              )?.focus({ preventScroll: true });
            });
        }}
      />
    </div>
  );
}

function ContactForgivenessGuard({ dirty, busy }: { dirty: boolean; busy: boolean }) {
  useBlocker({
    shouldBlockFn: () => busy || (dirty && !window.confirm('Ungespeicherten Ausgleich verwerfen?')),
    enableBeforeUnload: dirty || busy,
  });
  return null;
}

export function ContactWriteOffDialog({
  contact,
  ready = true,
  forgivenessOnly = false,
  onRecheck,
  onClose,
}: {
  contact: { id: string; name: string; balanceCents: number };
  ready?: boolean;
  forgivenessOnly?: boolean;
  onRecheck?: () => void;
  onClose: () => void;
}) {
  useAmountPrivacy();
  const queryClient = useQueryClient();
  const accounts = useQuery(accountsQuery());
  const lookups = useQuery(lookupsQuery());
  const sourceReady =
    ready && accounts.isSuccess && !accounts.isFetching && lookups.isSuccess && !lookups.isFetching;
  const budgetAccounts =
    accounts.data?.accounts.filter(
      (a) =>
        a.onBudget &&
        a.currency === 'EUR' &&
        a.closedAt === null &&
        ['checking', 'savings', 'cash'].includes(a.type),
    ) ?? [];
  const incomeTypes = lookups.data?.incomeTypes.filter((t) => t.id !== 'income-capital') ?? [];
  const expenses =
    lookups.data?.categories.filter(
      (c) => c.class !== null && !['advance', 'income', 'card_payment'].includes(c.kind),
    ) ?? [];
  const credit = !forgivenessOnly && contact.balanceCents < 0;
  const [amount, setAmount] = useState(decimal(Math.abs(contact.balanceCents)));
  const [dateText, setDateText] = useState(longDay(todayInVienna()));
  const [memo, setMemo] = useState('');
  const [accountId, setAccountId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [incomeTypeId, setIncomeTypeId] = useState('income-other');
  const [busy, setBusy] = useState(false);
  const write = useContactWrite();
  const parsed = parseAmount(amount);
  const amountCents = parsed.ok ? parsed.cents : 0;
  const validAmount = amountCents > 0 && amountCents <= Math.abs(contact.balanceCents);
  const chosenAccount = accountId || budgetAccounts[0]?.id || '';
  const chosenType = incomeTypes.find((t) => t.id === incomeTypeId)?.id ?? '';
  const remaining = contact.balanceCents - Math.sign(contact.balanceCents) * amountCents;
  const date = dateText.replace(/^(\d{2})\.(\d{2})\.(\d{4})$/, '$3-$2-$1');
  const validDate =
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date &&
    date <= todayInVienna();
  const budget = useQuery({
    ...budgetQuery(validDate ? date.slice(0, 7) : todayInVienna().slice(0, 7)),
    enabled: forgivenessOnly && validDate,
  });
  const envelope = forgivenessOnly
    ? budget.data?.summary.envelopes.find((item) => item.categoryId === categoryId)
    : undefined;
  const afterAvailable = envelope ? envelope.availableCents - amountCents : undefined;
  const previewReady =
    !forgivenessOnly ||
    (budget.isSuccess &&
      !budget.isFetching &&
      !budget.isError &&
      Number.isSafeInteger(afterAvailable));
  const category = expenses.find((item) => item.id === categoryId);
  const dirty =
    amount !== decimal(Math.abs(contact.balanceCents)) ||
    !!categoryId ||
    !!memo ||
    !!accountId ||
    dateText !== longDay(todayInVienna());
  const close = () => {
    if (
      busy ||
      (forgivenessOnly && dirty && !window.confirm('Ungespeicherten Ausgleich verwerfen?'))
    )
      return;
    onClose();
  };
  const valid =
    previewReady &&
    (!forgivenessOnly || (contact.balanceCents > 0 && !!category)) &&
    sourceReady &&
    validAmount &&
    chosenAccount &&
    validDate &&
    (credit ? chosenType : categoryId);
  return (
    <SettingsFormDialog
      open
      onClose={onClose}
      title="Kontakt ausgleichen"
      beforeClose={() =>
        !busy &&
        (!forgivenessOnly || !dirty || window.confirm('Ungespeicherten Ausgleich verwerfen?'))
      }
    >
      <form
        className={`bkform contacts-write-off${forgivenessOnly ? ' contact-forgiveness-only' : ''}`}
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid || busy) return;
          setBusy(true);
          void write(
            () =>
              request('POST', `${contactUrl(contact.id)}/write-offs`, {
                accountId: chosenAccount,
                date,
                amountCents,
                memo,
                ...(credit ? { incomeTypeId: chosenType } : { categoryId }),
              }),
            'Kontakt ausgeglichen.',
          ).then((ok) => {
            setBusy(false);
            if (ok) onClose();
            else if (forgivenessOnly) void queryClient.invalidateQueries();
          });
        }}
      >
        {forgivenessOnly && <ContactForgivenessGuard dirty={dirty} busy={busy} />}
        <div className="bk-head">
          <h2 className="bk-kind bk-kind-fixed">Kontakt ausgleichen</h2>
          <Button variant="ghost" onClick={close} disabled={busy} aria-label="Schließen">
            ×
          </Button>
        </div>
        <div className="bk-body contacts-form">
          <p>
            {contact.name}
            {sourceReady
              ? ` · ${credit ? 'Einnahme ins Budget' : 'Ausgabe'}`
              : ' · Kontostand wird geprüft'}
          </p>
          {forgivenessOnly && contact.balanceCents <= 0 && (
            <p role="status">
              Aktuell besteht keine offene Forderung. Ein Ausgleich ist nicht möglich.
            </p>
          )}
          {forgivenessOnly && !ready && onRecheck && (
            <p role="status">
              Der Kontaktsaldo ist derzeit nicht bestätigt. Deine Eingaben bleiben erhalten.{' '}
              <Button variant="ghost" onClick={onRecheck}>
                Saldo erneut prüfen
              </Button>
            </p>
          )}
          <AmountInput label="Betrag" value={amount} onChange={setAmount} />
          {sourceReady && !validAmount && (
            <p role="alert" className="field-error">
              Bitte einen Betrag größer als 0 und höchstens {eur(Math.abs(contact.balanceCents))}{' '}
              eintragen.
            </p>
          )}
          <Field
            label="Datum"
            hint="TT.MM.JJJJ"
            error={!validDate ? 'Bitte ein gültiges Datum bis heute eintragen.' : undefined}
          >
            {({ id, describedBy, invalid }) => (
              <TextInput
                id={id}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                value={dateText}
                placeholder="TT.MM.JJJJ"
                pattern="\d{2}\.\d{2}\.\d{4}"
                required
                onChange={(e) => setDateText(e.target.value)}
              />
            )}
          </Field>
          <Field label="Budgetkonto">
            {({ id }) => (
              <Select
                id={id}
                value={chosenAccount}
                required
                onChange={(e) => setAccountId(e.target.value)}
              >
                <AccountOptions accounts={budgetAccounts} />
              </Select>
            )}
          </Field>
          {credit ? (
            <Field label="Einnahmenart">
              {({ id }) => (
                <Select
                  id={id}
                  value={chosenType}
                  required
                  onChange={(e) => setIncomeTypeId(e.target.value)}
                >
                  {incomeTypes.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ) : (
            <Field label="Kategorie">
              {({ id }) => (
                <Select
                  id={id}
                  value={categoryId}
                  required
                  onChange={(e) => setCategoryId(e.target.value)}
                >
                  <option value="">Kategorie wählen</option>
                  {expenses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <Field label="Notiz">
            {({ id }) => (
              <TextInput
                id={id}
                value={memo}
                maxLength={2000}
                onChange={(e) => setMemo(e.target.value)}
              />
            )}
          </Field>
          {!forgivenessOnly && sourceReady && validAmount && (
            <p aria-live="polite">
              {eur(amountCents)} werden {credit ? 'ins Budget übernommen' : 'als Ausgabe gebucht'};
              der Kontakt steht danach auf {eur(remaining)}. Kein Geld bewegt sich.
            </p>
          )}
          {forgivenessOnly &&
            sourceReady &&
            validAmount &&
            category &&
            previewReady &&
            afterAvailable !== undefined && (
              <div aria-live="polite" className="contact-forgiveness-preview">
                <p>
                  Ausgleich für {contact.name}: {eur(amountCents)} · höchstens{' '}
                  {eur(Math.max(0, contact.balanceCents))}.
                </p>
                <p>
                  Kategorie {category.name}: verfügbar {eur(envelope!.availableCents)} →{' '}
                  {eur(afterAvailable)}. Fehlbetrag danach: {eur(Math.max(0, -afterAvailable))}.
                </p>
                <p>
                  Kontaktschuld danach: {eur(remaining)}. Kontogeld bleibt unverändert. Der Betrag
                  wird vom Auslagenposten in die gewählte Ausgabenkategorie umgebucht.
                </p>
              </div>
            )}
          {forgivenessOnly && budget.isPending && <LoadingNote what="Kategorievorschau" />}
          {forgivenessOnly && budget.isError && (
            <ErrorNote
              what="Kategorievorschau"
              error={budget.error}
              onRetry={() => void budget.refetch()}
            />
          )}
          {accounts.isError && (
            <ErrorNote
              what="Budgetkonten"
              error={accounts.error}
              onRetry={() => void accounts.refetch()}
            />
          )}
          {lookups.isError && (
            <ErrorNote
              what="Kategorien und Einnahmenarten"
              error={lookups.error}
              onRetry={() => void lookups.refetch()}
            />
          )}
          {!ready ||
          accounts.isFetching ||
          lookups.isFetching ||
          accounts.isPending ||
          lookups.isPending ? (
            <LoadingNote what="Ausgleich" />
          ) : (
            !budgetAccounts.length && (
              <p>Für den Ausgleich wird ein offenes EUR-Budgetkonto benötigt.</p>
            )
          )}
        </div>
        <div className="bk-foot">
          <Button variant="ghost" onClick={close} disabled={busy}>
            Abbrechen
          </Button>
          <Button variant="primary" type="submit" disabled={busy || !valid}>
            {forgivenessOnly ? 'Ausgleichen' : 'Ausgleich speichern'}
          </Button>
        </div>
      </form>
    </SettingsFormDialog>
  );
}

function ContactUnlockConfirmation({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled: boolean;
}) {
  return (
    <label className="contact-select-outlay">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      Zuordnung auch bei abgeglichenen Buchungen ändern. Betrag, Datum und Konto bleiben
      unverändert.
    </label>
  );
}

export function ContactGiftDialog({
  statement,
  outlay,
  ready,
  onClose,
  onOpenSource,
}: {
  statement: Statement;
  outlay: OpenContactOutlay;
  ready: boolean;
  onClose: () => void;
  onOpenSource: () => void;
}) {
  useAmountPrivacy();
  const [amount, setAmount] = useState(decimal(outlay.remainingCents));
  const [categoryId, setCategoryId] = useState(outlay.categoryId ?? '');
  const [unlock, setUnlock] = useState(false);
  const [busy, setBusy] = useState(false);
  const write = useContactWrite();
  const source = useQuery({
    queryKey: [...LEDGER_KEY, 'contact-gift-source', outlay.bookingId],
    queryFn: () =>
      request<{ booking: ListedBooking }>(
        'GET',
        `/api/bookings/${encodeURIComponent(outlay.bookingId)}`,
      ),
    gcTime: 0,
  });
  const lookups = useQuery(lookupsQuery());
  const expenses =
    lookups.data?.categories.filter(
      (c) => c.class !== null && !['advance', 'income', 'card_payment'].includes(c.kind),
    ) ?? [];
  const parsed = parseAmount(amount);
  const amountCents = parsed.ok ? parsed.cents : 0;
  const booking = source.data?.booking;
  const blocked = !!booking?.transferId || booking?.splits.some((s) => s.transferId);
  const locked = booking?.status === 'reconciled';
  const valid =
    ready &&
    !!booking &&
    source.isSuccess &&
    !source.isFetching &&
    lookups.isSuccess &&
    !lookups.isFetching &&
    !blocked &&
    (!locked || unlock) &&
    outlay.date <= todayInVienna() &&
    amountCents > 0 &&
    amountCents <= outlay.remainingCents &&
    expenses.some((c) => c.id === categoryId);
  return (
    <SettingsFormDialog
      open
      title="Auslage als Geschenk übernehmen"
      onClose={onClose}
      beforeClose={() => !busy}
    >
      <form
        className="contacts-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid || busy) return;
          setBusy(true);
          void write(
            () =>
              request(
                'POST',
                `${contactUrl(statement.contact.id)}/outlays/${encodeURIComponent(outlay.splitId)}/waive`,
                { amountCents, categoryId, ...(unlock ? { unlock: true } : {}) },
              ),
            'Auslage als eigenes Geschenk übernommen.',
          ).then((ok) => {
            setBusy(false);
            if (ok) onClose();
          });
        }}
      >
        <p>
          {maskMoneyText(outlay.memo?.trim() || 'Auslage')} · {statement.contact.name}
        </p>
        <p>
          Betrag, Datum und Konto der Bankbuchung bleiben gleich. Der gewählte offene Kontaktanteil
          entfällt als Forderung. Die Ausgabe bleibt in ihrer Kategorie.
        </p>
        {locked && (
          <ContactUnlockConfirmation checked={unlock} onChange={setUnlock} disabled={busy} />
        )}
        {blocked && (
          <Button variant="ghost" onClick={onOpenSource}>
            Ursprungsbuchung öffnen
          </Button>
        )}
        <AmountInput label="Geschenkbetrag" value={amount} onChange={setAmount} />
        <Field label="Eigene Geschenkkategorie">
          {({ id }) => (
            <Select
              id={id}
              value={categoryId}
              disabled={!!outlay.categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              required
            >
              <option value="">Kategorie wählen</option>
              {expenses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {source.isPending && <LoadingNote what="Ursprungsbuchung" />}
        {source.isError && (
          <ErrorNote
            what="Ursprungsbuchung"
            error={source.error}
            onRetry={() => void source.refetch()}
          />
        )}
        {lookups.isError && (
          <ErrorNote
            what="Geschenkkategorie"
            error={lookups.error}
            onRetry={() => void lookups.refetch()}
          />
        )}
        <div className="contacts-actions">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Abbrechen
          </Button>
          <Button variant="primary" type="submit" disabled={!valid || busy}>
            Als Geschenk übernehmen
          </Button>
        </div>
      </form>
    </SettingsFormDialog>
  );
}

interface RepaymentAllocation {
  receiptSplitId: string;
  amountCents: number;
  retainedCreditCents?: number;
  requiresAdoption?: boolean;
  /** False: the shown allocation is only the automatic default, so a proposal may replace it. */
  recorded?: boolean;
  date?: string;
  note?: string | null;
  locked?: boolean;
  allocations: ContactAllocation[];
  outlays: OpenContactOutlay[];
}

function ContactAllocationDialog({
  contactId,
  receiptSplitId,
  ready,
  onClose,
}: {
  contactId: string;
  receiptSplitId: string;
  ready: boolean;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [unlock, setUnlock] = useState(false);
  const write = useContactWrite();
  const url = `${contactUrl(contactId)}/settlements/${encodeURIComponent(receiptSplitId)}/allocations`;
  const preview = useQuery({
    queryKey: [...LEDGER_KEY, 'contact-allocation', contactId, receiptSplitId],
    queryFn: () => request<RepaymentAllocation>('GET', url),
    gcTime: 0,
  });
  const sourceReady = ready && preview.isSuccess && !preview.isFetching;
  const open = preview.data?.outlays ?? [];
  const lockConfirmed = !preview.data?.locked || unlock;
  const canSave = sourceReady && lockConfirmed && !preview.data?.requiresAdoption;
  // Proposal only: it pre-fills an automatic default, never overrides a stored allocation.
  const suggestion = preview.data
    ? suggestContactAllocation(open, {
        date: preview.data.date ?? '',
        amountCents: preview.data.amountCents,
        note: preview.data.note,
      })
    : undefined;
  const suggested = (plan: { allocations: ContactAllocation[] } | undefined) =>
    Object.fromEntries(
      open.map((outlay) => [
        outlay.splitId,
        decimal(
          plan?.allocations.find((a) => a.outlaySplitId === outlay.splitId)?.amountCents ?? 0,
        ),
      ]),
    );
  const reasons = new Map(suggestion?.allocations.map((a) => [a.outlaySplitId, a.reason]));
  const values =
    chosen ??
    (preview.data?.recorded === false
      ? suggested(suggestion)
      : Object.fromEntries(
          open.map((outlay) => [
            outlay.splitId,
            decimal(
              preview.data?.allocations.find((a) => a.outlaySplitId === outlay.splitId)
                ?.amountCents ?? 0,
            ),
          ]),
        ));
  let allocations: ContactAllocation[] = [];
  let allocationError = '';
  let creditCents = 0;
  try {
    allocations = open.flatMap((outlay) => {
      const value = parseAmount(values[outlay.splitId] ?? '0');
      if (!value.ok || value.cents < 0) throw new Error('Invalid allocation amount');
      return value.cents ? [{ outlaySplitId: outlay.splitId, amountCents: value.cents }] : [];
    });
    creditCents = allocateContactReceipt(open, preview.data?.amountCents ?? 0, allocations, {
      retainCredit: true,
    }).creditCents;
  } catch {
    allocationError =
      'Die Anteile müssen zur Rückzahlung passen und dürfen die verfügbare Auslage nicht übersteigen.';
  }
  return (
    <SettingsFormDialog
      open
      title="Rückzahlung neu zuordnen"
      onClose={onClose}
      beforeClose={() => !busy}
    >
      <form
        className="contacts-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSave || allocationError || busy) return;
          setBusy(true);
          void write(
            () => request('POST', url, { allocations, ...(unlock ? { unlock: true } : {}) }),
            'Rückzahlung neu zugeordnet.',
          ).then((ok) => {
            setBusy(false);
            if (ok) onClose();
          });
        }}
      >
        <p>
          Wähle, welche Auslagen diese Rückzahlung begleicht. Betrag, Buchungsdatum, Kontostand und
          Nettovermögen bleiben unverändert.
        </p>
        {(!ready || preview.isPending || preview.isFetching) && (
          <LoadingNote what="Verfügbare Auslagen" />
        )}
        {preview.isError && (
          <ErrorNote
            what="Verfügbare Auslagen"
            error={preview.error}
            onRetry={() => void preview.refetch()}
          />
        )}
        {sourceReady && preview.data && (
          <>
            {preview.data.locked && (
              <ContactUnlockConfirmation checked={unlock} onChange={setUnlock} disabled={busy} />
            )}
            {preview.data.requiresAdoption && (
              <div>
                <p>
                  Diese ältere Rückzahlung braucht eine protokollierte Übernahme ihrer bisherigen
                  Zuordnung. Dabei bewegt sich kein Geld.
                </p>
                <Button
                  variant="primary"
                  disabled={busy || !lockConfirmed}
                  onClick={() => {
                    setBusy(true);
                    void write(
                      () =>
                        request(
                          'POST',
                          url.replace(/allocations$/, 'adopt'),
                          unlock ? { unlock: true } : {},
                        ),
                      'Bisherige Zuordnung übernommen.',
                    ).then(() => setBusy(false));
                  }}
                >
                  Bisherige Zuordnung übernehmen
                </Button>
              </div>
            )}
            <p>
              {preview.data.retainedCreditCents ? 'Neu zuordenbarer Anteil' : 'Rückzahlung'}:{' '}
              <strong>{eur(preview.data.amountCents)}</strong>
            </p>
            {!!preview.data.retainedCreditCents && (
              <p>
                Die bereits gewählte Verwendung von {eur(preview.data.retainedCreditCents)} Guthaben
                bleibt erhalten.
              </p>
            )}
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                const plan = allocateContactReceipt(open, preview.data.amountCents);
                setChosen(
                  Object.fromEntries(
                    open.map((outlay) => [
                      outlay.splitId,
                      decimal(
                        plan.allocations.find((a) => a.outlaySplitId === outlay.splitId)
                          ?.amountCents ?? 0,
                      ),
                    ]),
                  ),
                );
              }}
            >
              Älteste Auslagen zuerst
            </Button>
            <Button
              variant="ghost"
              disabled={busy || !suggestion}
              onClick={() => setChosen(suggested(suggestion))}
            >
              Vorschlag übernehmen
            </Button>
            {open.map((outlay, index) => (
              <div key={outlay.splitId} className="contact-receipt-allocation">
                <p>
                  {maskMoneyText(outlay.memo?.trim() || `Auslage ${index + 1}`)} ·{' '}
                  {longDay(outlay.date)}
                  {outlay.categoryName && ` · ${maskMoneyText(outlay.categoryName)}`}
                  {reasons.get(outlay.splitId) && (
                    <span className="contact-reason">
                      {' '}
                      {allocationReasonText(reasons.get(outlay.splitId)!)}
                    </span>
                  )}
                </p>
                <AmountInput
                  label={`Zuordnung Auslage ${index + 1} · verfügbar ${eur(outlay.remainingCents)}`}
                  value={values[outlay.splitId] ?? '0'}
                  onChange={(value) => setChosen({ ...values, [outlay.splitId]: value })}
                />
              </div>
            ))}
            {!allocationError && <p>Verbleibendes Kontaktguthaben: {eur(creditCents)}</p>}
            {allocationError && <p role="alert">{allocationError}</p>}
          </>
        )}
        <div className="contacts-actions">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Abbrechen
          </Button>
          <Button variant="primary" type="submit" disabled={!canSave || !!allocationError || busy}>
            Zuordnung speichern
          </Button>
        </div>
      </form>
    </SettingsFormDialog>
  );
}

type CreditChoice = 'free' | 'category' | 'gift' | 'prepayment';

function CreditChoiceFields({
  choice,
  onChoice,
  categoryId,
  onCategory,
  month,
  onMonth,
}: {
  choice: CreditChoice;
  onChoice: (choice: CreditChoice) => void;
  categoryId: string;
  onCategory: (id: string) => void;
  /** Only the credit decision offers „Vorauszahlung“ (the receipt form has its own checkbox). */
  month?: string;
  onMonth?: (month: string) => void;
}) {
  const lookups = useQuery(lookupsQuery());
  const categories =
    lookups.data?.categories.filter(
      (c) => c.class !== null && !['advance', 'income', 'card_payment'].includes(c.kind),
    ) ?? [];
  return (
    <>
      <Field label="Guthaben verwenden">
        {({ id }) => (
          <Select
            id={id}
            value={choice}
            onChange={(e) => onChoice(e.target.value as typeof choice)}
          >
            <option value="free">Als freies Kontaktguthaben behalten</option>
            <option value="category">Für Kategorie vormerken</option>
            <option value="gift">Geschenk erhalten (Einnahme)</option>
            {onMonth && <option value="prepayment">Vorauszahlung für einen Monat</option>}
          </Select>
        )}
      </Field>
      {choice === 'prepayment' && onMonth && (
        <Field label="Vorauszahlung für Monat">
          {({ id }) => (
            <TextInput
              id={id}
              type="month"
              value={month ?? ''}
              required
              onChange={(e) => onMonth(e.target.value)}
            />
          )}
        </Field>
      )}
      {choice === 'category' && (
        <Field label="Kategorie für Guthaben">
          {({ id }) => (
            <Select
              id={id}
              value={categoryId}
              onChange={(e) => onCategory(e.target.value)}
              required
              disabled={!lookups.isSuccess || lookups.isFetching}
            >
              <option value="">Kategorie wählen</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      {lookups.isError && (
        <ErrorNote what="Kategorien" error={lookups.error} onRetry={() => void lookups.refetch()} />
      )}
    </>
  );
}

function ContactCredits({
  statement,
  requested,
}: {
  statement: Statement;
  /** #1445: a repayment row asked to decide its credit; each new `seq` opens the dialog once. */
  requested?: { id: string; seq: number } | null;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [unlock, setUnlock] = useState(false);
  const [amount, setAmount] = useState('');
  const [choice, setChoice] = useState<CreditChoice>('free');
  const [month, setMonth] = useState(() => nextMonth(todayInVienna()));
  const [categoryId, setCategoryId] = useState('');
  const [busy, setBusy] = useState(false);
  const [accountId, setAccountId] = useState('');
  const accounts = useQuery(accountsQuery());
  const cash =
    accounts.data?.accounts.filter(
      (a) =>
        !a.closedAt &&
        a.onBudget &&
        a.currency === 'EUR' &&
        ['checking', 'savings', 'cash'].includes(a.type),
    ) ?? [];
  const lookups = useQuery(lookupsQuery());
  const write = useContactWrite();
  const choices =
    statement.creditChoices ??
    statement.credits?.map((c) => ({
      ...c,
      availableCents: c.remainingCents,
      automaticallyUsedCents: 0,
    })) ??
    [];
  const openChoices = choices.filter((c) => c.availableCents > 0);
  const settledChoices = choices.filter((c) => c.availableCents <= 0);
  const credit = choices.find((c) => c.receiptSplitId === selected);
  const open = (c: (typeof choices)[number]) => {
    setSelected(c.receiptSplitId);
    setUnlock(false);
    setAmount(decimal(c.availableCents));
    setChoice(c.categoryId ? 'category' : 'free');
    setCategoryId(c.categoryId ?? '');
  };
  // Adjusting state while rendering (not in an effect) when a new request arrives.
  const [seenRequest, setSeenRequest] = useState(0);
  if (requested && requested.seq !== seenRequest) {
    setSeenRequest(requested.seq);
    const choice = choices.find((c) => c.receiptSplitId === requested.id);
    if (choice) open(choice);
  }
  const creditRow = (c: (typeof choices)[number]) => (
    <p key={c.receiptSplitId}>
      {eur(c.remainingCents)} ·{' '}
      {c.categoryId
        ? `Vorgemerkt: ${lookups.data?.categories.find((category) => category.id === c.categoryId)?.name ?? 'Kategorie'}`
        : 'Freies Kontaktguthaben'}{' '}
      {c.automaticallyUsedCents > 0 &&
        `· automatisch verrechnet: ${eur(c.automaticallyUsedCents)} `}
      <Button variant="ghost" onClick={() => open(c)}>
        Guthaben ändern
      </Button>
    </p>
  );
  const parsed = parseAmount(amount);
  const valid =
    credit &&
    parsed.ok &&
    parsed.cents > 0 &&
    parsed.cents <= (choice === 'prepayment' ? credit.remainingCents : credit.availableCents) &&
    (choice !== 'prepayment' || PREPAYMENT_MONTH.test(month)) &&
    (choice !== 'category' || !!categoryId) &&
    (choice !== 'gift' ||
      (accounts.isSuccess && !accounts.isFetching && !!(accountId || cash[0]?.id)));
  return (
    <>
      {!!choices.length && (
        <section aria-label="Kontaktguthaben">
          <h3>Guthaben verwenden</h3>
          {openChoices.map(creditRow)}
          {settledChoices.length > 0 && (
            <details className="contact-credits-settled">
              <summary>Verrechnete Guthaben ({settledChoices.length})</summary>
              {settledChoices.map(creditRow)}
            </details>
          )}
        </section>
      )}
      {credit && (
        <SettingsFormDialog
          open
          onClose={() => {
            if (!busy) setSelected(null);
          }}
          title="Kontaktguthaben verwenden"
        >
          <form
            className="contacts-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!valid || !parsed.ok || busy) return;
              setBusy(true);
              void write(
                () =>
                  choice === 'prepayment'
                    ? request(
                        'POST',
                        `${contactUrl(statement.contact.id)}/credits/${encodeURIComponent(credit.receiptSplitId)}/prepayment`,
                        { prepayment: { fromMonth: month, amountCents: parsed.cents } },
                      )
                    : request(
                        'POST',
                        `${contactUrl(statement.contact.id)}/credits/${encodeURIComponent(credit.receiptSplitId)}`,
                        {
                          date: todayInVienna(),
                          amountCents: parsed.cents,
                          choice,
                          ...(unlock ? { unlock: true } : {}),
                          ...(choice === 'category' ? { categoryId } : {}),
                          ...(choice === 'gift' ? { accountId: accountId || cash[0]?.id } : {}),
                        },
                      ),
                'Guthaben geändert.',
              ).then((ok) => {
                setBusy(false);
                if (ok) setSelected(null);
              });
            }}
          >
            <AmountInput label="Guthabenbetrag" value={amount} onChange={setAmount} />
            {credit.automaticallyUsedCents > 0 && (
              <p role="status">
                {eur(credit.availableCents)} können neu verwendet werden. Dafür wird nur der
                benötigte automatisch verrechnete Betrag zurückgenommen; die betroffenen Auslagen
                werden wieder offen.
              </p>
            )}
            <ContactUnlockConfirmation checked={unlock} onChange={setUnlock} disabled={busy} />
            <CreditChoiceFields
              choice={choice}
              onChoice={setChoice}
              categoryId={categoryId}
              onCategory={setCategoryId}
              month={month}
              onMonth={setMonth}
            />
            {choice === 'gift' && (
              <Field label="Konto für Zuordnung">
                {({ id }) => (
                  <Select
                    id={id}
                    value={accountId || cash[0]?.id || ''}
                    onChange={(e) => setAccountId(e.target.value)}
                  >
                    <AccountOptions accounts={cash} />
                  </Select>
                )}
              </Field>
            )}
            <p>
              Kontostand und Nettovermögen bleiben unverändert. Ein Geschenk wird als Einnahme ins
              Budget übernommen.
            </p>
            <Button variant="primary" type="submit" disabled={!valid || busy}>
              Entscheidung speichern
            </Button>
          </form>
        </SettingsFormDialog>
      )}
    </>
  );
}

function ReceiptForm({
  statement,
  ready,
  onDone,
}: {
  statement: Statement;
  ready: boolean;
  onDone: () => void;
}) {
  useAmountPrivacy();
  const accounts = useQuery(accountsQuery());
  const cash =
    accounts.data?.accounts.filter(
      (a) =>
        a.closedAt === null &&
        a.currency === 'EUR' &&
        ['checking', 'savings', 'cash'].includes(a.type),
    ) ?? [];
  const [accountId, setAccountId] = useState('');
  const [date, setDate] = useState(todayInVienna());
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [prepay, setPrepay] = useState(false);
  const [prepayMonth, setPrepayMonth] = useState(() => nextMonth(todayInVienna()));
  const [prepayAmount, setPrepayAmount] = useState('');
  const [chosen, setChosen] = useState<Record<string, string> | null>(null);
  const [creditChoice, setCreditChoice] = useState<'free' | 'category' | 'gift'>('free');
  const [creditCategoryId, setCreditCategoryId] = useState('');
  const [busy, setBusy] = useState(false);
  const write = useContactWrite();
  const target = useQuery({
    queryKey: [...LEDGER_KEY, 'contact', statement.contact.id, date],
    queryFn: () =>
      request<Statement>(
        'GET',
        `${contactUrl(statement.contact.id)}?asOf=${encodeURIComponent(date)}`,
      ),
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(date),
  });
  const sourceReady =
    ready && accounts.isSuccess && !accounts.isFetching && target.isSuccess && !target.isFetching;
  const open = target.data?.outlays.filter((o) => o.remainingCents > 0) ?? [];
  const parsed = parseAmount(amount);
  const amountCents = parsed.ok && parsed.cents > 0 ? parsed.cents : 0;
  // Proposal only: nothing is stored until the owner saves the form.
  const prepayParsed = parseAmount(prepayAmount);
  // Empty amount = the whole receipt is paid ahead.
  const prepayCents = prepay
    ? prepayAmount.trim() === ''
      ? amountCents
      : prepayParsed.ok && prepayParsed.cents > 0
        ? prepayParsed.cents
        : 0
    : 0;
  const prepayment =
    prepay && PREPAYMENT_MONTH.test(prepayMonth) && prepayCents > 0 && prepayCents <= amountCents
      ? { fromMonth: prepayMonth, amountCents: prepayCents }
      : undefined;
  const prepayInvalid = prepay && !prepayment;
  let plan: {
    allocations: (ContactAllocation & { reason?: AllocationReason })[];
    creditCents: number;
  };
  try {
    plan = prepayment
      ? allocateContactReceiptWithPrepayment(open, amountCents, prepayment)
      : suggestContactAllocation(open, { date, amountCents, note });
  } catch {
    plan = { allocations: [], creditCents: amountCents };
  }
  const reasons = new Map(plan.allocations.map((a) => [a.outlaySplitId, a.reason]));
  const chosenAccount = cash.find((a) => a.id === (accountId || cash[0]?.id));
  const validExcessDestination =
    plan.creditCents === 0 ||
    prepay ||
    creditChoice === 'free' ||
    (chosenAccount?.onBudget === true && (creditChoice !== 'category' || !!creditCategoryId));
  const values =
    chosen ??
    Object.fromEntries(
      open.map((o) => [
        o.splitId,
        decimal(plan.allocations.find((a) => a.outlaySplitId === o.splitId)?.amountCents ?? 0),
      ]),
    );
  let allocations: ContactAllocation[] = [];
  let allocationError = '';
  try {
    allocations = open.flatMap((o) => {
      const value = parseAmount(values[o.splitId] ?? '0');
      if (!value.ok || value.cents < 0) throw new Error('Bitte gültige Anteile eintragen.');
      return value.cents ? [{ outlaySplitId: o.splitId, amountCents: value.cents }] : [];
    });
    if (prepayment)
      allocateContactReceiptWithPrepayment(open, amountCents, prepayment, allocations);
    else allocateContactReceipt(open, amountCents, allocations);
  } catch {
    allocationError = prepayment
      ? 'Die Anteile müssen zur Rückzahlung passen, dürfen die offene Auslage nicht übersteigen und die Vorauszahlung deckt keine ältere Auslage.'
      : 'Die Anteile müssen zur Rückzahlung passen und dürfen die offene Auslage nicht übersteigen.';
  }
  return (
    <form
      className="contacts-form contacts-receipt"
      onSubmit={(e) => {
        e.preventDefault();
        if (
          !sourceReady ||
          !amountCents ||
          allocationError ||
          !validExcessDestination ||
          prepayInvalid ||
          !target.data
        )
          return;
        setBusy(true);
        void write(
          () =>
            request('POST', `${contactUrl(statement.contact.id)}/settlements`, {
              accountId: accountId || cash[0]?.id,
              date,
              amountCents,
              allocations,
              ...(note.trim() ? { memo: note.trim() } : {}),
              ...(prepayment ? { prepayment } : {}),
              creditChoice: prepayment ? 'free' : creditChoice,
              ...(creditChoice === 'category' && !prepayment ? { creditCategoryId } : {}),
            }),
          'Rückzahlung gebucht.',
        ).then((ok) => {
          setBusy(false);
          if (ok) onDone();
        });
      }}
    >
      <p>Rückzahlungen sind auf offene EUR-Konten (Giro, Sparen oder Bargeld) möglich.</p>
      <Field label="Konto">
        {({ id }) => (
          <Select
            id={id}
            value={accountId || cash[0]?.id || ''}
            onChange={(e) => setAccountId(e.target.value)}
            required
          >
            <AccountOptions accounts={cash} />
          </Select>
        )}
      </Field>
      <Field label="Datum">
        {({ id }) => (
          <TextInput
            id={id}
            type="date"
            value={date}
            max={todayInVienna()}
            required
            onChange={(e) => {
              setDate(e.target.value);
              setChosen(null);
            }}
          />
        )}
      </Field>
      <AmountInput
        label="Rückzahlung"
        value={amount}
        onChange={(v) => {
          setAmount(v);
        }}
      />
      <Field label="Notiz (optional)">
        {({ id }) => (
          <TextInput
            id={id}
            value={note}
            maxLength={200}
            onChange={(e) => {
              setNote(e.target.value);
              setChosen(null);
            }}
          />
        )}
      </Field>
      <p>
        Vorschlag aus Betrag, Stichwort und Datum, sonst älteste offene Auslage zuerst. Anteile vor
        dem Speichern ändern.
      </p>
      <p>
        Auslagen auswählen und die tatsächliche Rückzahlung prüfen. Die Auswahl allein bucht kein
        Geld.
      </p>
      {(!ready || target.isPending || target.isFetching || accounts.isFetching) && (
        <LoadingNote what="Offene Auslagen" />
      )}
      {accounts.isError && (
        <ErrorNote what="Konten" error={accounts.error} onRetry={() => void accounts.refetch()} />
      )}
      {target.isError && (
        <ErrorNote
          what="Offene Auslagen"
          error={target.error}
          onRetry={() => void target.refetch()}
        />
      )}
      {open.map((o, i) => (
        <div key={o.splitId} className="contact-receipt-allocation">
          <label className="contact-select-outlay">
            <input
              type="checkbox"
              checked={sourceReady && allocations.some((a) => a.outlaySplitId === o.splitId)}
              disabled={!sourceReady || busy}
              onChange={(e) => {
                const next = {
                  ...values,
                  [o.splitId]: decimal(e.target.checked ? o.remainingCents : 0),
                };
                const total = open.reduce((sum, item) => {
                  const value = parseAmount(next[item.splitId] ?? '0');
                  return sum + (value.ok && value.cents > 0 ? value.cents : 0);
                }, 0);
                setChosen(next);
                setAmount(Number.isSafeInteger(total) ? decimal(total) : '');
              }}
            />
            Für Rückzahlung:{' '}
            {sourceReady ? maskMoneyText(o.memo?.trim() || `Auslage ${i + 1}`) : `Auslage ${i + 1}`}{' '}
            ausgleichen
            {reasons.get(o.splitId) && (
              <span className="contact-reason">
                {' '}
                {allocationReasonText(reasons.get(o.splitId)!)}
              </span>
            )}
          </label>
          <Field
            label={
              sourceReady
                ? `Auslage ${i + 1} · ${longDay(o.date)} · offen ${eur(o.remainingCents)}`
                : `Auslage ${i + 1}`
            }
          >
            {({ id }) => (
              <TextInput
                id={id}
                inputMode="decimal"
                value={values[o.splitId] ?? '0'}
                money
                onChange={(e) => setChosen({ ...values, [o.splitId]: e.target.value })}
              />
            )}
          </Field>
        </div>
      ))}
      <label className="contact-prepay-toggle">
        <input type="checkbox" checked={prepay} onChange={(e) => setPrepay(e.target.checked)} />
        Als Vorauszahlung vormerken
      </label>
      {prepay && (
        <>
          <Field label="Vorauszahlung für Monat">
            {({ id }) => (
              <TextInput
                id={id}
                type="month"
                value={prepayMonth}
                required
                onChange={(e) => setPrepayMonth(e.target.value)}
              />
            )}
          </Field>
          <AmountInput
            label="Vorauszahlung Betrag (leer = ganze Rückzahlung)"
            value={prepayAmount}
            onChange={setPrepayAmount}
          />
          <p>
            Dieser Betrag bleibt Guthaben und gleicht keine Auslage vor dem gewählten Monat aus. Ab
            dem Monatsanfang wird er automatisch verrechnet.
          </p>
        </>
      )}
      {!prepay && (
        <CreditChoiceFields
          choice={creditChoice}
          onChoice={(next) => setCreditChoice(next === 'prepayment' ? 'free' : next)}
          categoryId={creditCategoryId}
          onCategory={setCreditCategoryId}
        />
      )}
      {sourceReady && (
        <p>
          Guthaben aus dieser Rückzahlung: <strong>{eur(plan.creditCents)}</strong>
        </p>
      )}
      {!validExcessDestination && (
        <p role="alert">Bitte ein Budgetkonto und bei Vormerkung eine Kategorie wählen.</p>
      )}
      {sourceReady && amountCents > 0 && allocationError && (
        <p className="field-error" role="alert">
          {allocationError}
        </p>
      )}
      <Button
        variant="primary"
        type="submit"
        disabled={
          busy ||
          !sourceReady ||
          !cash.length ||
          !amountCents ||
          !!allocationError ||
          !validExcessDestination ||
          prepayInvalid ||
          !target.data ||
          target.isFetching
        }
      >
        Rückzahlung speichern
      </Button>
    </form>
  );
}
