// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';
import { BookingTable } from './booking-table';
import { accountsQuery, lookupsQuery } from './queries';
import type { ListedBooking } from './types';
import { plainKeyBlocked, useCaptureShortcut } from '../shell/capture-shortcut';

const navigate = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<object>()),
  useNavigate: () => navigate,
}));
const patch = vi.hoisted(() => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }));
vi.mock('./mutations', () => ({ useLedgerWrites: () => ({ patch }) }));

const booking = (id: string): ListedBooking => ({
  id,
  accountId: 'account',
  accountName: 'Giro Muster',
  date: '2026-10-02',
  amountCents: -1234,
  payeeId: null,
  payeeName: 'Laden Muster',
  memo: null,
  status: 'confirmed',
  flag: null,
  transferId: null,
  transferAccountId: null,
  transferAccountName: null,
  projectId: null,
  currency: 'EUR',
  originalAmountCents: null,
  originalCurrency: null,
  balanceAfterCents: 98766,
  splits: [
    {
      id: `split-${id}`,
      categoryId: 'a',
      categoryName: 'Google Muster',
      amountCents: -1234,
      memo: null,
      contactId: null,
      incomeTypeId: null,
      transferId: null,
    },
  ],
});

function Shortcut() {
  useCaptureShortcut();
  return null;
}

beforeEach(() => {
  navigate.mockClear();
  patch.mutate.mockClear();
});

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  client.setQueryData(lookupsQuery().queryKey, {
    groups: [{ id: 'g', name: 'Gruppe', sortOrder: 1 }],
    categories: [
      { id: 'a', name: 'Google Muster', groupId: 'g', kind: 'spend', class: 'need', sortOrder: 1 },
      { id: 'b', name: 'Geschenke', groupId: 'g', kind: 'spend', class: 'want', sortOrder: 2 },
    ],
    projects: [],
    incomeTypes: [],
    contacts: [],
    institutions: [],
  });
  client.setQueryData(accountsQuery().queryKey, {
    asOf: '2026-10-18',
    accounts: [],
    netWorthEurCents: 0,
    missingFxCurrencies: [],
    missingPriceSecurityIds: [],
  });
  const onOpen = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <Shortcut />
      <BookingTable
        items={[booking('one'), booking('two'), booking('three')]}
        caption="Register"
        variant="account"
        onOpen={onOpen}
      />
      <button type="button">Danach</button>
    </QueryClientProvider>,
  );
  const cell = () => screen.getAllByRole('button', { name: /^Kategorie ändern/ })[0]!;
  expect(screen.queryByRole('combobox')).toBeNull();
  fireEvent.click(cell());
  const input = screen.getByRole('combobox', { name: 'Kategorie für Laden Muster am 02.10.' });
  return { cell, input, onOpen };
}

it('F27: typing only filters, Enter saves once and the cell has the focus again', () => {
  const { cell, input, onOpen } = open();
  expect(document.activeElement).toBe(input);
  for (const text of ['G', 'Ge', 'Gesch']) {
    fireEvent.keyDown(input, { key: text.at(-1)! });
    fireEvent.change(input, { target: { value: text } });
    expect(patch.mutate).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  }
  fireEvent.keyDown(input, { key: 'n' });
  expect(navigate).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(patch.mutate).toHaveBeenCalledTimes(1);
  expect(patch.mutate.mock.calls[0]![0]).toMatchObject({
    id: 'one',
    patch: { splits: [{ categoryId: 'b', amountCents: -1234 }] },
  });
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(document.activeElement).toBe(cell());
  expect(onOpen).not.toHaveBeenCalled();
});

it.each(['Gesch', 'Geschenke', ''])(
  'Esc and leaving the field save nothing (typed "%s")',
  (text) => {
    const { cell, input } = open();
    fireEvent.change(input, { target: { value: text } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(document.activeElement).toBe(cell());
    fireEvent.click(cell());
    fireEvent.change(screen.getByRole('combobox'), { target: { value: text } });
    act(() => screen.getByRole('button', { name: 'Danach' }).focus());
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(patch.mutate).not.toHaveBeenCalled();
  },
);

it('keeps "ohne Kategorie" and "Neue Kategorie …" reachable and mounts one combobox only', () => {
  const { input } = open();
  expect(screen.getAllByRole('combobox')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Neue Kategorie …' })).toBeTruthy();
  expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(3);
  fireEvent.click(screen.getByRole('option', { name: 'ohne Kategorie' }));
  expect(input.isConnected).toBe(false);
  expect(patch.mutate.mock.calls[0]![0]).toMatchObject({
    patch: { splits: [{ categoryId: null }] },
  });
});

it('blocks plain shortcut keys in every control that takes keys and behind a dialog', () => {
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div id="probe"><input /><textarea></textarea><select></select>
     <div contenteditable="true"><b>x</b></div><div role="combobox"></div>
     <ul role="listbox"><li>x</li></ul></div><p id="page">x</p>`,
  );
  for (const node of document.querySelectorAll('#probe > *, #probe b, #probe li'))
    expect(plainKeyBlocked(node), node.outerHTML).toBe(true);
  const page = document.getElementById('page')!;
  expect(plainKeyBlocked(page)).toBe(false);
  expect(plainKeyBlocked(document.body)).toBe(false);
  document.body.insertAdjacentHTML('beforeend', '<dialog open></dialog>');
  expect(plainKeyBlocked(page)).toBe(true);
  document.querySelector('dialog')!.remove();
});
