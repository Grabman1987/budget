// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@budget/ui';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BankBookingRow } from './bank-booking-row';
import type { InboxBooking } from './api';

vi.mock('../budget/use-category-writes', () => ({
  useBudgetWrite: () => (run: () => Promise<unknown>) => run(),
}));
const base: InboxBooking = {
  type: 'booking',
  id: 'booking:b1',
  bookingId: 'b1',
  kind: 'uncategorized',
  urgent: false,
  date: '2026-10-15',
  accountName: 'Konto Beispiel',
  payeeName: null,
  memo: 'SHOP BEISPIEL PAYMENTS EUROPE',
  amountCents: -1500,
  currency: 'EUR',
  status: 'pending',
  source: 'bank',
  missingSplits: 1,
  suggestion: {
    payeeId: 'p1',
    payeeName: 'Shop Beispiel',
    categoryId: 'c1',
    categoryName: 'Haushalt',
    basis: 'häufigste Kategorie (3 von 4 Buchungen, 12 Monate)',
    singleSplit: true,
  },
};
const confirm = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: /^Buchung bestätigen/ });
let client: QueryClient;
let matchBody: object;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  matchBody = { merge: [], transfers: [], suggestions: [] };
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(JSON.stringify(matchBody), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  );
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

function renderRow(item: InboxBooking) {
  const onConfirmInline = vi.fn();
  const onEdit = vi.fn();
  const onConfirmed = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <table>
          <tbody>
            <BankBookingRow
              item={item}
              selected={false}
              onSelect={undefined}
              onPrepared={() => undefined}
              onEdit={onEdit}
              onConfirmed={onConfirmed}
              onConfirmInline={onConfirmInline}
              busy={false}
            />
          </tbody>
        </table>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { onConfirmInline, onEdit, onConfirmed };
}

