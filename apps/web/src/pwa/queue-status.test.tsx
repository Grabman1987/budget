// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { QueuedChangeStatus } from '../inbox/queued-change-status';
import { emptyDraft } from '../ledger/booking-model';
import { QueueList, QueueProvider } from './queue-ui';
import { queuedStatus, type QueuedBooking } from './queue-store';

const device = vi.hoisted(() => ({
  items: [] as QueuedBooking[],
  refresh: () => {},
  send: vi.fn(async () => 0),
}));
vi.mock('./queue-store', async (original) => ({
  ...(await original<object>()),
  readQueueState: async () => structuredClone({ items: device.items }),
  pruneAcknowledgements: async () => {},
  subscribeQueue: (fn: () => void) => {
    device.refresh = fn;
    return () => {};
  },
}));
vi.mock('../auth/status-query', () => ({
  authStatusQuery: { queryKey: ['status'], queryFn: async () => ({ authenticated: false }) },
}));
vi.mock('../ledger/capture-form', () => ({ CaptureForm: () => null }));
vi.mock('../ledger/mutations', () => ({ useLedgerWrites: () => ({ offerUndo: () => {} }) }));
vi.mock('./queue', () => ({ sendQueue: device.send, queueReason: () => 'Synthetic failure' }));
vi.mock('@budget/ui', async (original) => ({
  ...(await original<object>()),
  useAmountPrivacy: () => {},
}));
afterEach(cleanup);

const pending: QueuedBooking = {
  id: 'synthetic-delivery-key',
  createdAt: 1,
  uncertain: false,
  input: {
    type: 'booking',
    accountId: 'synthetic-account',
    date: '2026-11-01',
    amountCents: -1250,
    splits: [],
  },
  draft: emptyDraft('synthetic-account', '2026-11-01'),
};

it('shows exactly one status per change as local, sending, failed and acknowledged', async () => {
  device.items = [pending];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <QueueProvider>
        <QueueList />
      </QueueProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Noch nicht gesendet'));
  device.items = [{ ...pending, uncertain: true, sending: true }];
  act(device.refresh);
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Wird gesendet'));
  device.items = [{ ...pending, uncertain: true, reason: 'Synthetic failure' }];
  act(device.refresh);
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Empfang noch unklar'));
  expect(screen.getByText(/Serverempfang unklar/)).toBeTruthy();
  device.items = [];
  act(device.refresh);
  await waitFor(() =>
    expect(screen.queryByRole('region', { name: 'Wartet auf Verbindung' })).toBeNull(),
  );
  expect(screen.queryByRole('region', { name: 'Buchungsstatus' })).toBeNull();
  expect(document.body.textContent).not.toMatch(/Buchungs-ID|Gespeicherte Änderungen/);
  client.clear();
});

it('shows an interrupted uncertain delivery as failed after restart, never as saved', () => {
  expect(queuedStatus({ ...pending, uncertain: true })).toBe('Empfang noch unklar');
});

it('shows a rejection and keeps its error id in the copied details', async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  device.items = [
    { ...pending, reason: 'Synthetic failure', rejected: true, errorId: 'abc123def456' },
  ];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <QueueProvider>
        <QueueList />
      </QueueProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Vom Server abgelehnt'));
  expect(screen.queryByText('Fehler-ID: abc123def456')).toBeNull();
  expect(screen.getByRole('button', { name: 'Bearbeiten' }).hasAttribute('disabled')).toBe(false);
  act(() => screen.getByRole('button', { name: 'Details kopieren' }).click());
  expect(writeText).toHaveBeenCalledWith('Synthetic failure · Fehler-ID: abc123def456');
  client.clear();
});

it('marks only the booking waiting in the queue and clears it after delivery', async () => {
  const change = { bookingId: 'booking-a', patch: { memo: 'Händler X' } };
  device.items = [{ ...pending, change }];
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <QueueProvider>
        <div data-testid="booking-a">
          <QueuedChangeStatus bookingId="booking-a" />
        </div>
        <div data-testid="booking-b">
          <QueuedChangeStatus bookingId="booking-b" />
        </div>
      </QueueProvider>
    </QueryClientProvider>,
  );
  expect((await screen.findByText('Wartet auf Verbindung')).parentElement).toBe(
    screen.getByTestId('booking-a'),
  );
  device.items = [];
  act(device.refresh);
  await waitFor(() => expect(screen.queryByText('Wartet auf Verbindung')).toBeNull());
  client.clear();
});

it('wakes the authenticated queue on visible and online events', async () => {
  device.items = [];
  const client = new QueryClient();
  client.setQueryDefaults(['status'], { staleTime: Infinity });
  client.setQueryData(['status'], { authenticated: true });
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  let finishInitial!: (settled: number) => void;
  device.send.mockImplementationOnce(
    () =>
      new Promise<number>((resolve) => {
        finishInitial = resolve;
      }),
  );
  try {
    render(
      <QueryClientProvider client={client}>
        <QueueProvider>
          <span>Prüfen</span>
        </QueueProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(device.send).toHaveBeenCalledTimes(1));
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(device.send).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
    });
    expect(device.send).toHaveBeenCalledTimes(1);
    await act(async () => finishInitial(0));
    expect(device.send).toHaveBeenCalledTimes(2);
    expect(device.send).toHaveBeenLastCalledWith(
      expect.any(Function),
      expect.any(Function),
      false,
      true,
    );
    await act(async () => window.dispatchEvent(new Event('online')));
    expect(device.send).toHaveBeenCalledTimes(3);
    expect(device.send).toHaveBeenLastCalledWith(
      expect.any(Function),
      expect.any(Function),
      false,
      true,
    );
  } finally {
    visibility.mockRestore();
    device.send.mockClear();
    client.clear();
  }
});

it('separates pending changes from a locked edit and keeps the booking id in copied details', async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const bookingId = 'c54e8400-e29b-41d4-a716-446655440000';
  device.items = [
    pending,
    {
      ...pending,
      id: 'synthetic-rejection',
      input: { type: 'change', bookingId },
      change: { bookingId, patch: { status: 'confirmed' } },
      rejected: true,
      rejectionCode: 'month_closed',
    },
  ];
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <QueueProvider>
        <QueueList />
      </QueueProvider>
    </QueryClientProvider>,
  );
  expect(
    await screen.findByRole('heading', { name: 'Nicht gesendete Änderungen (2)' }),
  ).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Abgelehnte Änderungen (1)' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Wartet auf Verbindung (1)' })).toBeTruthy();
  expect(screen.getByText('November 2026 ist abgeschlossen.')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Monat öffnen' }).getAttribute('href')).toBe(
    '/monatsabschluss/2026-11',
  );
  expect(screen.getAllByRole('button', { name: 'Bearbeiten' })).toHaveLength(1);
  expect(document.body.textContent).not.toContain(bookingId);
  act(() => screen.getByRole('button', { name: 'Details kopieren' }).click());
  expect(writeText).toHaveBeenCalledWith(`Buchungs-ID: ${bookingId}`);
  client.clear();
});
