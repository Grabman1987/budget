// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { UploadFlow } from './document-upload-flow';

vi.mock('../budget/use-category-writes', () => ({
  useBudgetWrite: () => (run: () => Promise<unknown>) => run(),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([true, false])(
  'previews the chosen account before confirming a CSV (marked %s)',
  async (marked) => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
    const posts: unknown[] = [];
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (path === '/api/accounts')
        return Response.json({
          accounts: [
            { id: 'a', name: marked ? 'Muster Tankkarte' : 'Karte', currency: 'EUR' },
            { id: 'b', name: 'Giro', currency: 'EUR' },
          ],
        });
      if (path.includes('/csv/')) {
        posts.push(JSON.parse(String(init?.body)));
        return Response.json(
          path.endsWith('confirm')
            ? { groupId: 'g' }
            : {
                token: 'preview',
                rows: [
                  {
                    date: '2025-01-02',
                    litres: '30,5',
                    amountCents: -4500,
                    verdict: 'new',
                    matches: [],
                  },
                  {
                    date: '2025-01-03',
                    litres: '40',
                    amountCents: -6000,
                    verdict: 'booked',
                    matches: [{ id: 'expense', date: '2025-01-04', amountCents: -5900 }],
                  },
                ],
              },
        );
      }
      return Response.json({ items: [] });
    });
    const close = vi.fn();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <UploadFlow open setOpen={close} accountId="b" />
      </QueryClientProvider>,
    );
    const file = new File(['synthetic'], 'log.csv', { type: 'text/csv' });
    Object.defineProperty(file, 'text', { value: async () => 'synthetic' });
    await user.upload(screen.getByLabelText('Dokument auswählen'), file);
    await screen.findByRole('option', { name: 'Giro' });
    const account = screen.getByLabelText('Konto für Tankungen') as HTMLSelectElement;
    expect(account.value).toBe(marked ? 'a' : '');
    if (!marked) await user.selectOptions(account, 'a');
    expect(posts).toEqual([]);
    await user.click(screen.getByText('Vorschau anzeigen'));
    expect((await screen.findByRole('link')).getAttribute('href')).toBe(
      '/konten/buchungen?konto=a&buchung=expense',
    );
    expect(posts).toEqual([{ accountId: 'a', csv: 'synthetic' }]);
    await user.selectOptions(account, 'b');
    expect(screen.queryByText('Neue Tankungen vormerken')).toBeNull();
    await user.click(screen.getByText('Vorschau anzeigen'));
    await user.click(await screen.findByText('Neue Tankungen vormerken'));
    expect(posts.at(-1)).toEqual({ accountId: 'b', csv: 'synthetic', token: 'preview' });
    expect(close).toHaveBeenCalledWith(false);
  },
);
