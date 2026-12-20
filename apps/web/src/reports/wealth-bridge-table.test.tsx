// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { request } from '../api/http';
import { wealthBridge, bridgeSummary } from '@budget/domain';
import { afterEach, expect, it, vi } from 'vitest';
import { BridgeTable } from './wealth-bridge-table';

vi.mock('../api/http', () => ({ request: vi.fn() }));
vi.mock('../shell/app-link', () => ({
  AppLink: ({
    to,
    search,
    children,
  }: {
    to: string;
    search?: { buchung: string };
    children: string;
  }) => <a href={search ? to + '?buchung=' + search.buchung : to}>{children}</a>,
}));
afterEach(cleanup);
it('shows a cent, debt warning and estimates, and opens the linked account adjustment', async () => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function () {
    this.removeAttribute('open');
  };
  const rows = wealthBridge(
    [
      { id: 'loan', type: 'loan', start: -500, end: 0 },
      { id: 'old', type: 'loan', start: -800, end: 0 },
      { id: 'new', type: 'loan', start: 0, end: -800 },
      { id: 'card', type: 'credit_card', start: 0, end: -599 },
    ],
    [
      { accountId: 'old', bookingId: 'close', cents: 800, kind: 'reconciliation' },
      { accountId: 'new', bookingId: 'draw', cents: -800, kind: 'booking' },
      {
        accountId: 'card',
        bookingId: 'correction',
        date: '2026-01-03',
        cents: -100,
        kind: 'reconciliation',
      },
    ],
    [],
  );
  vi.mocked(request).mockResolvedValue({
    from: '2025-12-31',
    to: '2026-01-31',
    names: { card: 'Karte B' },
    ...rows.corrections,
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BridgeTable
        period="2026-01..2026-01"
        bridge={{
          from: '2025-12-31',
          to: '2026-01-31',
          estimated: true,
          rows: bridgeSummary(rows),
        }}
      >
        <div />
      </BridgeTable>
    </QueryClientProvider>,
  );
  expect(screen.getByRole('status').textContent).toContain('kurzfristigen Schulden gestiegen');
  expect(screen.getByText(/teilweise geschätzt/)).toBeTruthy();
  expect(screen.getByRole('button', { name: /Differenz/ }).textContent).toContain('0,01');
  expect(screen.queryByText('Auslagen für Kontakte')).toBeNull();
  expect(
    screen.getByRole('button', { name: /Umschuldung und Kreditaufnahme/ }).textContent,
  ).toContain('0,00');
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Korrekturen/ }));
  const dialog = within(screen.getByRole('dialog', { name: 'Korrekturen' }));
  expect(dialog.getByText(/teilweise geschätzt/)).toBeTruthy();
  expect((await dialog.findByRole('link', { name: /Kontoabgleich/ })).getAttribute('href')).toBe(
    '/konten/buchungen?buchung=correction',
  );
  expect(request).toHaveBeenCalledWith(
    'GET',
    '/api/assets-debts-history/bridge?period=2026-01..2026-01&row=corrections',
  );
});
