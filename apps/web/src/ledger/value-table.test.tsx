// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '@budget/ui';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AccountRow } from './types';
import { ValueTableDialog } from './value-table';

const DAY = '2026-10-02';
const account = (id: string, over: Partial<AccountRow> = {}) =>
  ({
    id,
    name: `Muster ${id}`,
    type: 'other_asset',
    currency: 'EUR',
    openingDate: '2026-09-01',
    closedAt: null,
    hasHoldings: false,
    lastReconciledOn: null,
    manualValueCents: 10_000,
    lastValuedOn: '2026-09-20',
    ...over,
  }) as unknown as AccountRow;
let writes: unknown[];
let answer: () => Response;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
beforeEach(() => {
  writes = [];
  answer = () => json({ groupId: 'g', count: 2 });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal('fetch', async (path: string, options: RequestInit = {}) => {
    writes.push([options.method, path, JSON.parse(String(options.body))]);
    return answer();
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function mount(accounts: AccountRow[], focusId?: string) {
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <ValueTableDialog accounts={accounts} today={DAY} focusId={focusId} onClose={onClose} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), onClose };
}
const field = (id: string) =>
  screen.getByRole<HTMLInputElement>('textbox', { name: `Neuer Wert: Muster ${id} in EUR` });

it('lists only open manually valued accounts and sends only the filled rows', async () => {
  const { user, onClose } = mount(
    [
      account('a'),
      account('b', { type: 'p2p', lastValuedOn: null, manualValueCents: 0 }),
      account('c'),
      account('closed', { closedAt: '2026-09-30' }),
      account('bank', { type: 'checking' }),
      account('priced', { hasHoldings: true }),
      account('later', { openingDate: '2026-11-01' }),
    ],
    'b',
  );
  const rows = within(screen.getByRole('list')).getAllByRole('listitem');
  expect(rows).toHaveLength(3);
  expect(rows[0]!.textContent).toContain('100,00 €');
  // The old value is never proposed as the new one.
  expect(field('a').value).toBe('');
  await waitFor(() => expect(document.activeElement).toBe(field('b')));
  expect(screen.getByRole('button', { name: 'Werte speichern' }).hasAttribute('disabled')).toBe(
    true,
  );
  await user.type(field('a'), '98,5');
  await user.type(field('b'), '0');
  expect(rows[0]!.textContent).toContain('−1,50 €');
  await user.click(screen.getByRole('button', { name: '2 Werte speichern' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(writes).toEqual([
    [
      'PUT',
      '/api/accounts/valuations',
      {
        date: DAY,
        values: [
          {
            accountId: 'a',
            valueCents: 9_850,
            previousValueCents: 10_000,
            previousDate: '2026-09-20',
          },
          { accountId: 'b', valueCents: 0, previousValueCents: 0, previousDate: null },
        ],
      },
    ],
  ]);
  expect(screen.getByText('2 Werte aktualisiert.')).toBeTruthy();
});

it.each([
  ['-1', {}, 'Muster a: Der Wert darf nicht negativ sein.'],
  ['abc', {}, 'Muster a: Bitte einen gültigen Wert eingeben.'],
  ['1', { lastReconciledOn: DAY }, 'Muster a: Der Stichtag ist bereits festgeschrieben.'],
])('refuses %s with a reason and saves nothing', async (text, over, reason) => {
  const { user } = mount([account('a', over), account('b')]);
  await user.type(field('b'), '5');
  await user.type(field('a'), text);
  expect(screen.getByText(reason)).toBeTruthy();
  expect(screen.getByRole('button', { name: '2 Werte speichern' }).hasAttribute('disabled')).toBe(
    true,
  );
});

it('keeps the typed values and the reason when the server refuses', async () => {
  answer = () =>
    json({ error: 'conflict', message: 'Muster a: Der bisherige Wert hat sich.' }, 409);
  const { user, onClose } = mount([account('a'), account('b')]);
  await user.type(field('a'), '5');
  await user.click(screen.getByRole('button', { name: '1 Wert speichern' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Der bisherige Wert hat sich');
  expect(field('a').value).toContain('5');
  expect(onClose).not.toHaveBeenCalled();
});
