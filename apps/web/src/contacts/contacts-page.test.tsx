// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setAmountsHidden, ToastProvider, useToast } from '@budget/ui';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ContactStatementPage, ContactsPage, useContactWrite } from './contacts-page';
import { LEDGER_KEY } from '../ledger/queries';

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
  useParams: () => ({ id: 'synthetic-contact' }),
  useLocation: () => ({ pathname: '/konten/kontakte', searchStr: '?verlauf=1' }),
  useLinkProps: ({
    to,
    search,
    activeOptions: _activeOptions,
    ...props
  }: {
    to: string;
    search?: Record<string, string>;
    activeOptions?: unknown;
  }) => {
    void _activeOptions;
    return { href: `${to}${search ? `?${new URLSearchParams(search)}` : ''}`, ...props };
  },
}));
afterEach(() => setAmountsHidden(false));
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            contacts: [
              {
                id: 'synthetic-contact',
                name: 'Kontakt Beispiel',
                balanceCents: 0,
                creditCents: 0,
              },
            ],
          }),
        ),
    ),
  );
});
it('links retained contact history to its statement page with the overview context', async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <ContactsPage />
      </ToastProvider>
    </QueryClientProvider>,
  );
  const link = await screen.findByRole('link', { name: 'Kontakt Beispiel' }, { timeout: 10000 });
  expect(link.getAttribute('href')).toBe('/konten/kontakte/synthetic-contact?verlauf=1');
  expect(screen.getByRole('link', { name: /Saldo Kontakt Beispiel/ }).getAttribute('href')).toBe(
    '/konten/kontakte/synthetic-contact?verlauf=1',
  );
  expect(screen.getByRole('button', { name: 'Alle' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('button', { name: 'Offen' }).getAttribute('aria-pressed')).toBe('false');
  expect(screen.getByRole('button', { name: 'Kontakt Beispiel umbenennen' })).toBeDefined();
});

it('keeps the balance link accessible while hiding its amount under privacy mode', async () => {
  setAmountsHidden(true);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <ContactsPage />
      </ToastProvider>
    </QueryClientProvider>,
  );
  const link = await screen.findByRole(
    'link',
    { name: /Saldo Kontakt Beispiel/ },
    { timeout: 10000 },
  );
  expect(link.getAttribute('aria-label')).toBe('Ausgeglichen, Saldo Kontakt Beispiel');
  expect(link.textContent).toBe('Ausgeglichen');
});

it('keeps current-month movements out of history when no recorded closure exists', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            contact: { id: 'synthetic-contact', name: 'Kontakt Beispiel' },
            asOf: '2026-10-15',
            balanceCents: 2000,
            creditCents: 0,
            movements: [
              {
                splitId: 'outlay',
                bookingId: 'outlay-booking',
                date: '2026-10-01',
                amountCents: -3000,
                memo: null,
              },
              {
                splitId: 'receipt',
                bookingId: 'receipt-booking',
                date: '2026-10-02',
                amountCents: 1000,
                memo: null,
              },
            ],
            outlays: [{ splitId: 'outlay', date: '2026-10-01', memo: null, remainingCents: 2000 }],
            receipts: [
              {
                receiptSplitId: 'receipt',
                allocations: [{ outlaySplitId: 'outlay', amountCents: 1000 }],
                creditCents: 0,
                recorded: true,
              },
            ],
            closedThroughSplitId: null,
          }),
        ),
    ),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <ContactStatementPage />
      </ToastProvider>
    </QueryClientProvider>,
  );
  const monthTable = await screen.findByRole('table', {
    name: 'Kontaktbuchungen im aktuellen Monat',
  });
  // Two movements plus the opening row of the settlement (no closure yet: start of data).
  expect(monthTable.querySelectorAll('tbody tr')).toHaveLength(3);
  expect(monthTable.querySelector('.contact-carry')!.textContent).toContain(
    'Eröffnungssaldo: 0,00 €',
  );
  const heading = screen.getByRole('heading', { name: 'Kontakt Beispiel' });
  expect(document.activeElement).toBe(heading);
  expect(heading.getAttribute('tabindex')).toBe('-1');
  expect(screen.getByText('Noch keine ältere oder spätere Kontaktbewegung.')).toBeDefined();
  expect(screen.queryByText('Zuordnung nicht protokolliert')).toBeNull();
});

