// @vitest-environment jsdom
import { createTestDatabase, schema } from '@budget/db';
import { sql } from 'drizzle-orm';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createLedgerApi } from '../../../server/src/api';
import { LiquidityWhatIf } from './liquidity-what-if';

vi.mock('../shell/app-link', () => ({
  AppLink: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

it('previews locally, drills into the closing balance and resets without writes (#1475)', async () => {
  const opened = createTestDatabase();
  const { db } = opened;
  const client = new QueryClient();
  try {
    db.insert(schema.account)
      .values({
        id: 'cash',
        name: 'Testkonto',
        type: 'checking',
        role: 'budget',
        onBudget: true,
        openingDate: '2027-01-01',
        openingBalanceCents: 10000,
        overdraftLimitCents: 50000,
      })
      .run();
    const api = createLedgerApi({
      db,
      today: () => '2027-01-10',
      stepUp: async (_c, next) => next(),
    });
    const changes = () => db.get(sql`select total_changes() as n`);
    const before = changes();
    const fetch = vi.fn((path: string, options?: RequestInit) =>
      api.request(path.replace(/^\/api/, ''), options),
    );
    vi.stubGlobal('fetch', fetch);
    HTMLDialogElement.prototype.showModal ??= function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function () {
      this.open = false;
    };
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const { container } = render(
      <QueryClientProvider client={client}>
        <LiquidityWhatIf horizon="35d" />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('Was wäre, wenn?'));
    const purchase = await screen.findByLabelText('Einmalige Ausgabe');
    const table = screen.getByRole('table', { name: 'Plan und Annahme' });
    const initial = table.textContent;
    fireEvent.change(purchase, { target: { value: '125,01' } });
    expect(screen.getByRole('status').textContent).toContain('−125,01 €');
    const row = within(table).getByRole('row', { name: /Endstand/ });
    expect(row.textContent).toContain('−25,01 €');
    expect(within(table).getByRole('row', { name: /Erster Tag im Minus/ }).textContent).toContain(
      '11.01.2027',
    );
    fireEvent.click(within(row).getAllByRole('button')[1]!);
    const dialog = container.querySelector('dialog')!;
    expect(dialog.textContent).toContain('Testkonto');
    expect(dialog.textContent).toContain('Annahme · Einmalige Ausgabe');
    expect(dialog.querySelector('tfoot')?.textContent).toContain('−25,01 €');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Schließen' }));
    fireEvent.click(screen.getByText('Zurücksetzen'));
    expect(table.textContent).toBe(initial);
    expect((purchase as HTMLInputElement).value).toBe('');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]![1]?.method).toBe('GET');
    expect(changes()).toEqual(before);
  } finally {
    cleanup();
    client.clear();
    opened.close();
    vi.unstubAllGlobals();
  }
});
