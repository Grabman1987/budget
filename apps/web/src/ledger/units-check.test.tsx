// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReconcilePanel } from './reconcile-panel';
import type { AccountRow } from './types';

const offerUndo = vi.hoisted(() => vi.fn());
vi.mock('./mutations', () => ({ useLedgerWrites: () => ({ offerUndo, remove: {}, bulk: {} }) }));
// The trade form needs the router; here only what the check hands over and gets back counts.
vi.mock('../wealth/trade-panel', () => ({
  TradePanel: (props: {
    initial?: unknown;
    onSaved: (id: string) => void;
    onClose: () => void;
  }) => (
    <div role="dialog" aria-label="Handel">
      <output>{JSON.stringify(props.initial)}</output>
      <button onClick={() => props.onSaved('fresh')}>Speichern</button>
      <button onClick={props.onClose}>Verwerfen</button>
    </div>
  ),
}));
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

const reason = (name: string) => screen.getByLabelText<HTMLSelectElement>(`Grund: ${name}`);
const pick = (name: string, value: string) => fireEvent.change(reason(name), { target: { value } });

it('books differences only with a reason each and shows them before the click (F24)', async () => {
  await show();
  await type('Fonds Muster', '1234');
  await type('Krypto Muster', '0,12345679');
  const book = () =>
    screen.getByRole<HTMLButtonElement>('button', {
      name: /^\d+ Differenz(en)? buchen und abgleichen$/,
    });
  expect(button().disabled).toBe(true);
  const labels = (name: string) => [...reason(name).options].map((o) => o.text);
  expect(reason('Fonds Muster').value).toBe('');
  expect(labels('Fonds Muster')).toEqual([
    'Grund wählen',
    'Gebühr in Stück',
    'Sonstiges',
    'Fehlender Trade',
  ]);
  expect(labels('Krypto Muster')).toContain('Staking oder Bonus');
  expect(labels('Krypto Muster')).not.toContain('Gebühr in Stück');
  pick('Fonds Muster', 'fee');
  expect(book().disabled).toBe(true);
  pick('Krypto Muster', 'reward');
  const plan = screen.getByRole('region', { name: 'Wird gebucht' });
  expect(plan.textContent).toMatch(/30\.09\.2026 gebucht, Betrag 0/);
  expect(plan.textContent).toMatch(/Fonds Muster.*Auslieferung.*0,5.*Gebühr in Stück/);
  expect(plan.textContent).toMatch(/Krypto Muster.*Einlieferung.*0,00000001.*Staking oder Bonus/);
  fireEvent.click(book());
  await waitFor(() => expect(offerUndo).toHaveBeenCalled());
  expect(offerUndo.mock.calls[0]![0]).toContain('2 Differenzen gebucht');
  expect(sends).toEqual([
    [
      '/api/accounts/depot/reconciliation/units',
      {
        date: '2026-09-30',
        units: [
          {
            securityId: 'fund',
            unitsE8: 123_400_000_000,
            adjust: { reason: 'fee', appUnitsE8: 123_450_000_000 },
          },
          {
            securityId: 'coin',
            unitsE8: 12_345_679,
            adjust: { reason: 'reward', appUnitsE8: 12_345_678 },
          },
        ],
      },
    ],
  ]);
});

it('drops a reason that no longer fits the difference (F24)', async () => {
  await show();
  await type('Krypto Muster', '0,12345678');
  await type('Fonds Muster', '1234');
  pick('Fonds Muster', 'fee');
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: /1 Differenz buchen/ }).disabled,
  ).toBe(false);
  await type('Fonds Muster', '1235');
  expect(reason('Fonds Muster').value).toBe('');
  expect(button().disabled).toBe(true);
});

it('opens the trade form for a missing trade and never books that line itself (F24)', async () => {
  await show();
  await type('Fonds Muster', '1234,5');
  await type('Krypto Muster', '0,1');
  pick('Krypto Muster', 'trade');
  expect(button().disabled).toBe(true);
  expect(screen.queryByRole('region', { name: 'Wird gebucht' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Handel erfassen: Krypto Muster' }));
  expect(JSON.parse(screen.getByRole('status').textContent!)).toEqual({
    kind: 'sell',
    accountId: 'depot',
    securityId: 'coin',
    units: '0,02345678',
  });
  fireEvent.click(screen.getByRole('button', { name: 'Verwerfen' }));
  expect(reason('Krypto Muster').value).toBe('trade');
  await type('Krypto Muster', '0,12345678');

  // An asset the app does not hold has no other way out.
  fireEvent.click(screen.getByRole('button', { name: 'Weiterer Wert beim Anbieter' }));
  fireEvent.change(screen.getByLabelText('Name des weiteren Werts'), {
    target: { value: 'Neu Muster' },
  });
  await type('Neu Muster', '3');
  expect(screen.queryByLabelText('Grund: Neu Muster')).toBeNull();
  expect(button().disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Handel erfassen: Neu Muster' }));
  expect(JSON.parse(screen.getByRole('status').textContent!)).toEqual({
    kind: 'buy',
    accountId: 'depot',
    securityId: '',
    units: '3',
  });
  fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
  expect(screen.queryByLabelText('Name des weiteren Werts')).toBeNull();
  expect(sends).toEqual([]);
});
