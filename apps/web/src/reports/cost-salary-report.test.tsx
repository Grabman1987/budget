// @vitest-environment jsdom
import { costSalaryReport, type CostSalaryFact } from '@budget/domain';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findReport } from '../nav/reports-catalog';
import {
  coverageText,
  gapText,
  pointsText,
  selectionFrom,
  statementText,
} from './cost-salary-model';
import { CostSalaryReport } from './cost-salary-report';

const state = vi.hoisted(() => ({ search: {} as Record<string, unknown>, request: vi.fn() }));
vi.mock('../api/http', async (original) => ({
  ...(await original<object>()),
  request: state.request,
}));
vi.mock('@tanstack/react-router', () => ({
  useSearch: () => state.search,
  useLocation: () => ({ pathname: '/reports/kosten-gehalt', searchStr: '', hash: '' }),
  useParams: () => ({ reportId: 'kosten-gehalt' }),
  useNavigate: () => (to: { search: (p: Record<string, unknown>) => Record<string, unknown> }) => {
    state.search = to.search(state.search);
  },
}));
vi.mock('../shell/app-link', () => ({
  AppLink: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock('../charts/use-element-width', () => ({ useElementWidth: () => [{ current: null }, 900] }));

// Invented figures: own share 28,0 % in 2031, 22,9 % in 2032, a running 2033 with a gap in February.
const months = ['2031', '2032', '2033'].flatMap((y) =>
  Array.from({ length: y === '2033' ? 3 : 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, '0')}`),
);
const facts = months.flatMap((m): CostSalaryFact[] => [
  ...(m === '2033-02' ? [] : [{ date: `${m}-15`, role: 'salary' as const, cents: 300_000 }]),
  { date: `${m}-03`, role: 'cost', cents: 120_000 },
  { date: `${m}-02`, role: 'contribution', cents: m.startsWith('2031') ? 36_000 : 51_300 },
]);
const result = costSalaryReport({ facts, months, specialMonths: new Set(), today: '2033-03-20' });
const answer = (selected: string[], unknownCategories = 0) => ({
  ...result,
  period: 'Alles',
  asOf: '2033-03-20',
  firstMonth: '2031-01',
  categories: [
    { id: 'a', name: 'Wohnen', groupName: 'Fix', fixed: true },
    { id: 'b', name: 'Freizeit', groupName: 'Variabel', fixed: false },
  ],
  selected,
  unknownCategories,
  hints: [{ hint: 'unassigned', count: 1, cents: 2_200 }],
});

const report = findReport('kosten-gehalt')!;
const meta = {
  title: report.name,
  area: 'reports',
  register: 'monat',
  fills: '',
  spec: '',
} as never;
const view = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CostSalaryReport report={report} meta={meta} />
    </QueryClientProvider>,
  );

beforeEach(() => {
  localStorage.clear();
  state.search = {};
  state.request.mockReset();
});
afterEach(cleanup);

describe('page', () => {
  it('asks for a selection first and offers the fixed categories', async () => {
    state.request.mockResolvedValue(answer([]));
    view();
    const picker = await screen.findByTestId('cost-salary-selection');
    expect(picker.hasAttribute('open')).toBe(true);
    const fixed = within(picker).getByRole('group', { name: 'Fixe Kosten' });
    expect(within(fixed).getAllByRole('checkbox')).toHaveLength(1);
    expect(screen.getByText(/Wähle eine oder mehrere Kategorien/)).toBeTruthy();
    expect(screen.queryByText('Normaler Monat')).toBeNull();
    fireEvent.click(within(fixed).getByRole('checkbox', { name: 'Wohnen' }));
    expect(state.search['kategorien']).toEqual(['a']);
    expect(localStorage.getItem('budget.reports.cost-salary.categories')).toBe('a');
  });

  it('restores the remembered selection only without one in the link', async () => {
    localStorage.setItem('budget.reports.cost-salary.categories', 'b');
    state.request.mockResolvedValue(answer(['a']));
    state.search = { kategorien: ['a'] };
    view();
    await screen.findByText('Normaler Monat');
    expect(state.search['kategorien']).toEqual(['a']);
    cleanup();
    state.search = {};
    view();
    await waitFor(() => expect(state.search['kategorien']).toEqual(['b']));
  });

  it('answers, names gaps and hints, and opens the bookings of a year', async () => {
    state.search = { kategorien: ['a', 'weg'] };
    state.request.mockImplementation((_m: string, path: string) =>
      Promise.resolve(
        path.includes('/bookings')
          ? {
              items: facts
                .filter((f) => f.date.startsWith('2032'))
                .map((f, i) => ({
                  bookingId: `x${i}`,
                  date: f.date,
                  payeeName: null,
                  categoryName: null,
                  role: f.role,
                  cents: f.cents,
                })),
            }
          : answer(['a'], 1),
      ),
    );
    view();
    expect(
      await screen.findByText(
        'Dein Anteil an den Kosten sank von 28,0 % (2031) auf 22,9 % (2032) des Nettogehalts.',
      ),
    ).toBeTruthy();
    expect(screen.getByText(/nicht gerechnet: Feb 33\./)).toBeTruthy();
    expect(
      screen.getByText('Eine gewählte Kategorie steht nicht mehr zur Auswahl.', { exact: false }),
    ).toBeTruthy();
    expect(screen.getByText(/Beiträge von Kontakten ohne Kategorie/)).toBeTruthy();
    const table = screen.getByTestId('cost-salary-years');
    expect(within(table).getByText('bis heute')).toBeTruthy();
    expect(within(table).getByText('−5,1 Pp.')).toBeTruthy();
    const year = within(table).getByRole('button', { name: '2032' });
    year.focus();
    fireEvent.click(year);
    const panel = await screen.findByTestId('cost-salary-bookings');
    expect(await within(panel).findByText('Summe Gehalt')).toBeTruthy();
    expect(within(panel).queryByRole('alert')).toBeNull();
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(screen.queryByTestId('cost-salary-bookings')).toBeNull();
    expect(document.activeElement).toBe(year);
  });

  it('never mixes the old figures with the new selection while the answer is on its way', async () => {
    state.search = { kategorien: ['a'] };
    state.request.mockImplementation((_m: string, path: string) =>
      path.endsWith('categories=a') ? Promise.resolve(answer(['a'])) : new Promise(() => {}),
    );
    view();
    await screen.findByText('Normaler Monat');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Freizeit', hidden: true }));
    fireEvent.click(
      within(screen.getByTestId('cost-salary-years')).getByRole('button', { name: '2032' }),
    );
    const asked = state.request.mock.calls
      .map((c) => String(c[1]))
      .filter((u) => u.includes('/bookings'));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('categories=a&');
  });

  it('shows an error with a retry', async () => {
    state.request.mockRejectedValue(new Error('offline'));
    view();
    expect(await screen.findByRole('button', { name: /erneut|nochmal/i })).toBeTruthy();
  });
});

describe('wording', () => {
  it('labels what a partial year covers', () => {
    const year = {
      complete: false,
      running: false,
      firstMonth: '2031-06',
      lastMonth: '2031-12',
      months: 7,
    };
    expect(coverageText(year)).toBe('ab Juni');
    expect(coverageText({ ...year, running: true, lastMonth: '2031-09' })).toBe(
      'ab Juni bis heute',
    );
    expect(coverageText({ ...year, firstMonth: '2031-01', lastMonth: '2031-05' })).toBe('bis Mai');
    expect(coverageText({ ...year, firstMonth: '2031-01', months: 11 })).toBe('11 Monate');
    expect(coverageText({ ...year, complete: true })).toBe('');
  });

  it('states the total share without contributions and the current share without a trend', () => {
    const at = (year: string, totalBp: number, ownBp = totalBp) => ({ year, totalBp, ownBp });
    expect(
      statementText({ kind: 'trend', from: at('2031', 3000), to: at('2033', 3110) }, false, []),
    ).toBe('Der Anteil der Kosten stieg von 30,0 % (2031) auf 31,1 % (2033) des Nettogehalts.');
    expect(
      statementText({ kind: 'trend', from: at('2031', 3000), to: at('2033', 3000) }, false, []),
    ).toContain('blieb von 2031 bis 2033 bei 30,0 %');
    expect(statementText({ kind: 'current', at: at('2033', 3430, 2290) }, true, [])).toBe(
      'Dein Anteil an den Kosten liegt 2033 bei 22,9 % des Nettogehalts.',
    );
    expect(statementText(null, true, [])).toContain('kein Gehalt gebucht');
  });

  it('reads the selection defensively', () => {
    expect(selectionFrom(undefined)).toBeUndefined();
    expect(selectionFrom(['a', 'a', '', 'b', 7])).toEqual(['a', 'b']);
    expect(selectionFrom([])).toEqual([]);
    expect(pointsText(undefined)).toBe('–');
    expect(gapText(['2031-01', '2031-02', '2031-03', '2031-04', '2031-05'])).toContain(
      'und 2 weitere',
    );
  });
});
