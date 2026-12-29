/* @vitest-environment jsdom */
/* eslint-disable @typescript-eslint/no-explicit-any -- Synthetic API answers. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ToastProvider } from '@budget/ui';
import { AccountReminderRows } from '../heute/account-reminders';
import { ReconcileAllPage } from './reconcile-all-page';

vi.mock('./konten-frame', () => ({
  KontenFrame: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock('../shell/app-link', () => ({
  AppLink: ({ to, search, children, ...rest }: any) => (
    <a href={to} data-search={JSON.stringify(search)} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('./reconcile-panel', () => ({
  ReconcilePanel: ({ account, initialBalance, onClose }: any) => (
    <div role="dialog" aria-label={account.name}>
      <output>{String(initialBalance)}</output>
      <button onClick={onClose}>Zu</button>
    </div>
  ),
}));

const DAY = '2026-10-02';
const account = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: `Muster ${id}`,
  type: 'checking',
  onBudget: true,
  currency: 'EUR',
  sortOrder: 1,
  openingDate: '2026-01-01',
  closedAt: null,
  balanceCents: 0,
  lastReconciledOn: null,
  bankBalance: null,
  ...over,
});
const bank = (amountCents: number, effectiveDate = DAY) => ({
  amountCents,
  effectiveDate,
  currency: 'EUR',
});
const app = (accountId: string, booked: number, pending: Record<string, number> = {}) => ({
  accountId,
  bookedBalanceCents: booked,
  pendingIds: Object.keys(pending),
  pendingCents: Object.values(pending).reduce((a, b) => a + b, 0),
  openCount: 1,
});
let accounts: any[];
let rows: any[];
let writes: any[];
let answer: () => Response;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(`${DAY}T12:00:00+02:00`));
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  writes = [];
  answer = () => json({ groupId: 'g', accountCount: 1, reconciledCount: 1 }, 201);
  vi.stubGlobal('fetch', async (path: string, options: RequestInit = {}) => {
    if (options.method === 'POST') {
      writes.push([path, JSON.parse(String(options.body))]);
      return answer();
    }
    return path.startsWith('/api/accounts/reconciliation')
      ? json({ date: DAY, accounts: rows })
      : json({ asOf: DAY, accounts });
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const mount = async () => {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ToastProvider>
        <ReconcileAllPage />
      </ToastProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole('table');
  return userEvent.setup();
};
const rowOf = (id: string) => within(screen.getByTestId(`reconcile-all-${id}`));

it('shows one row per open account in group order with the matching action', async () => {
  accounts = [
    account('depot', { type: 'brokerage', onBudget: false, referenceAccountId: 'giro' }),
    account('p2p', { type: 'p2p', onBudget: false, manualValueCents: 5000 }),
    account('card', { type: 'credit_card', bankBalance: bank(-4000) }),
    account('giro', { bankBalance: bank(7000) }),
    account('old', { closedAt: '2026-09-01' }),
  ];
  rows = [app('giro', 10000, { a: -3000 }), app('card', -5000)];
  await mount();
  expect(
    screen.getAllByTestId(/^reconcile-all-/).map((row) => row.getAttribute('data-testid')),
  ).toEqual(['giro', 'card', 'depot', 'p2p'].map((id) => `reconcile-all-${id}`));
  // Pending bookings count as in the dialog; app minus bank.
  expect(rowOf('giro').getByText('0,00 €')).toBeTruthy();
  expect(rowOf('giro').getByRole('button', { name: 'Abgleichen: Muster giro' })).toBeTruthy();
  expect(rowOf('card').getByText('−10,00 €')).toBeTruthy();
  expect(rowOf('card').getByRole('button', { name: 'Ansehen: Muster card' })).toBeTruthy();
  expect(rowOf('depot').getByRole('button', { name: 'Bestände: Muster depot' })).toBeTruthy();
  expect(
    rowOf('p2p').getByRole('link', { name: 'Wert aktualisieren: Muster p2p' }).dataset['search'],
  ).toBe('{"pruefen":"value"}');
});

it('never counts an older bank balance; a typed one compares and reaches the dialog', async () => {
  accounts = [account('giro', { bankBalance: bank(10000, '2026-10-01') })];
  rows = [app('giro', 10000)];
  const user = await mount();
  const all = screen.getByRole('button', { name: 'Alle ohne Differenz abgleichen' });
  expect(rowOf('giro').getByText(/01\.10\. 100,00/)).toBeTruthy();
  expect(rowOf('giro').queryByRole('button', { name: /^Abgleichen/ })).toBeNull();
  expect((all as HTMLButtonElement).disabled).toBe(true);
  const field = rowOf('giro').getByRole('textbox', { name: 'Saldo laut Bank: Muster giro' });
  expect((field as HTMLInputElement).value).toBe('');
  expect(field.getAttribute('placeholder')).toBeNull();
  await user.type(field, '99,5');
  expect(rowOf('giro').getByText('+0,50 €')).toBeTruthy();
  await user.click(rowOf('giro').getByRole('button', { name: /^Ansehen/ }));
  expect(within(screen.getByRole('dialog')).getByText('99,50')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Zu' }));
  await user.clear(field);
  await user.type(field, '100');
  expect((all as HTMLButtonElement).disabled).toBe(false);
  await user.click(rowOf('giro').getByRole('button', { name: /^Abgleichen/ }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual([
    '/api/accounts/reconciliation',
    {
      date: DAY,
      accounts: [{ accountId: 'giro', statementBalanceCents: 10000, confirmBookingIds: [] }],
    },
  ]);
});

it('lists every account without a difference before one common write', async () => {
  accounts = [
    account('a', { bankBalance: bank(7000) }),
    account('b', { bankBalance: bank(1) }),
    account('c', { bankBalance: bank(500) }),
    account('d', { bankBalance: bank(0), lastReconciledOn: DAY }),
  ];
  rows = [
    app('a', 10000, { x: -3000 }),
    app('b', 2),
    app('c', 500),
    { ...app('d', 0), openCount: 0 },
  ];
  const user = await mount();
  expect(rowOf('d').getByText('Abgeglichen')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Alle ohne Differenz abgleichen' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
    'Muster a1 vorgemerkte bestätigen · 70,00 €',
    'Muster c5,00 €',
  ]);
  expect(writes).toEqual([]);
  await user.click(dialog.getByRole('button', { name: '2 Konten abgleichen' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0][1].accounts).toEqual([
    { accountId: 'a', statementBalanceCents: 7000, confirmBookingIds: ['x'] },
    { accountId: 'c', statementBalanceCents: 500, confirmBookingIds: [] },
  ]);
});

it('shows the new numbers after a refusal and never invents a zero', async () => {
  accounts = [account('a', { bankBalance: bank(500) }), account('b', { bankBalance: bank(0) })];
  rows = [app('a', 500)];
  answer = () => {
    rows = [app('a', 400)];
    return json({ error: 'conflict', message: 'Eine ausgewählte Buchung hat sich geändert.' }, 409);
  };
  const user = await mount();
  // No answer for b: no app balance, so no difference and nothing to confirm.
  expect(rowOf('b').getAllByText('–').length).toBeGreaterThan(1);
  await user.click(rowOf('a').getByRole('button', { name: /^Abgleichen/ }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(await rowOf('a').findByText('−1,00 €')).toBeTruthy();
});

it('names the quantity check in the reminder of a depot', () => {
  const reminder = (accountId: string, over = {}) => ({
    accountId,
    accountName: `Muster ${accountId}`,
    days: 40,
    action: 'reconcile' as const,
    ...over,
  });
  render(
    <AccountReminderRows items={[reminder('giro'), reminder('depot', { unitsCheck: true })]} />,
  );
  expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([
    'Kontostand prüfen',
    'Bestände prüfen',
  ]);
});

it('opens one table for two valued accounts and keeps the link for a single one (F25)', async () => {
  rows = [];
  const value = (id: string) =>
    account(id, { type: 'other_asset', hasHoldings: false, manualValueCents: 5_000 });
  accounts = [value('x')];
  await mount();
  expect(screen.getByRole('link', { name: 'Wert aktualisieren: Muster x' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Werte aktualisieren' })).toBeNull();
  cleanup();
  accounts = [value('x'), value('y')];
  const user = await mount();
  expect(screen.getByRole('button', { name: 'Werte aktualisieren' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Wert aktualisieren: Muster y' }));
  expect(screen.getByRole('dialog', { name: 'Werte aktualisieren' })).toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Neuer Wert: Muster y in EUR'),
  );
});
