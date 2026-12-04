// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider, setAmountsHidden } from '@budget/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ContactReportPage } from './contact-report';
import type { ContactOverview, ContactReportStatement } from './contact-api';

const route = vi.hoisted(() => ({ search: {} as { verlauf?: number } }));

vi.mock('../shell/redesign-flag', () => ({ REDESIGN_ENABLED: true }));
vi.mock('./contact-chart', () => ({ ContactBalanceChart: () => null }));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useSearch: () => route.search,
  useParams: () => ({ reportId: 'kontakte' }),
  useLocation: () => ({ pathname: '/reports/kontakte' }),
  useLinkProps: ({ to }: { to: string }) => ({ href: to }),
}));

const contacts: ContactOverview['contacts'] = [
  {
    id: 'credit',
    name: 'Beispiel Vorauszahlung',
    note: null,
    updatedAt: '2026-01-01T00:00:00.000Z',
    archivedAt: null,
    mergedIntoId: null,
    mergedFrom: [],
    aliases: [],
    balanceCents: -5000,
    creditCents: 5000,
    receivableCents: 0,
    allocationNeedsReview: false,
  },
  {
    id: 'owed',
    name: 'Beispiel Forderung',
    note: null,
    updatedAt: '2026-01-01T00:00:00.000Z',
    archivedAt: null,
    mergedIntoId: null,
    mergedFrom: [],
    aliases: [],
    balanceCents: 5000,
    creditCents: 0,
    receivableCents: 5000,
    allocationNeedsReview: false,
  },
  {
    id: 'settled',
    name: 'Beispiel Ausgeglichen',
    note: null,
    updatedAt: '2026-01-01T00:00:00.000Z',
    archivedAt: null,
    mergedIntoId: null,
    mergedFrom: [],
    aliases: [],
    balanceCents: 0,
    creditCents: 0,
    receivableCents: 0,
    allocationNeedsReview: false,
  },
];
const overview: ContactOverview = {
  asOf: '2026-10-02',
  currency: 'EUR',
  contacts,
  totals: {
    receivableCents: 5000,
    payableCents: 5000,
    balanceCents: 0,
    reviewCount: 0,
    reviewBalanceCents: 0,
  },
};
const note =
  'Gemeinsamer Beispieleinkauf mit einer langen Buchungsnotiz für die vollständige Anzeige bei Tastaturfokus.';
const movement = {
  splitId: 'receipt',
  bookingId: 'booking-receipt',
  date: '2026-10-01',
  amountCents: 5000,
  memo: 'Vorauszahlung',
  bookingMemo: note,
  bookingAmountCents: 5000,
  payeeName: 'Beispielempfänger',
  categoryName: 'Beispielauslagen',
  categoryId: null,
  categoryKind: 'advance' as const,
  purposeName: null,
  currency: 'EUR',
  status: 'confirmed' as const,
  accountId: 'example-account',
  onBudget: true,
  contactDeltaCents: -5000,
  balanceCents: -5000,
};
const statement: ContactReportStatement = {
  contact: {
    id: 'credit',
    name: contacts[0]!.name,
    note: null,
    archivedAt: null,
    mergedIntoId: null,
    mergedFrom: [],
    aliases: [],
  },
  asOf: overview.asOf,
  currency: 'EUR',
  balanceCents: -5000,
  creditCents: 5000,
  credits: [{ receiptSplitId: 'receipt', remainingCents: 5000, categoryId: null }],
  creditChoices: [
    {
      receiptSplitId: 'receipt',
      remainingCents: 5000,
      categoryId: null,
      availableCents: 5000,
      automaticallyUsedCents: 0,
    },
  ],
  creditUses: [],
  movements: [movement],
  outlays: [],
  receipts: [
    {
      receiptSplitId: 'receipt',
      creditCents: 5000,
      allocations: [],
      recorded: true,
      allocatable: true,
    },
  ],
  closedThroughSplitId: null,
};
function show(view = overview, person = statement, others: ContactReportStatement[] = []) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(['ledger', 'contact-report'], view);
  client.setQueryData(['ledger', 'contact-report', person.contact.id, view.asOf], person);
  for (const sheet of others)
    client.setQueryData(['ledger', 'contact-report', sheet.contact.id, view.asOf], sheet);
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <ContactReportPage />
      </ToastProvider>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  route.search = {};
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
});
afterEach(() => {
  cleanup();
  setAmountsHidden(false);
  vi.unstubAllGlobals();
});

