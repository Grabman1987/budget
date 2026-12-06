import { useBookingQueue } from '../pwa/queue-ui';

export function QueuedChangeStatus({ bookingId }: { bookingId: string }) {
  const { items } = useBookingQueue();
  const waiting = items.some(
    (item) => item.change?.bookingId === bookingId && !item.sending && !item.rejected,
  );
  return waiting ? <small role="status">Wartet auf Verbindung</small> : null;
}
