import { Button, FormDialog, maskMoneyText, useAmountPrivacy } from '@budget/ui';
import { useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { authStatusQuery } from '../auth/status-query';
import { CaptureBoundary } from '../ledger/capture-boundary';
import { CaptureForm } from '../ledger/capture-form-lazy';
import { longDay, nativeCurrency } from '../ledger/format';
import { useLedgerWrites } from '../ledger/mutations';
import { accountsQuery, bookingsQuery, LEDGER_KEY, lookupsQuery } from '../ledger/queries';
import type { BookingPage } from '../ledger/types';
import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import { describeQueuedBooking, queuedChangeDiffers, type QueueNames } from './queue-description';
import { readSnapshots, subscribeSnapshotEpoch } from './snapshots';
import { queueReason, sendQueue } from './queue';
import {
  pruneAcknowledgements,
  readChoices,
  isQueuedSending,
  type CaptureChoices,
  readQueueState,
  queuedStatus,
  removeQueued,
  subscribeQueue,
  type QueuedBooking,
} from './queue-store';

interface QueueState {
  items: QueuedBooking[];
  sending: boolean;
  error: string;
  send: (rejectedId?: string) => void;
  edit: (item: QueuedBooking) => void;
}
const QueueContext = createContext<QueueState>({
  items: [],
  sending: false,
  error: '',
  send: () => undefined,
  edit: () => undefined,
});
export const useBookingQueue = () => useContext(QueueContext);

export function QueueProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<QueuedBooking[]>([]);
  const sendingRef = useRef(false);
  const wakePending = useRef(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<QueuedBooking>();
  const held = useRef<string | undefined>(undefined);
  const qc = useQueryClient();
  const auth = useQuery(authStatusQuery);
  const { offerUndo } = useLedgerWrites();
  const offer = useRef(offerUndo);
  useEffect(() => {
    offer.current = offerUndo;
  }, [offerUndo]);
  const send = useCallback(
    function send(rejectedId?: string, probeConnection = false): void {
      if (sendingRef.current) {
        if (probeConnection) wakePending.current = true;
        return;
      }
      sendingRef.current = true;
      setSending(true);
      void sendQueue(
        (result) => {
          offer.current('Buchung gesendet.', result.groupId);
          void qc.invalidateQueries();
        },
        () => held.current,
        Boolean(rejectedId),
        probeConnection,
        ...(rejectedId ? [rejectedId] : []),
      )
        .then((settled) => {
          if (settled) void qc.invalidateQueries();
        })
        .catch((e: unknown) => setError(queueReason(e)))
        .finally(() => {
          sendingRef.current = false;
          setSending(false);
          if (wakePending.current) {
            wakePending.current = false;
            send(undefined, true);
          }
        });
    },
    [qc],
  );
  useEffect(() => {
    let active = true;
    let generation = 0;
    const refresh = () => {
      const current = ++generation;
      void readQueueState()
        .then(({ items: rows }) => {
          if (active && current === generation) {
            setItems(rows);
            setError('');
          }
        })
        .catch((e: unknown) => {
          if (active && current === generation) setError(queueReason(e));
        });
    };
    void pruneAcknowledgements().catch(() => undefined);
    refresh();
    const unsubscribe = subscribeQueue(refresh);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  useEffect(() => {
    const auto = () => send();
    const wake = () => {
      if (auth.data?.authenticated) send(undefined, true);
    };
    window.addEventListener('online', wake);
    window.addEventListener('focus', auto);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') wake();
    };
    document.addEventListener('visibilitychange', onVisibility);
    const message = (event: MessageEvent) => {
      if (event.data?.type === 'SEND_BOOKINGS') send();
    };
    navigator.serviceWorker?.addEventListener('message', message);
    const initial = auth.data?.authenticated ? window.setTimeout(send, 0) : undefined;
    return () => {
      window.clearTimeout(initial);
      wakePending.current = false;
      window.removeEventListener('online', wake);
      window.removeEventListener('focus', auto);
      document.removeEventListener('visibilitychange', onVisibility);
      navigator.serviceWorker?.removeEventListener('message', message);
    };
  }, [send, auth.data?.authenticated]);
  return (
    <QueueContext.Provider
      value={{
        items,
        sending,
        error,
        send,
        edit: (item) => {
          held.current = item.id;
          setEditing(item);
        },
      }}
    >
      {children}
      {editing && (
        <QueueCapture
          item={editing}
          onClose={() => {
            held.current = undefined;
            setEditing(undefined);
            send();
          }}
        />
      )}
    </QueueContext.Provider>
  );
}

/** Shared capture dialog: the static offline workspace never mounts financial routes. */
export function QueueCapture({ item, onClose }: { item?: QueuedBooking; onClose: () => void }) {
  const dirty = useRef(false);
  const [asking, setAsking] = useState(false);
  const beforeClose = () => {
    if (!dirty.current) return true;
    setAsking(true);
    return false;
  };
  return (
    <FormDialog
      open
      title={item ? 'Wartende Buchung bearbeiten' : 'Buchung erfassen'}
      onClose={onClose}
      beforeClose={beforeClose}
    >
      <CaptureBoundary onClose={onClose}>
        <CaptureForm
          state={{ mode: 'create' }}
          {...(item ? { queued: item } : {})}
          onDone={onClose}
          dirtyRef={dirty}
          requestClose={() => beforeClose() && onClose()}
          discard={{ asking, keep: () => setAsking(false), discard: onClose }}
        />
      </CaptureBoundary>
    </FormDialog>
  );
}

export function QueueList() {
  const { items, sending, error, send } = useBookingQueue();
  const [localError, setLocalError] = useState('');
  if (!items.length && !error) return null;
  const pending = items.filter((item) => !item.rejected);
  const rejected = items.filter((item) => item.rejected);
  const waiting = 'Wartet auf Verbindung';
  const heading = rejected.length || !pending.length ? 'Nicht gesendete Änderungen' : waiting;
  return (
    <section
      className={REDESIGN_ENABLED ? 'booking-queue booking-queue-redesign' : 'booking-queue'}
      aria-label={heading}
      id="booking-queue"
    >
      <div className="queue-head">
        <h2>
          {heading} <span>({items.length})</span>
        </h2>
        {pending.length > 0 && (
          <Button variant="secondary" onClick={() => send()} disabled={sending}>
            {sending ? 'Wird gesendet…' : 'Erneut senden'}
          </Button>
        )}
      </div>
      {(error || localError) && (
        <p className="field-error" role="alert">
          {error || localError}
        </p>
      )}
      <QueueGroups pending={pending} rejected={rejected} reportError={setLocalError} />
    </section>
  );
}

function QueueGroups({
  pending,
  rejected,
  reportError,
}: {
  pending: QueuedBooking[];
  rejected: QueuedBooking[];
  reportError: (message: string) => void;
}) {
  const [choices, setChoices] = useState<CaptureChoices>();
  const [savedBookings, setSavedBookings] = useState<BookingPage>();
  const lookups = useQuery({ ...lookupsQuery(), enabled: false }).data;
  const accounts = useQuery({ ...accountsQuery(), enabled: false }).data;
  useEffect(() => {
    let active = true;
    void readChoices()
      .then((data) => {
        if (active) setChoices(data);
      })
      .catch(() => undefined);
    void readSnapshots()
      .then((data) => {
        if (active) setSavedBookings(data.bookings?.data as BookingPage | undefined);
      })
      .catch(() => undefined);
    const unsubscribe = subscribeSnapshotEpoch(() => {
      active = false;
      setSavedBookings(undefined);
      setChoices(undefined);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  const names = {
    accounts: [...(accounts?.accounts ?? []), ...(choices?.accounts ?? [])],
    categories: [...(lookups?.categories ?? []), ...(choices?.categories ?? [])],
  };
  const rows = (items: QueuedBooking[]) => (
    <ol className="queue-items">
      {items.map((item) => (
        <QueueRow
          key={item.id}
          item={item}
          names={names}
          savedBookings={savedBookings}
          reportError={reportError}
        />
      ))}
    </ol>
  );
  return (
    <>
      {rejected.length > 0 && (
        <>
          <h3>Abgelehnte Änderungen ({rejected.length})</h3>
          {rows(rejected)}
        </>
      )}
      {pending.length > 0 && (
        <>
          {rejected.length > 0 && <h3>Wartet auf Verbindung ({pending.length})</h3>}
          {rows(pending)}
        </>
      )}
    </>
  );
}

function QueueRow({
  item,
  names,
  savedBookings,
  reportError,
}: {
  item: QueuedBooking;
  names: QueueNames;
  savedBookings: BookingPage | undefined;
  reportError: (message: string) => void;
}) {
  useAmountPrivacy();
  const { sending, send, edit } = useBookingQueue();
  const qc = useQueryClient();
  const auth = useQuery(authStatusQuery);
  const bookingId =
    item.change?.bookingId ?? (item.input.type === 'change' ? item.input.bookingId : undefined);
  const lookup = useQuery({
    ...bookingsQuery({ id: bookingId }),
    queryKey: [...LEDGER_KEY, 'queue-booking', bookingId ?? null],
    enabled: Boolean(bookingId && auth.data?.authenticated),
  });
  const serverBooking = lookup.isSuccess
    ? lookup.data.items.find((row) => row.id === bookingId)
    : undefined;
  const cachedBooking = bookingId
    ? (qc
        .getQueriesData<BookingPage | InfiniteData<BookingPage>>({
          queryKey: [...LEDGER_KEY, 'bookings'],
        })
        .flatMap(([, data]) => (data ? ('pages' in data ? data.pages : [data]) : []))
        .flatMap((page) => page.items)
        .find((row) => row.id === bookingId) ??
      savedBookings?.items.find((row) => row.id === bookingId))
    : undefined;
  const description = describeQueuedBooking(item, names, serverBooking ?? cachedBooking);
  const busy = sending || item.sending || isQueuedSending(item.id);
  const editBlocked = busy
    ? 'Warte, bis das Senden abgeschlossen ist.'
    : item.uncertain
      ? 'Prüfe zuerst mit „Erneut senden“, ob der Server die Buchung erhalten hat.'
      : undefined;
  const copyDetails = async () => {
    try {
      await navigator.clipboard.writeText(
        [
          item.reason,
          bookingId && `Buchungs-ID: ${bookingId}`,
          item.errorId && `Fehler-ID: ${item.errorId}`,
        ]
          .filter(Boolean)
          .join(' · '),
      );
    } catch {
      reportError('Kopieren nicht möglich.');
    }
  };
  return (
    <li>
      <div className="queue-detail">
        <strong>{maskMoneyText(description.title)}</strong>
        <span>
          {[
            description.date && longDay(description.date),
            description.account ?? 'Konto nicht verfügbar',
            description.amountCents !== undefined &&
              nativeCurrency(description.amountCents, description.currency, true),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <strong>{description.change}</strong>
        {description.memo && <span>{maskMoneyText(description.memo)}</span>}
        <span role="status">{queuedStatus(item)}</span>
        {description.reason && <span>{maskMoneyText(description.reason)}</span>}
        {item.reason?.includes('erneut anmelden') && <a href="/login">Erneut anmelden</a>}
        {item.uncertain ? (
          <span>
            Serverempfang unklar. Prüfe mit „Erneut senden“, ob die Änderung angekommen ist.
          </span>
        ) : (
          item.rejected && (
            <>
              {serverBooking &&
                lookup.isFetchedAfterMount &&
                item.rejectionCode !== 'server_error' && (
                  <span>
                    {queuedChangeDiffers(item, serverBooking)
                      ? 'Die Buchung selbst ist unverändert gespeichert; nur diese Änderung fehlt.'
                      : 'Die Buchung ist weiterhin gespeichert. Der Server hat diese Anfrage abgelehnt.'}
                  </span>
                )}
              {description.lockedMonth ? (
                <>
                  <span>Öffne den Monat und sende die Änderung erneut oder verwirf sie.</span>
                  <a href={`/monatsabschluss/${description.lockedMonth}`}>Monat öffnen</a>
                </>
              ) : (
                <span>
                  {bookingId
                    ? 'Du kannst es erneut versuchen oder die Änderung verwerfen.'
                    : 'Prüfe die Angaben unter „Bearbeiten“, versuche es erneut oder verwirf die Änderung.'}
                </span>
              )}
            </>
          )
        )}
      </div>
      <div className="queue-actions">
        {item.rejected && (
          <Button variant="secondary" onClick={() => send(item.id)} disabled={busy}>
            Erneut senden
          </Button>
        )}
        {!bookingId && (
          <span title={editBlocked}>
            <Button
              variant="ghost"
              disabled={Boolean(editBlocked)}
              title={editBlocked}
              onClick={() => edit(item)}
            >
              Bearbeiten
            </Button>
          </span>
        )}
        {(item.rejected || bookingId) && (
          <Button variant="ghost" onClick={() => void copyDetails()}>
            Details kopieren
          </Button>
        )}
        <Button
          variant="ghost"
          disabled={busy || item.uncertain}
          title={editBlocked}
          onClick={() => {
            reportError('');
            void removeQueued(item.id).catch((e: unknown) => reportError(queueReason(e)));
          }}
        >
          Änderung verwerfen
        </Button>
      </div>
    </li>
  );
}