it('shows both sides of a zero net header and credit in the default list and automatically selected sheet', async () => {
  show();
  const list = screen.getByRole('region', { name: 'Kontaktsalden' });
  // Every row says the NET direction in words; Offen/Guthaben only where both are non-zero.
  expect(within(list).getByRole('link', { name: /Beispiel Vorauszahlung/ }).textContent).toContain(
    'Du schuldest 50,00 €',
  );
  expect(within(list).getByRole('link', { name: /Beispiel Forderung/ }).textContent).toContain(
    'Schuldet dir 50,00 €',
  );
  const settled = list.querySelector<HTMLDetailsElement>('details.r4-contact-settled-list')!;
  expect(settled.open).toBe(false);
  expect(settled.querySelector('summary')!.textContent).toBe('Ausgeglichene Kontakte (1)');
  // Nothing to assess here: no verdict card, no calculation disclosure; the header total stays.
  expect(screen.queryByText('Berechnung und Einordnung')).toBeNull();
  expect(screen.queryByText(/Keine Bewertung möglich/)).toBeNull();
  expect(screen.getByTestId('report-frame-result').textContent).toBe('0,00 €');
  const sheet = screen.getByRole('region', { name: 'Kontaktkontoauszug' });
  expect(sheet.textContent).toContain('Offen 0,00 € − Guthaben 50,00 € = −50,00 €');
  expect(sheet.textContent).not.toMatch(/Bewegungen|Stand /);
  expect(within(sheet).queryByRole('button', { name: 'Kontakt ausgleichen' })).toBeNull();
});

it('does not hide source-provided credit even when the contact net is zero', () => {
  show(
    { ...overview, contacts: [{ ...contacts[0]!, balanceCents: 0 }] },
    { ...statement, balanceCents: 0 },
  );
  expect(screen.getByRole('heading', { name: 'Kontoblatt Beispiel Vorauszahlung' })).toBeTruthy();
  const sheet = screen.getByRole('region', { name: 'Kontaktkontoauszug' });
  expect(sheet.textContent).toContain('Guthaben 50,00 €');
  expect(sheet.querySelector('.contacts-balance')!.textContent).toBe('ausgeglichen');
});

it.each(['2026-10-01', '2026-09-01'])(
  'shows source context in current and history movements (%s) with full accessible notes',
  (date) => {
    const { container } = show(overview, { ...statement, movements: [{ ...movement, date }] });
    const disclosure = container.querySelector('details[data-r8-detail="contact-history"]')!;
    disclosure.setAttribute('open', '');
    const row = screen.getByRole('button', { name: /Ursprungsbuchung öffnen/ });
    expect(row.textContent).toContain('Beispielempfänger');
    expect(row.getAttribute('aria-label')).toContain('Kategorie: Beispielauslagen');
    expect(row.getAttribute('aria-label')).toContain(note);
    expect(row.getAttribute('aria-label')).toBe(
      `Ursprungsbuchung öffnen · Vorauszahlung ${date === '2026-10-01' ? '01.10.2026' : '01.09.2026'} · Rückzahlung Beispielempfänger ${note} Kategorie: Beispielauslagen · Kontaktanteil +50,00 €`,
    );
    expect(row.getAttribute('aria-label')).toContain(row.textContent?.replace(/\s+/g, ' ').trim());
    row.focus();
    expect(document.activeElement).toBe(row);
  },
);

it('includes the visible fallback and category in the source name without repeating a booking note', () => {
  const { container } = show(overview, {
    ...statement,
    movements: [{ ...movement, memo: null, bookingMemo: null, payeeName: null }],
  });
  container.querySelector('details[data-r8-detail="contact-history"]')!.setAttribute('open', '');
  expect(
    screen.getByRole('button', {
      name: 'Ursprungsbuchung öffnen · Rückzahlung 01.10.2026 · Rückzahlung Kategorie: Beispielauslagen · Kontaktanteil +50,00 € · Beispiel Vorauszahlung',
    }),
  ).toBeTruthy();
});

it('does not repeat matching booking and split notes in the accessible name', () => {
  const { container } = show(overview, {
    ...statement,
    movements: [{ ...movement, bookingMemo: movement.memo }],
  });
  container.querySelector('details[data-r8-detail="contact-history"]')!.setAttribute('open', '');
  expect(
    screen.getByRole('button', {
      name: 'Ursprungsbuchung öffnen · Vorauszahlung 01.10.2026 · Rückzahlung Beispielempfänger Kategorie: Beispielauslagen · Kontaktanteil +50,00 €',
    }),
  ).toBeTruthy();
});

