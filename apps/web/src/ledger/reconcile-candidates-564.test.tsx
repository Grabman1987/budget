// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../api/http';
import { ReconcileFlow } from './reconcile-panel';
import type { AccountRow, Category, ReconcileRow, ReconciliationPreview } from './types';

const writes = vi.hoisted(() => ({
  remove: { isPending: false, mutate: vi.fn() },
  bulk: { isPending: false, mutate: vi.fn() },
  offerUndo: vi.fn(),
}));
vi.mock('./mutations', () => ({ useLedgerWrites: () => writes }));
vi.mock('../shell/app-link', () => ({
  AppLink: ({ children }: { children: React.ReactNode }) => (
    <a href="/konten/buchungen">{children}</a>
  ),
}));
let preview: ReconciliationPreview;
let answer: { status: number; body: unknown } | null;
let warning: string | null;
let previews = 0;
const sends: unknown[] = [];
let categories: Category[] = [];
beforeEach(() => {
  vi.setSystemTime(new Date('2026-09-30T10:00:00Z'));
  localStorage.clear();
  categories = [];
  writes.remove.mutate.mockReset();
  writes.bulk.mutate.mockReset();
  sends.length = 0;
  previews = 0;
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  preview = {
    accountId: 'a',
    date: '2026-09-30',
    statementBalanceCents: 0,
    bookedBalanceCents: 0,
    pendingCents: 0,
    differenceCents: 0,
    toReconcileCount: 0,
    duplicates: [],
    pendingMatches: [],
    pendingBookings: [],
    confirmedBookings: [],
    missing: null,
  };
  answer = null;
  warning = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options?: RequestInit) => {
      let body: unknown = {};
      if (url.includes('/lookups')) body = { categories, groups: [], projects: [] };
      else if (url.endsWith('/reconciliation-warning')) body = { warning };
      else if (url.endsWith('/reconciliation/preview')) {
        previews++;
        body = { preview };
      } else if (url.endsWith('/reconciliation')) {
        sends.push(JSON.parse(options!.body as string));
        if (answer)
          return new Response(JSON.stringify(answer.body), {
            status: answer.status,
            headers: { 'content-type': 'application/json' },
          });
        body = {
          result: {
            groupId: 'synthetic-reconcile',
            adjustmentBookingId: null,
            differenceCents: 0,
            reconciledCount: 1,
          },
        };
      }
      return new Response(JSON.stringify(body), {
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const pendingRow = (
  id: string,
  amountCents: number,
  over: Partial<ReconcileRow & { blocked: 'reviewed' | null }> = {},
) => ({
  id,
  date: '2026-09-10',
  payeeName: `Synthetic ${id}`,
  transferId: null,
  transferAccountName: null,
  memo: null,
  amountCents,
  blocked: null,
  ...over,
});
const duplicate = {
  removeId: 'duplicate',
  keepId: 'original',
  date: '2026-09-10',
  payeeName: 'Synthetic duplicate',
  amountCents: -1234,
  explainsDifference: true,
};
const onDone = vi.fn();
const show = (
  monthClose?: Parameters<typeof ReconcileFlow>[0]['monthClose'],
  overrides: Partial<AccountRow> = {},
) => {
  onDone.mockReset();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const account = {
    id: 'a',
    name: 'Synthetic account',
    currency: 'EUR',
    type: 'checking',
    onBudget: true,
    openingDate: '2026-01-01',
    ...overrides,
  } as AccountRow;
  render(
    <QueryClientProvider client={client}>
      <ReconcileFlow account={account} {...(monthClose ? { monthClose } : {})} onDone={onDone} />
    </QueryClientProvider>,
  );
  return client;
};
const bank = (value: string) =>
  fireEvent.change(screen.getByLabelText('Saldo laut Bank'), { target: { value } });
const difference = () => screen.getByTestId('reconcile-difference').textContent;
const explanation = () => screen.getByTestId('reconcile-explanation').textContent;
const box = (id: string) =>
  within(screen.getByTestId(`reconcile-row-${id}`)).getByRole('checkbox') as HTMLInputElement;
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

it('preselects every pending booking and updates the difference at once, without a server call', async () => {
  preview.bookedBalanceCents = -2000;
  preview.pendingBookings = [pendingRow('p1', -1000), pendingRow('p2', -500)];
  show();
  await screen.findByTestId('reconcile-row-p1');
  expect([box('p1').checked, box('p2').checked]).toEqual([true, true]);
  expect(difference()).toContain('Differenz–');
  expect(button('Abgleichen').disabled).toBe(true);
  bank('-35');
  expect(difference()).toContain('0,00 € · stimmt überein');
  expect(difference()).toContain('App bestätigt −20,00 € · ausgewählt −15,00 € · Bank −35,00 €');
  expect(button('Abgleichen').disabled).toBe(false);
  fireEvent.click(box('p2'));
  // Positive: the app has more than the bank.
  expect(difference()).toContain('+5,00 €');
  expect(button('Abgleichen').disabled).toBe(true);
  expect(explanation()).toBe(
    'Synthetic p2 am 10.09., −5,00 €. Nicht ausgewählt, bei der Bank vielleicht schon gebucht.',
  );
  fireEvent.click(screen.getByRole('checkbox', { name: 'Alle vorgemerkten auswählen' }));
  expect(box('p2').checked).toBe(true);
  expect(previews).toBe(1);
  expect(sends).toEqual([]);
});

it('confirms the selected bookings and locks with one request', async () => {
  preview.bookedBalanceCents = -2000;
  preview.pendingBookings = [pendingRow('p1', -1000), pendingRow('p2', -500)];
  show();
  await screen.findByTestId('reconcile-row-p1');
  bank('-30');
  fireEvent.click(box('p2'));
  fireEvent.click(button('Abgleichen'));
  await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  expect(sends).toEqual([
    { date: '2026-09-30', statementBalanceCents: -3000, confirmBookingIds: ['p1'] },
  ]);
  expect(writes.offerUndo).toHaveBeenCalledWith(expect.any(String), 'synthetic-reconcile');
});

it('shows the new numbers after a 409 and keeps the dialog open', async () => {
  preview.pendingBookings = [pendingRow('p1', -1000)];
  show();
  await screen.findByTestId('reconcile-row-p1');
  bank('-10');
  answer = {
    status: 409,
    body: {
      error: 'conflict',
      message:
        'Eine ausgewählte Buchung hat sich inzwischen geändert. Es wurde nichts gespeichert.',
    },
  };
  preview = { ...preview, pendingBookings: [pendingRow('p1', -1100)] };
  fireEvent.click(button('Abgleichen'));
  expect((await screen.findByRole('alert')).textContent).toMatch(/geändert/);
  await waitFor(() => expect(difference()).toContain('−1,00 €'));
  expect(onDone).not.toHaveBeenCalled();
  expect(button('Abgleichen').disabled).toBe(true);
});

it('shows a booking the status change refuses with its reason and never selects it', async () => {
  preview.pendingBookings = [pendingRow('p1', -1000, { blocked: 'reviewed' })];
  show();
  const row = await screen.findByTestId('reconcile-row-p1');
  expect(row.textContent).toContain('In Prüfen bestätigt, zuerst freigeben');
  expect([box('p1').disabled, box('p1').checked]).toEqual([true, false]);
  bank('0');
  expect(difference()).toContain('stimmt überein');
  fireEvent.click(button('Abgleichen'));
  await waitFor(() => expect(sends).toEqual([{ date: '2026-09-30', statementBalanceCents: 0 }]));
});

it('names transfers by the other account', async () => {
  const transfer = { payeeName: null, transferId: 't', transferAccountName: 'Synthetic savings' };
  preview.pendingBookings = [pendingRow('p1', -1000, transfer), pendingRow('p2', 700, transfer)];
  show();
  expect((await screen.findByTestId('reconcile-row-p1')).textContent).toContain(
    'Umbuchung auf Synthetic savings',
  );
  expect(screen.getByTestId('reconcile-row-p2').textContent).toContain(
    'Umbuchung von Synthetic savings',
  );
  expect(screen.queryByText('Ohne Empfänger')).toBeNull();
});

it('names a duplicate, removes it only on request and then locks on a second one', async () => {
  preview = { ...preview, bookedBalanceCents: -2468, duplicates: [duplicate] };
  const client = show();
  const row = await screen.findByTestId('reconcile-duplicate-duplicate');
  bank('-12,34');
  expect(explanation()).toBe(
    'Vielleicht doppelt erfasst: Synthetic duplicate am 10.09., −12,34 €.',
  );
  expect(writes.remove.mutate).not.toHaveBeenCalled();
  fireEvent.click(within(row).getByRole('button', { name: /Doppelte Buchung entfernen/ }));
  expect(writes.remove.mutate.mock.calls[0]?.[0]).toEqual({ id: 'duplicate' });
  expect(sends).toEqual([]);
  preview = { ...preview, bookedBalanceCents: -1234, duplicates: [] };
  await client.invalidateQueries({ queryKey: ['ledger'] });
  await waitFor(() => expect(button('Abgleichen').disabled).toBe(false));
  fireEvent.click(button('Abgleichen'));
  await waitFor(() =>
    expect(sends).toEqual([{ date: '2026-09-30', statementBalanceCents: -1234 }]),
  );
});

it('removes a duplicate and locks in one step inside the month close', async () => {
  preview = {
    ...preview,
    bookedBalanceCents: -2468,
    duplicates: [duplicate],
    pendingBookings: [pendingRow('p1', -100)],
  };
  const confirm = vi.fn(async () => ({
    result: { groupId: 'g', reconciledCount: 1, adjustmentBookingId: null } as never,
  }));
  show({ asOf: '2026-09-30', confirm, onReload: vi.fn(), onBusy: vi.fn() });
  const row = await screen.findByTestId('reconcile-duplicate-duplicate');
  const remove = within(row).getByRole('button', {
    name: /entfernen und festschreiben/,
  }) as HTMLButtonElement;
  bank('-12');
  expect(remove.disabled).toBe(true);
  bank('-13,34');
  expect(remove.disabled).toBe(false);
  expect(screen.queryByRole('button', { name: /Bearbeiten/ })).toBeNull();
  fireEvent.click(remove);
  await waitFor(() =>
    expect(confirm).toHaveBeenCalledWith({
      date: '2026-09-30',
      statementBalanceCents: -1334,
      confirmBookingIds: ['p1'],
      removeBookingIds: ['duplicate'],
    }),
  );
  expect(writes.remove.mutate).not.toHaveBeenCalled();
});

it('requires a reload when the month close has changed', async () => {
  const onReload = vi.fn();
  show({
    asOf: '2026-09-30',
    confirm: vi.fn(async () => {
      throw new ApiError(409, 'stale_close', 'Der Abschlussstand hat sich geändert.');
    }),
    onReload,
    onBusy: vi.fn(),
  });
  await screen.findByTestId('reconcile-difference');
  bank('0');
  fireEvent.click(button('Abgleichen'));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Prüfung schließen und Abschluss neu laden' }),
  );
  expect(onReload).toHaveBeenCalledTimes(1);
  expect(button('Abgleichen').disabled).toBe(true);
});

it('explains a swapped sign, the last check, and otherwise says that nothing explains it', async () => {
  preview = {
    ...preview,
    bookedBalanceCents: -1000,
    confirmedBookings: [pendingRow('booked', -1000)],
  };
  warning = 'Synthetic warning. Ursache: Startsaldo geändert.';
  show(undefined, { lastReconciledOn: '2026-09-01' });
  await screen.findByTestId('reconcile-difference');
  bank('10');
  expect(explanation()).toBe(
    'Vielleicht mit falschem Vorzeichen erfasst: Synthetic booked am 10.09., −10,00 €.',
  );
  bank('10,01');
  await waitFor(() => expect(explanation()).toBe(warning));
  bank('0');
  expect(explanation()).toContain('In der App bestätigt, bei der Bank vielleicht nicht gebucht.');
});

it('says plainly when no single booking explains the difference', async () => {
  show();
  await screen.findByTestId('reconcile-difference');
  bank('3');
  expect(explanation()).toBe('Keine einzelne Buchung erklärt diese Differenz.');
});

it.each([
  [{ onBudget: true }, 'Zu verteilen'],
  [{ onBudget: false }, 'Ohne Kategorie'],
  [{ type: 'credit_card' }, 'Ohne Kategorie'],
] as const)(
  'books a difference off only as a second decision, with the canonical category for %j',
  async (overrides, label) => {
    localStorage.setItem('budget-reconcile-category:a', 'food');
    show(undefined, overrides);
    await screen.findByTestId('reconcile-difference');
    bank('-5');
    expect(screen.queryByRole('button', { name: 'Ausbuchen und abgleichen' })).toBeNull();
    fireEvent.click(button('Differenz ausbuchen …'));
    expect(document.activeElement).toBe(
      screen.getByRole('region', { name: 'Differenz ausbuchen' }),
    );
    expect((screen.getByLabelText('Kategorie für den Ausgleich') as HTMLInputElement).value).toBe(
      label,
    );
    expect(screen.getByTestId('reconcile-adjustment').textContent).toBe(
      `Neue Buchung: 30.09.2026 · Korrektur Kontoprüfung · ${label} · −5,00 €`,
    );
    expect(sends).toEqual([]);
    fireEvent.click(button('Ausbuchen und abgleichen'));
    await waitFor(() =>
      expect(sends).toEqual([
        {
          date: '2026-09-30',
          statementBalanceCents: -500,
          adjust: true,
          expectedAdjustmentCents: -500,
        },
      ]),
    );
  },
);

it('asks separately before a large difference and again when the amount changes', async () => {
  show();
  await screen.findByTestId('reconcile-difference');
  bank('100');
  fireEvent.click(button('Differenz ausbuchen …'));
  expect(screen.getByText(/Große Differenz/)).toBeTruthy();
  expect(button('Ausbuchen und abgleichen').disabled).toBe(true);
  fireEvent.click(screen.getByLabelText('+100,00 € trotzdem ausbuchen'));
  expect(button('Ausbuchen und abgleichen').disabled).toBe(false);
  bank('101');
  expect(button('Ausbuchen und abgleichen').disabled).toBe(true);
  fireEvent.click(screen.getByLabelText('+101,00 € trotzdem ausbuchen'));
  fireEvent.click(button('Ausbuchen und abgleichen'));
  await waitFor(() =>
    expect(sends).toEqual([
      {
        date: '2026-09-30',
        statementBalanceCents: 10_100,
        adjust: true,
        expectedAdjustmentCents: 10_100,
        confirmLargeDifference: true,
      },
    ]),
  );
});
