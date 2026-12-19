// @vitest-environment jsdom
import { normalMonthReport, type NormalMonthFact } from '@budget/domain';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findReport } from '../nav/reports-catalog';
import { balanceGapText, normalMonthStatement, resultText } from './normal-month-model';
import { NormalMonthReport } from './normal-month-report';

const state = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../api/http', async (original) => ({
  ...(await original<object>()),
  request: state.request,
}));
vi.mock('@tanstack/react-router', () => ({
  useSearch: () => ({ darstellung: 'normalmonat' }),
  useLocation: () => ({ pathname: '/reports/einnahmen-ausgaben', searchStr: '', hash: '' }),
  useParams: () => ({ reportId: 'einnahmen-ausgaben' }),
  useNavigate: () => () => undefined,
}));
vi.mock('../shell/app-link', () => ({
  AppLink: ({
    to,
    search,
    children,
  }: {
    to: string;
    search?: Record<string, string>;
    children: ReactNode;
  }) => <a href={`${to}${search ? `?buchung=${search['buchung']}` : ''}`}>{children}</a>,
}));
vi.mock('../charts/use-element-width', () => ({ useElementWidth: () => [{ current: null }, 900] }));

// Invented figures, the reference case: 12 salaries of 3.000, two special payments of 3.000,
// running expenses of 2.900 a month and periodic costs of 3.600 a year.
const MONTHS = Array.from({ length: 12 }, (_, i) => `2032-${String(i + 1).padStart(2, '0')}`);
const PRIOR = MONTHS.map((m) => m.replace('2032', '2031'));
const reference = (): NormalMonthFact[] => [
  ...MONTHS.flatMap((m): NormalMonthFact[] => [
    { date: `${m}-15`, role: 'salary', cents: 300_000, key: 'income-salary' },
    { date: `${m}-03`, role: 'running', cents: 200_000, key: 'wohnen' },
    { date: `${m}-20`, role: 'running', cents: 90_000, key: 'essen' },
  ]),
  { date: '2032-06-15', role: 'special', cents: 300_000, key: 'income-special' },
  { date: '2032-11-15', role: 'special', cents: 300_000, key: 'income-special' },
  { date: '2032-04-01', role: 'periodic', cents: 360_000, key: 'versicherung' },
  ...PRIOR.flatMap((m): NormalMonthFact[] => [
    { date: `${m}-03`, role: 'running', cents: 180_000, key: 'wohnen' },
    { date: `${m}-20`, role: 'running', cents: 95_000, key: 'essen' },
  ]),
];
const answer = (
  facts = reference(),
  months = MONTHS,
  priorMonths = PRIOR,
  inseparableMonths: string[] = [],
) => ({
  ...normalMonthReport({
    facts,
    months,
    priorMonths,
    inseparableMonths: new Set(inseparableMonths),
  }),
  asOf: '2033-01-20',
  currentMonth: '2033-01',
  firstMonth: '2031-01',
  priorMonths: priorMonths.length,
  names: [
    { key: 'wohnen', name: 'Wohnen' },
    { key: 'essen', name: 'Essen' },
    { key: 'versicherung', name: 'Versicherung' },
    { key: 'income-gift', name: 'Geschenke' },
  ],
});

const report = { ...findReport('einnahmen-ausgaben')!, name: 'Einnahmen und Cashflow' };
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
      <NormalMonthReport report={report} meta={meta} />
    </QueryClientProvider>,
  );

// Other parts of the frame ask the API too (sign-in status); only the report's own call is steered.
const only = (reply: () => Promise<unknown>) => (_method: string, url: string) =>
  String(url).startsWith('/api/reports/normal-month') ? reply() : Promise.resolve({});

beforeEach(() => state.request.mockReset());
afterEach(cleanup);

describe('sentence', () => {
  it('is computed from the data', () => {
    expect(normalMonthStatement(answer() as never)).toBe(
      'Ein normaler Monat endet im Schnitt mit 200,00 € Minus. Sonderzahlungen gleichen das aus, davon bleiben 60 % übrig.',
    );
    expect(resultText(0)).toBe('ausgeglichen');
    expect(resultText(10_000)).toBe('100,00 € Plus');
  });
  it('names a surplus, a shortfall beyond the special payments and missing data', () => {
    const cheap = reference().filter((f) => f.role !== 'periodic' && f.key !== 'essen');
    expect(normalMonthStatement(answer(cheap) as never)).toMatch(
      /1\.000,00 € Plus\. Das laufende Gehalt deckt auch die periodischen Kosten; die Sonderzahlungen von 6\.000,00 € bleiben ganz übrig\.$/,
    );
    const dear = [
      ...reference(),
      { date: '2032-05-01', role: 'periodic' as const, cents: 600_000, key: 'versicherung' },
    ];
    expect(normalMonthStatement(answer(dear) as never)).toMatch(
      /700,00 € Minus\. Die Sonderzahlungen von 6\.000,00 € gleichen das nicht ganz aus, es fehlen 2\.400,00 €\.$/,
    );
    const short = answer(reference(), MONTHS.slice(6), []);
    expect(normalMonthStatement(short as never)).toMatch(/braucht es zwölf abgeschlossene Monate/);
    expect(balanceGapText(short as never)).toMatch(/bisher sind es 6\.$/);
    const mixed = answer(reference(), MONTHS, PRIOR, ['2032-06']);
    expect(normalMonthStatement(mixed as never)).toMatch(/nicht getrennt gebucht.*nicht geschätzt/);
    expect(normalMonthStatement(answer([], [], []) as never)).toBe(
      'Es gibt noch keinen abgeschlossenen Monat.',
    );
    expect(normalMonthStatement(answer([], MONTHS, []) as never)).toBe(
      'In den abgeschlossenen Monaten ist kein laufendes Gehalt gebucht.',
    );
  });
});