it('masks money in added context, titles and accessible names', () => {
  const privateNote = 'Beispielkosten 50,00 €';
  const { container } = show(overview, {
    ...statement,
    movements: [
      { ...movement, bookingMemo: privateNote, payeeName: privateNote, categoryName: privateNote },
    ],
  });
  act(() => setAmountsHidden(true));
  expect(container.innerHTML).not.toContain('50,00');
});

it('puts only outstanding shares above the chart and keeps completed rows in closed, paged history', () => {
  const open = {
    ...movement,
    splitId: 'open',
    amountCents: -10001,
    memo: 'Noch offen',
    balanceCents: 3001,
  };
  const settled = { ...movement, splitId: 'settled', amountCents: -7000, memo: 'Beglichen' };
  // Settled history: the 7000 outlay is repaid, then ten paired entries; the balance is 0 again.
  const settledRepayment = { ...movement, splitId: 'old-0', amountCents: 7000 };
  const past = [
    settledRepayment,
    ...Array.from({ length: 20 }, (_, index) => ({
      ...movement,
      splitId: `old-${index + 1}`,
      amountCents: index % 2 === 0 ? -100 : 100,
    })),
  ];
  const { container } = show(
    { ...overview, contacts: [{ ...contacts[1]!, balanceCents: 3001, receivableCents: 3001 }] },
    {
      ...statement,
      contact: { ...statement.contact, id: 'owed', name: contacts[1]!.name },
      balanceCents: 3001,
      creditCents: 0,
      credits: [],
      creditChoices: [
        {
          ...statement.creditChoices![0]!,
          remainingCents: 0,
          availableCents: 5000,
          automaticallyUsedCents: 5000,
        },
      ],
      movements: [settled, ...past, open],
      outlays: [
        { ...settled, remainingCents: 0 },
        { ...open, remainingCents: 3001 },
      ],
    },
  );
  const table = screen.getByRole('table', { name: /Offene Forderungen/ });
  const scroll = screen.getByRole('region', { name: 'Offene Forderungen von Beispiel Forderung' });
  expect(scroll.tabIndex).toBe(0);
  expect(scroll.contains(table)).toBe(true);
  expect(table.classList.contains('report-table')).toBe(true);
  expect(
    within(table)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent),
  ).toEqual([
    'Datum',
    'Art',
    'Empfänger',
    'Zweck',
    'Notiz',
    'Ausgelegt',
    'Zurück',
    'Stand',
    'Status',
    'Verrechnen',
  ]);
  expect(table.textContent).toContain('100,01 €');
  expect(table.textContent).toContain('30,01 €');
  expect(table.textContent).toContain('Offen: ');
  expect(table.textContent).not.toContain('Beglichen');
  const history = container.querySelector<HTMLDetailsElement>(
    '[data-r8-detail="contact-history"]',
  )!;
  expect(history.open).toBe(false);
  expect(history.querySelector('summary')!.textContent).toMatch(/Vergangene Buchungen · beglichen/);
  expect(history.querySelector('summary')!.textContent).toContain('70,00 €');
  expect(screen.queryByText('Guthaben verwenden')).toBeNull();
  expect(screen.queryByRole('link', { name: 'Guthaben ändern' })).toBeNull();
  history.open = true;
  const pastTable = within(history).getByRole('table');
  expect(pastTable.querySelectorAll('[data-contact-source]')).toHaveLength(20);
  fireEvent.click(within(history).getByRole('button', { name: 'Weiter' }));
  expect(pastTable.querySelectorAll('[data-contact-source]')).toHaveLength(2);
  expect(within(history).getByText('Seite 2 von 2')).toBeTruthy();
  act(() => setAmountsHidden(true));
  expect(container.innerHTML).not.toMatch(/100,01|30,01|70,00/);
});

