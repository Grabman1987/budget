// @vitest-environment jsdom
import type { DepotHistoryPoint } from '@budget/db';
import type { WindowPerformance } from '@budget/domain';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { depotHistoryQuery } from './depot-history-api';
import { DepotHistory, usedHistory } from './depot-history';

vi.mock('../charts/use-element-width', () => ({ useElementWidth: () => [{ current: null }, 720] }));
afterEach(cleanup);

const row = (
  date: string,
  valueCents: number,
  investedCents: number,
  index: number | null,
): DepotHistoryPoint => ({ date, valueCents, investedCents, index });
const history = [
  row('2026-01-31', 0, 0, null),
  row('2026-02-01', 0, 0, null),
  row('2026-02-02', 100_000, 100_000, 100),
  row('2026-04-01', 80_000, 100_000, 80),
  row('2026-06-01', 170_000, 150_000, 120),
  row('2026-08-01', 130_000, 110_000, 120),
  row('2026-09-17', 132_000, 110_000, 122),
];
const performance = {
  startValueCents: 0,
  endValueCents: 132_000,
  contributionsCents: 110_000,
  gainCents: 22_000,
  ttwror: 0.22,
  maxDrawdown: -0.2,
} as WindowPerformance;

function show(rows = history, figures = performance) {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  client.setQueryData(depotHistoryQuery('depot', '1J').queryKey, {
    history: rows,
    performance: figures,
  });
  render(
    <QueryClientProvider client={client}>
      <DepotHistory accountId="depot" />
    </QueryClientProvider>,
  );
}
const svgLabels = () =>
  [...screen.getByTestId('depot-history-svg').querySelectorAll('text')].map((t) => t.textContent);

it('drops only the empty days before the depot was used', () => {
  expect(usedHistory(history).map((r) => r.date)[0]).toBe('2026-02-01');
  expect(usedHistory(history)).toHaveLength(6);
  expect(usedHistory(history.slice(2))).toHaveLength(5);
});

it('shows the figures, a labelled euro axis, the paid-in line and flow markers', () => {
  show();
  const figures = screen.getByTestId('depot-history-figures');
  expect(figures.textContent).toBe(
    'Wert1.320,00 €Eingezahlt1.100,00 €Gewinn im Zeitraum+220,00 €Rendite (zeitgewichtet)+22,00 %',
  );
  const svg = screen.getByTestId('depot-history-svg');
  const labels = svgLabels();
  expect(labels.filter((l) => l?.endsWith('€')).length).toBeGreaterThanOrEqual(3);
  expect(labels).toContain('500 €');
  expect(labels).toEqual(expect.arrayContaining(['01.02.26', '17.09.26', 'Jun']));
  expect(svg.querySelectorAll('.depot-history-paid')).toHaveLength(1);
  expect(svg.querySelectorAll('.depot-history-in')).toHaveLength(2);
  expect(svg.querySelectorAll('.depot-history-out')).toHaveLength(1);
});

it('reads value, paid-in capital and flow of a day with the keyboard', () => {
  show();
  const chart = screen.getByRole('group', { name: /Depotwert und Einzahlungen/ });
  fireEvent.focus(chart);
  fireEvent.keyDown(chart, { key: 'ArrowRight' });
  const readout = within(screen.getByRole('status'));
  expect(readout.getByText('02.02.2026')).toBeTruthy();
  expect(readout.getByText('Zufluss')).toBeTruthy();
  expect(readout.getAllByText('1.000,00 €')).toHaveLength(3);
});

it('labels a window that opens with holdings as paid in including the start value', () => {
  show(history.slice(3), { ...performance, startValueCents: 80_000, contributionsCents: 30_000 });
  expect(screen.getAllByText('Eingezahlt inkl. Startwert')).toHaveLength(2);
});

it('shows the return in percent around a labelled zero line with the largest fall', () => {
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Rendite' }));
  expect(screen.getByTestId('depot-history-figures').textContent).toContain(
    'Größter Rückgang−20,00 %',
  );
  const labels = svgLabels();
  expect(labels).toEqual(expect.arrayContaining(['0 %', '−20 %', '20 %']));
  expect(screen.getByTestId('depot-history-svg').querySelectorAll('.axis')).toHaveLength(1);
  expect(screen.queryByText('Zufluss')).toBeNull();
});

it('leaves out the markers when they would cover the line', () => {
  show(
    Array.from({ length: 60 }, (_, i) =>
      row(new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), 1000 * i, 1000 * i, 100),
    ),
  );
  const svg = screen.getByTestId('depot-history-svg');
  expect(svg.querySelectorAll('.depot-history-in')).toHaveLength(0);
  expect(svg.querySelectorAll('.depot-history-paid')).toHaveLength(1);
  expect(screen.queryByText('Zufluss')).toBeNull();
});
