// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { wealthBridge } from '@budget/domain';
import { afterEach, expect, it, vi } from 'vitest';
import { BridgeTable } from './wealth-bridge-table';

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
it('shows a cent, debt warning and estimates, and opens the linked account adjustment', () => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function () {
    this.removeAttribute('open');
  };
  const rows = wealthBridge(
    [
      { id: 'loan', type: 'loan', start: -500, end: 0 },
      { id: 'card', type: 'credit_card', start: 0, end: -599 },
    ],
    [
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
  render(
    <BridgeTable
      bridge={{
        from: '2025-12-31',
        to: '2026-01-31',
        estimated: true,
        names: { loan: 'Kredit A', card: 'Karte B' },
        rows,
      }}
    >
      <div />
    </BridgeTable>,
  );
  expect(screen.getByRole('status').textContent).toContain('kurzfristigen Schulden gestiegen');
  expect(screen.getByText(/teilweise geschätzt/)).toBeTruthy();
  expect(screen.getByRole('button', { name: /Differenz/ }).textContent).toContain('0,01');
  fireEvent.click(screen.getByRole('button', { name: /Korrekturen/ }));
  const dialog = within(screen.getByRole('dialog', { name: 'Korrekturen' }));
  expect(dialog.getByText(/teilweise geschätzt/)).toBeTruthy();
  expect(dialog.getByRole('link', { name: /Kontoabgleich/ }).getAttribute('href')).toBe(
    '/konten/buchungen?buchung=correction',
  );
});
