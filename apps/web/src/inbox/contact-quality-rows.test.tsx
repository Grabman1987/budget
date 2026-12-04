// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ContactQualityRows } from './contact-quality-rows';

vi.mock('../shell/app-link', () => ({
  AppLink: ({ to, search, children, ...rest }: Record<string, unknown>) => (
    <a href={String(to)} data-search={JSON.stringify(search)} {...rest}>
      {children as never}
    </a>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const show = (gaps: unknown[]) => {
  vi.stubGlobal('fetch', async () => Response.json({ gaps }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ContactQualityRows />
    </QueryClientProvider>,
  );
};

it('lists contact bookings without payee or note, each linking to its booking', async () => {
  show([
    {
      bookingId: 'b1',
      splitId: 's1',
      date: '2026-10-03',
      contactName: 'Kontakt A',
      amountCents: -1250,
      missingPayee: true,
      missingNote: true,
    },
  ]);
  expect(
    await screen.findByRole('heading', { name: 'Kontakt-Buchungen ohne Empfänger oder Notiz' }),
  ).toBeTruthy();
  expect(screen.getByText(/Empfänger fehlt · Notiz fehlt/)).toBeTruthy();
  const link = screen.getByRole('link', { name: /Buchung öffnen: Kontakt A/ });
  expect(link.getAttribute('data-search')).toBe(JSON.stringify({ buchung: 'b1' }));
});

it('renders nothing when every contact booking is complete', async () => {
  const { container } = show([]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(container.textContent).toBe('');
});