it('shows the proposed category and confirms both fields with one patch', () => {
  const { onConfirmInline } = renderRow(base);
  expect(screen.getByRole('button', { name: 'Empfänger ändern: Shop Beispiel' })).toBeTruthy();
  expect(screen.getByText('SHOP BEISPIEL PAYMENTS EUROPE')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Bestätigen' })).toBeNull();
  expect(document.querySelector('.bank-v1-category')).toBeNull();
  expect(screen.getByRole('button', { name: 'Haushalt' })).toBeTruthy();
  expect(confirm().closest('td')?.className).toBe('bank-v1-action');
  fireEvent.click(confirm());
  expect(onConfirmInline).toHaveBeenCalledWith('b1', {
    status: 'confirmed',
    acceptInReview: true,
    payeeId: 'p1',
    splits: [{ amountCents: -1500, categoryId: 'c1' }],
  });
});

it('disables confirmation while no category is known', () => {
  const { onConfirmInline } = renderRow({
    ...base,
    suggestion: { ...base.suggestion!, categoryId: null, categoryName: null, basis: null },
  });
  expect(confirm().disabled).toBe(true);
  const open = screen.getByRole('button', { name: 'Kategorie wählen' });
  expect(confirm().getAttribute('title')).toBe('Kategorie wählen, um zu bestätigen.');
  fireEvent.click(open);
  expect(onConfirmInline).not.toHaveBeenCalled();
});

it('disables confirmation for a booking with several splits', () => {
  renderRow({ ...base, suggestion: { ...base.suggestion!, singleSplit: false } });
  const pill = confirm();
  expect(pill.disabled).toBe(true);
  expect(pill.title).toBe('Mehrere Teilbuchungen. Bitte im Formular bearbeiten.');
});

it('opens the form with the row choices from a background click or Enter', () => {
  const { onEdit } = renderRow(base);
  fireEvent.click(screen.getByText('Konto Beispiel'));
  fireEvent.keyDown(screen.getByTestId('inbox-row'), { key: 'Enter' });
  expect(onEdit).toHaveBeenCalledTimes(2);
  expect(onEdit).toHaveBeenCalledWith('b1', {
    payeeId: 'p1',
    payeeName: 'Shop Beispiel',
    categoryId: 'c1',
    categoryName: 'Haushalt',
  });
});

it('prefills a unique merge without adding any action controls', async () => {
  matchBody = {
    merge: [{ id: 'm1', date: '2026-10-14', accountName: 'Konto Beispiel', amountCents: -1500 }],
    transfers: [],
    suggestions: [],
    groupId: 'synthetic-group',
  };
  renderRow(base);
  await screen.findByRole('button', { name: /Mit Buchung zusammenführen/ });
  expect(confirm().disabled).toBe(false);
  expect(confirm().closest('td')?.querySelectorAll('button')).toHaveLength(1);
});

it('offers an open invoice as a choice without preselecting it (#1467)', async () => {
  matchBody = {
    merge: [],
    transfers: [],
    invoices: [
      {
        id: 'inv1',
        date: '2026-09-20',
        accountName: 'Konto Beispiel',
        memo: null,
        payeeName: 'Versand Beispiel',
        amountCents: -5000,
        refundCents: 3500,
        bookedRefundCents: 3500,
      },
    ],
    suggestions: [],
  };
  renderRow(base);
  // The learned category stays the proposal; the invoice is only one more option.
  await waitFor(() => expect(screen.getByRole('button', { name: 'Haushalt' })).toBeTruthy());
  expect(screen.queryByRole('button', { name: /Rechnung begleichen/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Haushalt' }));
  expect(
    await screen.findByText(/Rechnung begleichen: Versand Beispiel · .* · Erstattung 35,00/),
  ).toBeTruthy();
  // A refund of this payee booked on its own would count twice (#1477).
  expect(screen.getByText(/Gutschrift 35,00.* schon gebucht/)).toBeTruthy();
});

it('proposes a card bill as a transfer to the card and applies it through the guarded apply route (#1319)', async () => {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(
      JSON.stringify({ merge: [], transfers: [], suggestions: [], groupId: 'g' }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    );
  });
  const { onConfirmInline } = renderRow({
    ...base,
    amountCents: -123456,
    suggestion: {
      payeeId: null,
      payeeName: null,
      categoryId: null,
      categoryName: null,
      basis: null,
      singleSplit: true,
      transfer: {
        ruleId: 'card-settlement:card1',
        revision: 'r'.repeat(64),
        accountId: 'card1',
        label: 'Kartenabrechnung → Umbuchung auf Karte Muster',
      },
    },
  });
  // No category pill is offered for a card bill.
  expect(screen.queryByRole('button', { name: 'Kategorie wählen' })).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Kartenabrechnung → Umbuchung auf Karte Muster' }),
  ).toBeTruthy();
  expect(confirm().getAttribute('aria-label')).toContain('1.234,56');
  fireEvent.click(confirm());
  await waitFor(() =>
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({
      url: '/api/assignment-rules/bookings/b1/apply',
      body: { ruleId: 'card-settlement:card1', revision: 'r'.repeat(64), confirm: true },
    }),
  );
  expect(onConfirmInline).not.toHaveBeenCalled();
});

it('waits for the check after changing or clearing the proposed category', async () => {
  matchBody = {
    ...matchBody,
    accounts: [],
    payees: [],
    groups: [{ id: 'group', name: 'Gruppe X' }],
    categories: [
      {
        id: 'c2',
        name: 'Kategorie X',
        groupId: 'group',
        kind: 'variable',
        class: 'need',
        hiddenAt: null,
        sortOrder: 1,
      },
    ],
  };
  const { onConfirmInline } = renderRow(base);
  fireEvent.click(screen.getByRole('button', { name: 'Haushalt' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Kategorie X' }));
  expect(onConfirmInline).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Zuordnung entfernen' }));
  expect(confirm().disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Kategorie wählen' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Kategorie X' }));
  fireEvent.click(confirm());
  expect(onConfirmInline).toHaveBeenCalledWith(
    'b1',
    expect.objectContaining({
      splits: [{ amountCents: -1500, categoryId: 'c2' }],
    }),
  );
});

it('offers only open same-currency destination accounts, including credit cards', async () => {
  const calls: unknown[] = [];
  matchBody = {
    ...matchBody,
    groups: [],
    categories: [],
    payees: [],
    accounts: [
      { id: 'a', name: 'Konto A', currency: 'EUR', closedAt: null },
      { id: 'b', name: 'Konto B', currency: 'EUR', closedAt: null, type: 'credit_card' },
      { id: 'c', name: 'Konto C', currency: 'USD', closedAt: null },
      { id: 'd', name: 'Konto D', currency: 'EUR', closedAt: '2026-09-01' },
    ],
  };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') calls.push([String(url), JSON.parse(String(init.body))]);
    return Response.json(init?.method === 'POST' ? { groupId: 'group' } : matchBody);
  });
  const { onConfirmed } = renderRow({ ...base, accountId: 'a' });
  fireEvent.click(screen.getByRole('button', { name: 'Haushalt' }));
  await screen.findByRole('option', { name: 'Konto B' });
  const input = screen.getByRole('combobox', { name: 'Kategorie' });
  fireEvent.change(input, { target: { value: 'Konto B' } });
  fireEvent.blur(input);
  expect(calls).toEqual([]);
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: 'umbuch' } });
  const card = await screen.findByRole('option', { name: 'Konto B' });
  expect(screen.getByText('Konten')).toBeTruthy();
  for (const name of ['Konto A', 'Konto C', 'Konto D'])
    expect(screen.queryByRole('option', { name })).toBeNull();
  fireEvent.click(card);
  expect(calls).toEqual([]);
  fireEvent.click(confirm());
  await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith('b1', true));
  expect(calls).toEqual([['/api/bookings/b1/transfer', { targetAccountId: 'b' }]]);
});

it('saves a ready-to-assign inflow with its income type in the same patch', async () => {
  matchBody = {
    ...matchBody,
    categories: [],
    groups: [],
    accounts: [],
    payees: [],
    incomeTypes: [{ id: 'synthetic-income', name: 'Geschenk' }],
  };
  const { onConfirmInline } = renderRow({ ...base, amountCents: 1500 });
  fireEvent.click(screen.getByRole('button', { name: 'Haushalt' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Kategorie' }), {
    target: { value: 'zu verteilen' },
  });
  fireEvent.click(await screen.findByRole('option', { name: 'Geschenk' }));
  expect(onConfirmInline).not.toHaveBeenCalled();
  fireEvent.click(confirm());
  expect(onConfirmInline).toHaveBeenCalledWith('b1', {
    status: 'confirmed',
    acceptInReview: true,
    payeeId: 'p1',
    splits: [{ amountCents: 1500, categoryId: null, incomeTypeId: 'synthetic-income' }],
  });
});

it('releases a row that was confirmed earlier without a category when the owner checks it', async () => {
  matchBody = { ...matchBody, reviewedOn: '2026-10-16' };
  const { onConfirmInline } = renderRow({ ...base, status: 'confirmed' });
  await waitFor(() => expect(confirm().disabled).toBe(false));
  await new Promise((resolve) => setTimeout(resolve, 50));
  fireEvent.click(confirm());
  await waitFor(() =>
    expect(onConfirmInline).toHaveBeenCalledWith('b1', {
      payeeId: 'p1',
      unlockReconciled: true,
      splits: [{ amountCents: -1500, categoryId: 'c1' }],
    }),
  );
});
