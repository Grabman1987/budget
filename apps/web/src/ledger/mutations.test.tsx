// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useLedgerWrites, usePendingBookingPatches } from './mutations';
import type { BookingPage, ListedBooking } from './types';

const delivery = vi.hoisted(() => ({ queued: false }));

// Isolate cache/optimistic behavior here; durable queue and real HTTP/SQLite are proved separately.
vi.mock('../pwa/queue', async () => {
  const { patchBooking } = await import('./api');
  return {
    submitCapture: (
      _input: unknown,
      _draft: unknown,
      change: { bookingId: string; patch: unknown },
    ) =>
      delivery.queued
        ? Promise.resolve(null)
        : patchBooking(change.bookingId, change.patch as Parameters<typeof patchBooking>[1]),
    requestQueueSync: async () => undefined,
  };
});
vi.mock('@budget/ui', async (original) => ({
  ...(await original<object>()),
  useToast: () => ({ show: vi.fn() }),
}));
afterEach(() => {
  delivery.queued = false;
  vi.unstubAllGlobals();
});

it('does not resolve a status change or retain optimistic confirmation while delivery is only local', async () => {
  delivery.queued = true;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = ['ledger', 'bookings'];
  const original = {
    items: [{ id: 'synthetic-booking', status: 'pending', splits: [] }],
    total: 1,
    sumCents: -1250,
  };
  client.setQueryData(key, original);
  const { result, unmount } = renderHook(useLedgerWrites, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  const resolved = vi.fn();
  try {
    await act(async () => {
      const confirming = result.current.patch
        .mutateAsync({ id: 'synthetic-booking', patch: { status: 'confirmed' } })
        .then(resolved);
      await expect(confirming).rejects.toMatchObject({ code: 'booking_queued' });
    });
    expect(resolved).not.toHaveBeenCalled();
    expect(client.getQueryData(key)).toEqual(original);
  } finally {
    unmount();
    client.clear();
  }
});

it('holds both canonical foreign native and dated EUR facts pending and restores both on rejected edit', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = ['ledger', 'bookings', 'infinite', { accountId: 'synthetic-usd' }];
  const first: BookingPage = {
    items: [
      { id: 'foreign', amountCents: -101, currency: 'USD', splits: [] } as unknown as ListedBooking,
    ],
    total: 4,
    sumCents: 190,
    sumEurCents: 167,
    nextCursor: 'older',
    nativeTotals: [{ currency: 'USD', count: 4, cents: 190 }],
  };
  client.setQueryData(key, { pages: [first], pageParams: [undefined] });
  let finish!: (response: Response) => void;
  const fetch = vi.fn(
    () =>
      new Promise<Response>((done) => {
        finish = done;
      }),
  );
  vi.stubGlobal('fetch', fetch);
  const { result, unmount } = renderHook(useLedgerWrites, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  let writing!: Promise<unknown>;
  try {
    act(() => {
      writing = result.current.patch
        .mutateAsync({ id: 'foreign', patch: { amountCents: -200 } })
        .catch((error: unknown) => error);
    });
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const pending = client.getQueryData<{ pages: BookingPage[] }>(key)!.pages[0]!;
    expect(pending.nativeTotalsPending).toBe(true);
    expect(pending.items[0]?.amountCents).toBe(-200);
    expect(pending.nativeTotals).toEqual([{ currency: 'USD', count: 4, cents: 190 }]);
    expect(pending.sumEurCents).toBe(167);
    await act(async () => {
      finish(
        new Response(JSON.stringify({ error: 'invalid', message: 'Synthetic rejection' }), {
          status: 422,
        }),
      );
      await writing;
    });
    expect(client.getQueryData<{ pages: BookingPage[] }>(key)!.pages[0]).toEqual(first);
  } finally {
    unmount();
    client.clear();
  }
});

it('finishes a saved edit without waiting for reads and refreshes visible wealth', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let finishRead!: () => void;
  const blocked = new Promise<void>((done) => {
    finishRead = done;
  });
  let reads = 0;
  let wealthReads = 0;
  client.setQueryData(['ledger', 'bookings'], { items: [], total: 0, sumCents: 0 });
  client.setQueryData(['ledger', 'wealth'], {});
  const historyKey = ['ledger', 'bookings', 'infinite', { accountId: 'synthetic' }];
  client.setQueryData(historyKey, {
    pages: [
      { items: [], total: 0, sumCents: 0, nextCursor: 'older' },
      { items: [], total: 0, sumCents: 0, nextCursor: null },
    ],
    pageParams: [undefined, 'older'],
  });
  const observer = new QueryObserver(client, {
    queryKey: ['ledger', 'bookings'],
    staleTime: Infinity,
    queryFn: async () => {
      reads++;
      await blocked;
      return { items: [], total: 0, sumCents: 0 };
    },
  });
  const wealth = new QueryObserver(client, {
    queryKey: ['ledger', 'wealth'],
    staleTime: Infinity,
    queryFn: async () => {
      wealthReads++;
      await blocked;
      return {};
    },
  });
  const unsubscribe = observer.subscribe(() => undefined);
  const unwealth = wealth.subscribe(() => undefined);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ bookings: [], groupId: 'synthetic' }))),
  );
  const { result, unmount } = renderHook(useLedgerWrites, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  let saved = false;
  try {
    await act(async () => {
      void result.current.patch
        .mutateAsync({ id: 'synthetic', patch: { memo: 'Changed' } })
        .then(() => {
          saved = true;
        });
      await new Promise((done) => setTimeout(done, 30));
    });
    expect(reads).toBe(1);
    expect(saved).toBe(true);
    expect(wealthReads).toBe(1);
    expect(client.getQueryState(['ledger', 'wealth'])?.isInvalidated).toBe(true);
    expect(client.getQueryData(historyKey)).toEqual({
      pages: [{ items: [], total: 0, sumCents: 0, nextCursor: 'older' }],
      pageParams: [undefined],
    });
  } finally {
    finishRead();
    unsubscribe();
    unwealth();
    unmount();
    client.clear();
  }
});

