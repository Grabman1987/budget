// @vitest-environment jsdom
import { setAmountsHidden, ToastProvider } from '@budget/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ReconciliationChanges } from '../inbox/reconciliation-changes';
import { ReconciliationWarning } from './reconciliation-warning';

const WARNING =
  'Abgleich vom 01.09.2026: bestätigt 94,00 €, jetzt gebucht 144,00 € (Differenz +50,00 €). Ursache: Startsaldo am 05.10.2026 von 100,00 € auf 150,00 € geändert.';
const show = (body: unknown, node: ReactNode) => {
  const fetchMock = vi.fn<(url: string) => Promise<Response>>(async () => Response.json(body));
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ToastProvider>{node}</ToastProvider>
    </QueryClientProvider>,
  );
  return fetchMock;
};
afterEach(() => {
  act(() => setAmountsHidden(false));
  cleanup();
  vi.unstubAllGlobals();
});

it('shows the server warning on the account page and hides its amounts on request', async () => {
  const fetchMock = show(
    { warning: WARNING },
    <ReconciliationWarning account={{ id: 'a', lastReconciledOn: '2026-09-01' }} />,
  );
  expect((await screen.findByTestId('reconciliation-warning')).textContent).toBe(WARNING);
  expect(String(fetchMock.mock.calls[0]![0])).toContain('/api/accounts/a/reconciliation-warning');
  act(() => setAmountsHidden(true));
  const hidden = screen.getByTestId('reconciliation-warning').textContent;
  expect(hidden).not.toMatch(/\d,\d\d/);
  expect(hidden).toContain('Startsaldo am 05.10.2026');
});

it('stays silent while the balance agrees and asks nothing for an unchecked account', async () => {
  const agreed = show(
    { warning: null },
    <ReconciliationWarning account={{ id: 'a', lastReconciledOn: '2026-09-01' }} />,
  );
  await waitFor(() => expect(agreed).toHaveBeenCalled());
  expect(screen.queryByTestId('reconciliation-warning')).toBeNull();
  cleanup();
  const unchecked = show(
    { warning: WARNING },
    <ReconciliationWarning account={{ id: 'a', lastReconciledOn: null }} />,
  );
  expect(unchecked).not.toHaveBeenCalled();
});

it('lists opening changes in Prüfen and names an unlogged rest', async () => {
  show(
    {
      changes: {
        checkId: 'c',
        date: '2026-09-01',
        statementBalanceCents: 9400,
        currentBalanceCents: 14523,
        explainedCents: 5000,
        unexplainedCents: 123,
        openingChanges: [
          {
            at: '2026-10-05T10:00:00.000Z',
            field: 'balance',
            before: 10000,
            after: 14500,
            effectCents: 4500,
          },
          {
            at: '2026-10-05T10:00:00.000Z',
            field: 'date',
            before: '2026-01-01',
            after: '2026-03-01',
            effectCents: 500,
          },
        ],
        changes: [],
      },
    },
    <ReconciliationChanges accountId="a" />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Was hat sich geändert?' }));
  expect(
    await screen.findByText(/05\.10\.2026 · Startsaldo geändert · 100,00 € → 145,00 €/),
  ).toBeTruthy();
  expect(
    screen.getByText(/Stichtag des Startsaldos geändert · 01\.01\.2026 → 01\.03\.2026/),
  ).toBeTruthy();
  expect(screen.getByText(/davon 1,23 € nicht protokollierte Änderung/)).toBeTruthy();
  expect(screen.queryByText(/keine Buchung im geprüften Zeitraum/)).toBeNull();
});
