// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@budget/ui';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AssignmentSummary, BookingAssignmentReview } from './review';

vi.mock('../budget/use-category-writes', () => ({
  useBudgetWrite: () => (run: () => Promise<unknown>) => run(),
}));
const rule = (categoryId: string | null | undefined) =>
  ({
    id: 'inbox-learn:synthetic',
    name: 'Synthetic shop',
    revision: 'r'.repeat(64),
    automatic: false,
    enabled: true,
    unavailable: null,
    match: { mode: 'all', conditions: [] },
    actions: { payeeId: 'payee', ...(categoryId === undefined ? {} : { categoryId }) },
  }) as never;
let client: QueryClient;
let reviewedOn: string | null;
let applied: unknown[];
let lookupsPending: boolean;
beforeEach(() => {
  reviewedOn = null;
  applied = [];
  lookupsPending = false;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    const path = String(url);
    if (options?.method === 'POST') {
      applied.push(JSON.parse(String(options.body)));
      return json({ groupId: 'g' });
    }
    if (path.includes('/assignment-rules/bookings/'))
      return json({ cleanup: {}, reviewedOn, suggestions: [rule('category')] });
    if (lookupsPending) return new Promise<Response>(() => undefined);
    if (path.endsWith('/payees'))
      return json({ payees: [{ id: 'payee', name: 'Synthetic shop' }] });
    if (path.endsWith('/accounts')) return json({ accounts: [] });
    return json({
      categories: [{ id: 'category', name: 'Synthetic category' }],
      groups: [],
      incomeTypes: [],
    });
  });
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});
const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
const wrap = (node: React.ReactNode) =>
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>{node}</ToastProvider>
    </QueryClientProvider>,
  );

it('names the category of a learned suggestion and never shows "Ohne Kategorie" for an unresolved id', async () => {
  wrap(<AssignmentSummary rule={rule('category')} />);
  await screen.findByText('Kategorie: Synthetic category');
  cleanup();
  wrap(<AssignmentSummary rule={rule('gone')} />);
  await screen.findByText('Kategorie: nicht verfügbar');
  expect(screen.queryByText(/Ohne Kategorie/)).toBeNull();
});

it('shows nothing like "Ohne Kategorie" while lookups are loading, but keeps an explicit null', async () => {
  lookupsPending = true;
  wrap(<AssignmentSummary rule={rule('category')} />);
  expect(screen.getByText('Kategorie: …')).toBeTruthy();
  expect(screen.queryByText(/Ohne Kategorie/)).toBeNull();
  cleanup();
  wrap(<AssignmentSummary rule={rule(null)} />);
  expect(screen.getByText('Kategorie: Ohne Kategorie / Zu verteilen')).toBeTruthy();
  cleanup();
  wrap(<AssignmentSummary rule={rule(undefined)} />);
  expect(screen.queryByText(/^Kategorie:/)).toBeNull();
});

it('applies a learned suggestion directly while the booking is not reviewed', async () => {
  wrap(<BookingAssignmentReview id="b1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Übernehmen' }));
  await waitFor(() =>
    expect(applied).toEqual([{ ruleId: 'inbox-learn:synthetic', revision: 'r'.repeat(64) }]),
  );
});

it('asks for the explicit release before applying to a booking confirmed in Prüfen', async () => {
  reviewedOn = '2026-10-02';
  wrap(<BookingAssignmentReview id="b1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Übernehmen' }));
  expect(screen.getByRole('alertdialog').textContent).toContain(
    'Diese Buchung wurde am 02.10.2026 in Prüfen bestätigt.',
  );
  expect(applied).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(applied).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Übernehmen' }));
  fireEvent.click(screen.getByRole('button', { name: 'Bearbeitung freigeben' }));
  await waitFor(() =>
    expect(applied).toEqual([
      { ruleId: 'inbox-learn:synthetic', revision: 'r'.repeat(64), release: true },
    ]),
  );
});