it.each([
  ['edit', false],
  ['delete', false],
  ['edit', true],
  ['delete', true],
] as const)(
  'keeps full-filter native facts pending during deferred %s and restores on failure=%s',
  async (kind, fail) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = ['ledger', 'bookings', 'infinite', { q: 'synthetic' }];
    const row = (id: string, amountCents: number, currency = 'EUR') =>
      ({ id, amountCents, currency, splits: [] }) as unknown as ListedBooking;
    const groups = [
      { currency: 'EUR', count: 3, cents: -1557 },
      { currency: 'USD', count: 1, cents: -4321 },
    ];
    const first: BookingPage = {
      items: [row('a', -1234)],
      total: 4,
      sumCents: -5878,
      nextCursor: 'older',
      nativeTotals: groups,
    };
    const second: BookingPage = {
      items: [row('b', 567), row('c', -890), row('usd', -4321, 'USD')],
      total: 4,
      sumCents: -5878,
      nextCursor: null,
      nativeTotals: groups,
    };
    const before = { pages: [first, second], pageParams: [undefined, 'older'] };
    client.setQueryData(key, before);
    let finishWrite!: (response: Response) => void;
    let finishRead!: () => void;
    const readBlocked = new Promise<void>((done) => {
      finishRead = done;
    });
    const canonical = fail
      ? { pages: [first], pageParams: [undefined] }
      : {
          pages: [
            {
              ...first,
              items: kind === 'edit' ? [row('a', -2000)] : [row('b', 567)],
              total: kind === 'edit' ? 4 : 3,
              nativeTotals: [
                {
                  currency: 'EUR',
                  count: kind === 'edit' ? 3 : 2,
                  cents: kind === 'edit' ? -2323 : -323,
                },
                { currency: 'USD', count: 1, cents: -4321 },
              ],
            },
          ],
          pageParams: [undefined],
        };
    const observer = new QueryObserver(client, {
      queryKey: key,
      staleTime: Infinity,
      queryFn: async () => {
        await readBlocked;
        return canonical;
      },
    });
    const unsubscribe = observer.subscribe(() => undefined);
    const fetch = vi.fn(
      () =>
        new Promise<Response>((done) => {
          finishWrite = done;
        }),
    );
    vi.stubGlobal('fetch', fetch);
    const { result, unmount } = renderHook(useLedgerWrites, {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    let writing!: Promise<unknown>;
    try {
      act(() => {
        writing = (
          kind === 'edit'
            ? result.current.patch.mutateAsync({ id: 'a', patch: { amountCents: -2000 } })
            : result.current.remove.mutateAsync({ id: 'a' })
        ).catch((error: unknown) => error);
      });
      await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      const pending = client.getQueryData<typeof before>(key)!;
      expect(pending.pages.map((page) => page.nativeTotalsPending)).toEqual([true, true]);
      expect(pending.pages.map((page) => page.nativeTotals)).toEqual([groups, groups]);
      expect(pending.pages[0]?.items.map((item) => item.amountCents)).toEqual(
        kind === 'edit' ? [-2000] : [],
      );
      await act(async () => {
        finishWrite(
          new Response(
            JSON.stringify(
              fail
                ? { error: 'invalid', message: 'Synthetic rejection' }
                : { groupId: 'synthetic-group', bookings: [] },
            ),
            { status: fail ? 422 : 200 },
          ),
        );
        await writing;
      });
      if (fail) {
        expect(client.getQueryData<typeof before>(key)?.pages[0]).toEqual(first);
        expect(
          client.getQueryData<typeof before>(key)?.pages[0]?.nativeTotalsPending,
        ).toBeUndefined();
      } else
        expect(client.getQueryData<typeof before>(key)?.pages[0]?.nativeTotalsPending).toBe(true);
      await act(async () => {
        finishRead();
      });
      await waitFor(() => expect(client.getQueryState(key)?.fetchStatus).toBe('idle'));
      await waitFor(() =>
        expect(client.getQueryData<typeof before>(key)?.pages[0]?.nativeTotals).toEqual(
          canonical.pages[0]?.nativeTotals,
        ),
      );
      expect(
        client.getQueryData<typeof before>(key)?.pages[0]?.nativeTotalsPending,
      ).toBeUndefined();
    } finally {
      finishRead();
      unsubscribe();
      unmount();
      client.clear();
    }
  },
);

it('keeps each booking pending until its own patch settles', async () => {
  const client = new QueryClient();
  const responses = new Map<string, (response: Response) => void>();
  vi.stubGlobal(
    'fetch',
    (path: string) =>
      new Promise<Response>((resolve) => {
        responses.set(path, resolve);
      }),
  );
  const { result, unmount } = renderHook(
    () => ({ patch: useLedgerWrites().patch, pending: usePendingBookingPatches() }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  try {
    act(() => result.current.patch.mutate({ id: 'booking-a', patch: { memo: 'Händler X' } }));
    await waitFor(() => expect(result.current.pending).toEqual(new Set(['booking-a'])));
    act(() => result.current.patch.mutate({ id: 'booking-b', patch: { memo: 'Händler Y' } }));
    await waitFor(() => expect(responses.size).toBe(2));
    expect(result.current.pending).toEqual(new Set(['booking-a', 'booking-b']));
    await act(async () => {
      responses.get('/api/bookings/booking-b')?.(Response.json({ groupId: 'synthetic-group' }));
    });
    await waitFor(() => expect(result.current.pending).toEqual(new Set(['booking-a'])));
    await act(async () => {
      responses.get('/api/bookings/booking-a')?.(Response.json({ groupId: 'synthetic-group' }));
    });
    await waitFor(() => expect(result.current.pending.size).toBe(0));
  } finally {
    unmount();
    client.clear();
  }
});