describe('page', () => {
  it('shows the calculation top to bottom, the chart, the balance and the drivers', async () => {
    state.request.mockResolvedValue(answer());
    view();
    const calc = await screen.findByTestId('normal-month-calc');
    const rows = within(calc)
      .getAllByRole('row')
      .map((r) => r.textContent);
    expect(rows.slice(1, 7)).toEqual([
      'Laufendes Gehalt3.000,00 €36.000,00 €',
      '− Laufende Ausgaben2.900,00 €34.800,00 €',
      '− Kreditraten0,00 €0,00 €',
      '= Normaler Monat ohne periodische Kosten100,00 €100,00 €',
      '− ein Zwölftel der periodischen Kosten300,00 €3.600,00 €',
      '= Normaler Monat−200,00 €−200,00 €',
    ]);
    expect(screen.getByTestId('normal-month-result').textContent).toContain(
      '200,00 € Minus im Schnitt, 200,00 € Minus im Median',
    );
    expect(
      within(screen.getByTestId('normal-month-apart'))
        .getByText(/Cashflow/)
        .closest('tr')?.textContent,
    ).toContain('3.600,00 €');
    expect(screen.getByTestId('normal-month-chart')).toBeTruthy();
    const balance = screen.getByTestId('normal-month-balance').textContent;
    expect(balance).toContain('Lücke über zwölf Monate2.400,00 €');
    expect(balance).toContain('bleibt übrig3.600,00 € (60 %)');
    const drivers = within(screen.getByTestId('normal-month-drivers')).getAllByRole('row');
    expect(drivers[1]!.textContent).toBe('Versicherung3.600,00 €0,00 €+3.600,00 €');
    expect(drivers[2]!.textContent).toBe('Wohnen24.000,00 €21.600,00 €+2.400,00 €');
    expect(screen.getByText(/Der laufende Monat \(Jänner 2033\) ist nicht enthalten/)).toBeTruthy();
  });

  it('opens the bookings behind a figure; they link to the booking and add up', async () => {
    state.request.mockImplementation((_m: string, url: string) =>
      Promise.resolve(
        String(url).includes('/bookings')
          ? {
              items: [
                {
                  bookingId: 'b1',
                  date: '2032-04-01',
                  payeeName: 'Muster AG',
                  name: 'Versicherung',
                  role: 'periodic',
                  cents: 360_000,
                },
              ],
            }
          : answer(),
      ),
    );
    view();
    const calc = await screen.findByTestId('normal-month-calc');
    const open = within(calc).getByRole('button', { name: /Periodische Kosten: 3\.600,00/ });
    open.focus();
    fireEvent.click(open);
    const panel = await screen.findByTestId('normal-month-bookings');
    await waitFor(() => expect(within(panel).getByRole('link')).toBeTruthy());
    expect(state.request).toHaveBeenCalledWith(
      'GET',
      '/api/reports/normal-month/bookings?scope=periodic',
    );
    expect(within(panel).getByRole('link').getAttribute('href')).toBe(
      '/konten/buchungen?buchung=b1',
    );
    expect(within(panel).queryByRole('alert')).toBeNull();
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(screen.queryByTestId('normal-month-bookings')).toBeNull();
    expect(document.activeElement).toBe(open);
  });

  it('warns when the bookings do not add up to the figure', async () => {
    state.request.mockImplementation((_m: string, url: string) =>
      Promise.resolve(
        String(url).includes('/bookings')
          ? {
              items: [
                {
                  bookingId: 'b1',
                  date: '2032-04-01',
                  payeeName: null,
                  name: null,
                  role: 'periodic',
                  cents: 1,
                },
              ],
            }
          : answer(),
      ),
    );
    view();
    const calc = await screen.findByTestId('normal-month-calc');
    fireEvent.click(within(calc).getByRole('button', { name: /Periodische Kosten/ }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/stimmen nicht/);
  });

  it('names an inseparable month and a month without salary instead of estimating', async () => {
    const facts = reference().filter((f) => !(f.role === 'salary' && f.date.startsWith('2032-03')));
    facts.push({ date: '2032-08-15', role: 'salary', cents: 250_000, key: 'income-salary' });
    state.request.mockResolvedValue(answer(facts, MONTHS, PRIOR, ['2032-08']));
    view();
    const calc = await screen.findByTestId('normal-month-calc');
    expect(calc.textContent).toMatch(/Nicht trennbar \([^)]*\): Aug/);
    expect(calc.textContent).toMatch(/Kein Gehalt gebucht: Mär/);
    expect(within(calc).getByText('Gehalt mit Sonderzahlung, nicht trennbar')).toBeTruthy();
    expect(screen.getByTestId('normal-month-balance').textContent).toMatch(
      /In einem Monat steht laut Gehaltszettel eine Sonderzahlung im Gehalt/,
    );
  });

  it('has designed states for no data and loading', async () => {
    state.request.mockResolvedValue(answer([], [], []));
    view();
    await waitFor(() =>
      expect(screen.getByTestId('normal-month-report').textContent).toContain(
        'Es gibt noch keinen abgeschlossenen Monat. Der laufende Monat (Jänner 2033) zählt hier nicht mit.',
      ),
    );
    cleanup();
    state.request.mockImplementation(only(() => new Promise(() => undefined)));
    view();
    expect(screen.getByText('Der Report wird geladen.')).toBeTruthy();
  });

  it('shows an error with a retry', async () => {
    state.request.mockImplementation(only(() => Promise.reject(new Error('offline'))));
    view();
    expect(await screen.findByRole('button', { name: /erneut/i })).toBeTruthy();
    expect(screen.getByText('Der Report konnte nicht geladen werden.')).toBeTruthy();
  });
});
