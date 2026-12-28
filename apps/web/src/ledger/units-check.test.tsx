// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReconcilePanel } from './reconcile-panel';
import type { AccountRow } from './types';

const offerUndo = vi.hoisted(() => vi.fn());
vi.mock('./mutations', () => ({ useLedgerWrites: () => ({ offerUndo, remove: {}, bulk: {} }) }));
const sends: unknown[] = [];
let refuse = false;
const position = (securityId: string, name: string, unitsE8: number, accountId = 'depot') => ({
  securityId,
  name,
  quote: null,
  accounts: [{ accountId, unitsE8, valueCents: null, valueStatus: 'missing_price' }],
});
beforeEach(() => {
  sends.length = 0;
  refuse = false;
  offerUndo.mockReset();
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false;
  };
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options?: RequestInit) => {
      if (url.includes('/portfolio/positions'))
        return Response.json({
          asOf: '2026-09-30',
          positions: [
            position('fund', 'Fonds Muster', 123_450_000_000),
            position('coin', 'Krypto Muster', 12_345_678),
            position('other', 'Anderswo Muster', 5, 'other'),
          ],
        });
      sends.push([url, JSON.parse(options!.body as string)]);
      return refuse
        ? Response.json(
            { error: 'conflict', message: 'Es wurde nichts gespeichert.' },
            { status: 409 },
          )
        : Response.json({ result: { groupId: 'g', reconciledCount: 2 } }, { status: 201 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const show = async (over: Partial<AccountRow> = {}) => {
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ReconcilePanel
        open
        onClose={onClose}
        account={
          {
            id: 'depot',
            name: 'Depot Muster',
            type: 'brokerage',
            currency: 'EUR',
            balanceCents: 0,
            clearedCents: 0,
            openingDate: '2026-01-01',
            referenceAccountId: 'giro',
            ...over,
          } as AccountRow
        }
      />
    </QueryClientProvider>,
  );
  if (over.referenceAccountId !== null) await field('Fonds Muster');
  return onClose;
};
const field = (name: string) => screen.findByLabelText(`Stück beim Anbieter: ${name}`);
const type = async (name: string, value: string) =>
  fireEvent.change(await field(name), { target: { value } });
const button = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Bestände stimmen' });

it('compares German quantities with the app and confirms only when all agree', async () => {
  const onClose = await show();
  expect((await field('Fonds Muster')).getAttribute('value')).toBe('');
  expect(screen.queryByLabelText(/Anderswo/)).toBeNull();
  expect(screen.queryByText(/Bargeld im Depotkonto/)).toBeNull();
  expect(button().disabled).toBe(true);
  await type('Fonds Muster', '1.234,5');
  expect(button().disabled).toBe(true);
  await type('Krypto Muster', '0,12345679');
  expect(screen.getByText('Weicht ab: Krypto Muster')).toBeTruthy();
  expect(screen.getByText(/\+0,00000001/)).toBeTruthy();
  expect(button().disabled).toBe(true);
  await type('Krypto Muster', '0,12345678');
  expect(screen.getByText('Alle Stückzahlen stimmen überein')).toBeTruthy();
  fireEvent.click(button());
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(sends).toEqual([
    [
      '/api/accounts/depot/reconciliation/units',
      {
        date: '2026-09-30',
        units: [
          { securityId: 'fund', unitsE8: 123_450_000_000 },
          { securityId: 'coin', unitsE8: 12_345_678 },
        ],
      },
    ],
  ]);
  expect(offerUndo).toHaveBeenCalledWith(expect.stringContaining('2 Buchungen'), 'g');
});

it('treats an asset only the provider has as a difference until it is removed', async () => {
  await show({ balanceCents: 1234 });
  expect(screen.getByText(/Bargeld im Depotkonto: 12,34 €, noch nicht investiert/)).toBeTruthy();
  await type('Fonds Muster', '1234,5');
  await type('Krypto Muster', '0,12345678');
  fireEvent.click(screen.getByRole('button', { name: 'Weiterer Wert beim Anbieter' }));
  fireEvent.change(screen.getByLabelText('Name des weiteren Werts'), {
    target: { value: 'Neu Muster' },
  });
  await type('Neu Muster', '3');
  expect(screen.getByText('Weicht ab: Neu Muster')).toBeTruthy();
  expect(button().disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Neu Muster entfernen' }));
  expect(button().disabled).toBe(false);
});

it('shows the refusal of the server and stays open', async () => {
  refuse = true;
  const onClose = await show();
  await type('Fonds Muster', '1234,5');
  await type('Krypto Muster', '0,12345678');
  fireEvent.click(button());
  expect((await screen.findByRole('alert')).textContent).toBe('Es wurde nichts gespeichert.');
  expect(onClose).not.toHaveBeenCalled();
});

it('keeps the balance check for a depot without a settlement account', async () => {
  await show({ referenceAccountId: null });
  expect(screen.getByLabelText('Bargeld-Saldo (ohne Wertpapiere)')).toBeTruthy();
});