it.each(['list', 'statement'])(
  'withholds cached %s money during refresh, failure and retry',
  async (page) => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    const key =
      page === 'list'
        ? [...LEDGER_KEY, 'contacts', true]
        : [...LEDGER_KEY, 'contact', 'synthetic-contact'];
    const data =
      page === 'list'
        ? {
            contacts: [
              {
                id: 'synthetic-contact',
                name: 'Kontakt Beispiel',
                balanceCents: 10001,
                creditCents: 0,
              },
            ],
          }
        : {
            contact: { id: 'synthetic-contact', name: 'Kontakt Beispiel' },
            asOf: '2026-09-17',
            balanceCents: 10001,
            creditCents: 0,
            movements: [],
            outlays: [],
            receipts: [],
            closedThroughSplitId: null,
          };
    client.setQueryData(key, data);
    let release!: (response: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      ),
    );
    try {
      render(
        <QueryClientProvider client={client}>
          <ToastProvider>
            {page === 'list' ? <ContactsPage /> : <ContactStatementPage />}
          </ToastProvider>
        </QueryClientProvider>,
      );
      expect(screen.getAllByText(/100,01/).length).toBeGreaterThan(0);
      act(() => {
        void client.invalidateQueries({ queryKey: key });
      });
      await waitFor(() => expect(screen.queryAllByText(/100,01/)).toHaveLength(0));
      await act(async () => {
        release(
          new Response(
            JSON.stringify({
              error: 'booking_invariant',
              message: 'Contact statements require EUR movements',
            }),
            { status: 422 },
          ),
        );
      });
      await screen.findByRole('alert');
      expect(screen.queryAllByText(/100,01/)).toHaveLength(0);
      fireEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
      expect(screen.queryAllByText(/100,01/)).toHaveLength(0);
      await act(async () => {
        release(new Response(JSON.stringify(data)));
      });
      await waitFor(() => expect(screen.getAllByText(/100,01/).length).toBeGreaterThan(0));
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      cleanup();
      client.clear();
    }
  },
);

it('removes the previous Undo while a new contact write and its refresh are pending', async () => {
  const client = new QueryClient();
  let finishWrite!: (result: { groupId: string }) => void;
  let finishRefresh!: () => void;
  const pendingWrite = new Promise<{ groupId: string }>((resolve) => {
    finishWrite = resolve;
  });
  const pendingRefresh = new Promise<void>((resolve) => {
    finishRefresh = resolve;
  });
  vi.spyOn(client, 'invalidateQueries').mockReturnValue(pendingRefresh);
  const previousUndo = vi.fn();
  const { result } = renderHook(() => ({ write: useContactWrite(), toast: useToast() }), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <ToastProvider>{children}</ToastProvider>
      </QueryClientProvider>
    ),
  });
  act(() =>
    result.current.toast.show({
      message: 'Previous choice',
      actionLabel: 'Rückgängig',
      onAction: previousUndo,
    }),
  );
  expect(screen.getByRole('button', { name: 'Rückgängig' })).toBeTruthy();
  let writing!: Promise<boolean>;
  act(() => {
    writing = result.current.write(() => pendingWrite, 'Current choice');
  });
  // jsdom keeps inert descendants in role queries; the browser makes this body non-interactive.
  expect(screen.getByRole('status').classList.contains('is-open')).toBe(false);
  expect(screen.getByRole('status').querySelector('.toast-body')?.hasAttribute('inert')).toBe(true);
  await act(async () => {
    finishWrite({ groupId: 'synthetic-current-choice' });
  });
  expect(client.invalidateQueries).toHaveBeenCalledOnce();
  expect(screen.getByRole('status').classList.contains('is-open')).toBe(false);
  expect(screen.getByRole('status').querySelector('.toast-body')?.hasAttribute('inert')).toBe(true);
  await act(async () => {
    finishRefresh();
    await writing;
  });
  expect(screen.getByText('Current choice')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Rückgängig' }));
  await waitFor(() =>
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      '/api/undo',
      expect.objectContaining({ body: JSON.stringify({ groupId: 'synthetic-current-choice' }) }),
    ),
  );
  expect(previousUndo).not.toHaveBeenCalled();
});
