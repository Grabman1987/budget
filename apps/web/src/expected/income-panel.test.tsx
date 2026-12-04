// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setAmountsHidden, ToastProvider } from '@budget/ui';
import { incomeQuery, incomeReceiptCandidatesQuery, type MonthIncome } from './api';
import { IncomeBody } from './income-panel';

// The fixture month is October 2026; links are only offered from the previous month on, so pin
// "today" inside that window instead of letting the test expire with the calendar.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-20T10:00:00Z'));
});

afterEach(() => {
  cleanup();
  setAmountsHidden(false);
  vi.useRealTimers();
});

function showOctoberIncome(closed = false, currency = 'EUR', proposal = false) {
  const month = '2026-10';
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const income: MonthIncome = {
    month,
    expectedCents: 30_000,
    receivedCents: 0,
    byIncomeType: [
      { incomeTypeId: 'salary', name: 'Gehalt', expectedCents: 30_000, receivedCents: 0 },
    ],
    byPayment: [
      {
        paymentId: 'synthetic-october-payment',
        occurrenceId: 'synthetic-october-occurrence',
        name: 'Gehalt',
        incomeTypeId: 'salary',
        incomeTypeName: 'Gehalt',
        dueDate: '2026-10-15',
        status: 'expected',
        expectedCents: 30_000,
        receivedCents: 0,
        bookingId: null,
      },
    ],
  };
  if (closed) {
    income.closedPayments = income.byPayment.map((line) => ({
      ...line,
      status: 'skipped',
      currency,
    }));
    income.byPayment = [];
    income.byIncomeType = [];
    income.expectedCents = 0;
  }
  client.setQueryData(
    incomeReceiptCandidatesQuery('synthetic-october-payment', '2026-10-15').queryKey,
    proposal
      ? [{ bookingId: 'test-receipt', date: '2026-10-14', amountCents: 30000, currency: 'EUR' }]
      : [],
  );
  client.setQueryData(incomeQuery(month).queryKey, income);
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <IncomeBody month={month} bookedCents={100_000} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

it('labels October expected receipts separately from budget-relevant plan-month inflows', () => {
  showOctoberIncome();

  expect(screen.getByText(/von erwartet 300,00 €.*Oktober 2026/)).toBeTruthy();
  expect(
    screen.getByText(/Zählt für Zu verteilen: 1\.000,00 € im Planmonat Oktober 2026/),
  ).toBeTruthy();
  expect(screen.getByText(/Erwartete Zahlungen sind Planwerte/)).toBeTruthy();
  expect(
    screen.getByText(/Zu verteilen zählt.*tatsächlich gebuchte Zuflüsse.*zugeordneten Planmonat/),
  ).toBeTruthy();
  expect(
    screen.getByText(
      /Heute zählt Haushaltseinnahmen nach Buchungsdatum.*Für nächsten Monat.*Folgemonat/,
    ),
  ).toBeTruthy();
});

it('retains an acknowledged receipt without a shortfall and respects amount privacy', () => {
  showOctoberIncome(true);
  expect(screen.getByRole('heading', { name: 'Bereits erhalten' })).toBeTruthy();
  expect(screen.queryByText(/Fehlbetrag|Minderbetrag/)).toBeNull();
  expect(screen.getByText(/von erwartet 0,00 €/)).toBeTruthy();
  expect(screen.getByText('Planwert 300,00 €')).toBeTruthy();
  expect(screen.queryByRole('list', { name: 'Erwartete Einnahmen des Monats' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Bereits erhalten' })).toBeNull();
  act(() => setAmountsHidden(true));
  expect(screen.getByText('Planwert ••• €')).toBeTruthy();
  expect(screen.queryByText(/300,00 €|1\.000,00 €/)).toBeNull();
});

it('shows a closed foreign occurrence in its original currency, never as euros', () => {
  showOctoberIncome(true, 'USD');
  expect(screen.getByText(/Planwert USD\s*300,00/)).toBeTruthy();
  expect(screen.queryByText('Planwert 300,00 €')).toBeNull();
  act(() => setAmountsHidden(true));
  expect(screen.getByText('Planwert ••• USD')).toBeTruthy();
});

it('keeps the scope explanation while amount privacy masks expected and booked values', () => {
  showOctoberIncome();
  expect(screen.getByRole('progressbar').getAttribute('max')).toBe('30000');
  act(() => setAmountsHidden(true));

  expect(screen.getByText(/Zählt für Zu verteilen:.*im Planmonat Oktober 2026/)).toBeTruthy();
  expect(screen.getByTestId('income-received').textContent).toBe('••• €');
  expect(screen.queryByText(/300,00 €|1\.000,00 €/)).toBeNull();
  expect(screen.queryByRole('progressbar', { hidden: true })).toBeNull();
  act(() => setAmountsHidden(false));
  expect(screen.getByRole('progressbar').getAttribute('max')).toBe('30000');
  expect(screen.getByRole('progressbar').getAttribute('value')).toBe('0');
});

it('does not show "0 von X" for a line linked to a booking that does not count this month', () => {
  const month = '2026-10';
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const line = {
    paymentId: 'synthetic-payment',
    occurrenceId: 'synthetic-occurrence',
    name: 'Gehalt',
    incomeTypeId: 'salary',
    incomeTypeName: 'Gehalt',
    dueDate: '2026-10-31',
    status: 'received' as const,
    expectedCents: 30_000,
    receivedCents: 0,
    bookingId: 'synthetic-booking',
  };
  const income: MonthIncome = {
    month,
    expectedCents: 30_000,
    receivedCents: 0,
    byIncomeType: [],
    byPayment: [line],
  };
  client.setQueryData(incomeQuery(month).queryKey, income);
  render(
    <QueryClientProvider client={client}>
      <IncomeBody month={month} />
    </QueryClientProvider>,
  );
  expect(screen.getByText(/Gebucht, zählt nicht in diesem Monat · erwartet 300,00 €/)).toBeTruthy();
  expect(screen.queryByText(/^von 300,00 €$/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Bereits erhalten' })).toBeNull();
});

it('offers the explicit dated receipt link with private amounts and keeps acknowledgment available', () => {
  showOctoberIncome(false, 'EUR', true);
  expect(screen.getByRole('button', { name: /Mit Zahlung vom.*300,00.*verknüpfen/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Bereits erhalten' })).toBeTruthy();
  act(() => setAmountsHidden(true));
  expect(screen.queryByRole('button', { name: /300,00/ })).toBeNull();
  expect(screen.getByRole('button', { name: /Mit Zahlung vom.*verknüpfen/ }).textContent).toContain(
    '•••',
  );
});