it('lists settled contacts in a disclosure below the open ones, open when history is requested', () => {
  route.search = { verlauf: 1 };
  show();
  const list = screen.getByRole('region', { name: 'Kontaktsalden' });
  expect(list.querySelector<HTMLDetailsElement>('details.r4-contact-settled-list')!.open).toBe(
    true,
  );
  expect(within(list).getByRole('link', { name: /Beispiel Ausgeglichen/ })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Kontoblatt Beispiel Ausgeglichen' })).toBeNull();
});

it('does not open a settled contact sheet when there are no open contacts', () => {
  route.search = { verlauf: 1 };
  show({ ...overview, contacts: [contacts[2]!] });
  expect(screen.queryByRole('heading', { name: 'Kontoblatt Beispiel Ausgeglichen' })).toBeNull();
});

it('shows every open sheet including zero net with credit, keeping settled sheets in history', () => {
  route.search = { verlauf: 1 };
  const zero = {
    ...contacts[1]!,
    id: 'zero',
    name: 'Beispiel Nullsaldo',
    balanceCents: 0,
    creditCents: 1001,
    receivableCents: 1001,
  };
  const outlay = {
    ...movement,
    splitId: 'zero-outlay',
    amountCents: -1001,
    remainingCents: 1001,
    contactDeltaCents: 1001,
    balanceCents: 1001,
    memo: 'Offene Nullsaldo-Auslage',
  };
  const receipt = {
    ...movement,
    splitId: 'zero-receipt',
    amountCents: 1001,
    contactDeltaCents: -1001,
    balanceCents: 0,
  };
  const zeroSheet: ContactReportStatement = {
    ...statement,
    contact: { ...statement.contact, id: zero.id, name: zero.name },
    balanceCents: 0,
    creditCents: 1001,
    credits: [{ receiptSplitId: 'zero-receipt', remainingCents: 1001, categoryId: null }],
    creditChoices: [],
    movements: [outlay, receipt],
    outlays: [outlay],
    receipts: [
      {
        receiptSplitId: 'zero-receipt',
        creditCents: 1001,
        allocations: [],
        recorded: true,
        allocatable: true,
      },
    ],
  };
  const owedOutlay = {
    ...outlay,
    splitId: 'owed-outlay',
    amountCents: -5000,
    remainingCents: 5000,
    contactDeltaCents: 5000,
    balanceCents: 5000,
  };
  const owedSheet: ContactReportStatement = {
    ...statement,
    contact: { ...statement.contact, id: 'owed', name: contacts[1]!.name },
    balanceCents: 5000,
    creditCents: 0,
    credits: [],
    creditChoices: [],
    movements: [owedOutlay],
    outlays: [owedOutlay],
    receipts: [],
  };
  const { container } = show(
    {
      ...overview,
      contacts: [...contacts, zero],
      totals: { ...overview.totals, receivableCents: 6001, payableCents: 6001, balanceCents: 0 },
    },
    statement,
    [owedSheet, zeroSheet],
  );
  const list = screen.getByRole('region', { name: 'Kontaktsalden' });
  expect(within(list).getAllByRole('link', { name: /Beispiel/ })).toHaveLength(4);
  for (const name of [contacts[0]!.name, contacts[1]!.name, zero.name])
    expect(screen.getByRole('heading', { name: `Kontoblatt ${name}` })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Kontoblatt Beispiel Ausgeglichen' })).toBeNull();
  const table = screen.getByRole('table', { name: 'Offene Forderungen von Beispiel Nullsaldo' });
  expect(table.querySelector('tfoot td.c-bal')!.textContent).toBe('10,01 €');
  expect(screen.getAllByRole('link', { name: 'Guthaben ändern' })).toHaveLength(2);
  act(() => setAmountsHidden(true));
  expect(container.innerHTML).not.toMatch(/10,01|50,00/);
});

it('the header is always the net balance: open 1.341,25 and credit 154,86 means the contact owes 1.186,39', () => {
  const owed = { ...statement.outlays[0]!, remainingCents: 134125 };
  show(
    {
      ...overview,
      contacts: [
        { ...contacts[0]!, balanceCents: 118639, receivableCents: 134125, creditCents: 15486 },
      ],
    },
    { ...statement, balanceCents: 118639, creditCents: 15486, outlays: [owed] },
  );
  const sheet = screen.getByRole('region', { name: 'Kontaktkontoauszug' });
  expect(sheet.querySelector('.contacts-balance')!.textContent).toBe(
    'Beispiel Vorauszahlung schuldet dir 1.186,39 €',
  );
  expect(sheet.textContent).toContain('Offen 1.341,25 € − Guthaben 154,86 € = 1.186,39 €');
  // The list says the same net amount and keeps Offen/Guthaben as the second line (both non-zero).
  const row = screen.getByRole('link', { name: /Beispiel Vorauszahlung/ });
  expect(row.textContent).toContain('Schuldet dir 1.186,39 €');
  expect(row.textContent).toContain('Offen: 1.341,25 €');
  expect(row.textContent).toContain('Guthaben: 154,86 €');
});
