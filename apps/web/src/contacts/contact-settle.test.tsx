// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ContactSettle } from './contact-settle';
import { settleState, type SettleStatement } from './contact-settle-model';

const state = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../api/http', () => ({ request: state.request, queryString: () => '' }));

// Invented names and amounts.
const outlay = (splitId: string, date: string, remainingCents: number, categoryId: string | null) =>
  ({
    splitId,
    bookingId: `b-${splitId}`,
    date,
    amountCents: -remainingCents,
    memo: `Notiz ${splitId}`,
    payeeName: `Laden ${splitId}`,
    categoryId,
    remainingCents,
  }) as SettleStatement['outlays'][number];
const payment = (date: string, amountCents: number) =>
  ({
    splitId: `r-${date}`,
    bookingId: `rb-${date}`,
    date,
    amountCents,
    memo: null,
    bookingAmountCents: amountCents,
  }) as SettleStatement['movements'][number];
const statement = (extra: Partial<SettleStatement> = {}): SettleStatement => ({
  contact: { id: 'k1', name: 'Beispielkontakt' },
  balanceCents: 0,
  movements: [],
  outlays: [],
  creditChoices: [],
  ...extra,
});
const write = vi.fn(async (run: () => Promise<{ groupId: string }>) => {
  await run();
  return true;
});
function show(s: SettleStatement, unassigned: unknown[] = []) {
  state.request.mockImplementation(async (method: string, url: string) => {
    if (url.endsWith('/unassigned-receipts')) return { items: unassigned };
    if (url.includes('lookups'))
      return {
        categories: [
          { id: 'c-essen', name: 'Essen', class: 'need', kind: 'variable' },
          { id: 'c-geschenk', name: 'Geschenke', class: 'want', kind: 'variable' },
        ],
      };
    if (method === 'GET') return { accounts: [] };
    return { groupId: 'g1' };
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ContactSettle statement={s} write={write} />
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  state.request.mockReset();
  write.mockClear();
});
afterEach(cleanup);

it('model: open outlays newest first, a payment after an open outlay is short', () => {
  const s = settleState(
    statement({
      outlays: [outlay('a', '2027-01-03', 1000, null), outlay('b', '2027-01-12', 500, null)],
      movements: [payment('2027-01-15', 4000)],
      creditChoices: [
        { receiptSplitId: 'r1', remainingCents: 0, categoryId: null },
        { receiptSplitId: 'r2', remainingCents: 300, categoryId: 'c-essen' },
      ],
    }),
  );
  expect(s.open.map((o) => o.splitId)).toEqual(['b', 'a']);
  expect(s.openCents).toBe(1500);
  expect(s.short).toBe(true);
  expect(s.credits).toEqual([]);
  // A gift booking (booking amount 0) is not a payment.
  const gift = { ...payment('2027-01-16', 200), bookingAmountCents: 0 };
  expect(settleState(statement({ movements: [gift] })).lastPayment).toBeNull();
});

it('says that everything is settled', async () => {
  show(statement({ movements: [payment('2027-01-15', 4000)] }));
  expect(
    await screen.findByText('Alles ausgeglichen seit der Zahlung vom 15.01.2027.'),
  ).toBeTruthy();
});

it('lists what is missing after a payment and gifts the selection in one request', async () => {
  show(
    statement({
      balanceCents: 1500,
      outlays: [outlay('a', '2027-01-03', 1000, null), outlay('b', '2027-01-12', 500, 'c-essen')],
      movements: [payment('2027-01-15', 4000)],
    }),
  );
  const card = screen.getByTestId('contact-settle');
  expect(within(card).getByText(/Nach der Zahlung vom 15\.01\.2027 fehlen 15,00/)).toBeTruthy();
  const gift = within(card).getByRole('button', { name: 'Auswahl schenken' }) as HTMLButtonElement;
  expect(gift.disabled).toBe(true);
  fireEvent.click(within(card).getByRole('button', { name: 'Alle auswählen' }));
  // The advance needs a category; "Geschenke" is preselected once the categories are loaded.
  await waitFor(() =>
    expect(
      (within(card).getByLabelText('Kategorie für das Geschenk') as HTMLSelectElement).value,
    ).toBe('c-geschenk'),
  );
  fireEvent.click(within(card).getByRole('button', { name: /^Alles erlassen · 15,00/ }));
  await waitFor(() =>
    expect(state.request).toHaveBeenCalledWith('POST', '/api/contacts/k1/outlays/gifts', {
      items: [
        { outlaySplitId: 'b', amountCents: 500 },
        { outlaySplitId: 'a', amountCents: 1000 },
      ],
      categoryId: 'c-geschenk',
    }),
  );
});

it('offers a payment that is not assigned yet', async () => {
  show(statement({ balanceCents: 1000, outlays: [outlay('a', '2027-01-03', 1000, null)] }), [
    { bookingId: 'bx', date: '2027-01-18', amountCents: 1000, label: 'Beispielkontakt' },
  ]);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Als Rückzahlung von Beispielkontakt zuordnen' }),
  );
  await waitFor(() =>
    expect(state.request).toHaveBeenCalledWith(
      'POST',
      '/api/contacts/k1/unassigned-receipts/bx/assign',
    ),
  );
});

it('keeps a surplus as credit and offers to take it as a gift', async () => {
  show(
    statement({
      balanceCents: -1200,
      movements: [payment('2027-01-15', 4000)],
      creditChoices: [{ receiptSplitId: 'r1', remainingCents: 1200, categoryId: null }],
    }),
  );
  expect(screen.getByText(/hat 12,00 € mehr gezahlt, als offen war/)).toBeTruthy();
  expect(screen.getByText(/bleibt als Guthaben stehen/)).toBeTruthy();
  expect(
    screen.getByRole('button', { name: 'Stattdessen als Geschenk von Beispielkontakt annehmen' }),
  ).toBeTruthy();
});
