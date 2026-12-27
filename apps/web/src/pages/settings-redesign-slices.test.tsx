// @vitest-environment jsdom
import { SourceRegister, registerDate, sourceDate, sourceSeverity } from './settings-source-card';
import { Bitcoin } from 'lucide-react';
import {
  createAssetClass,
  createTestDatabase,
  ensureDefaultRules,
  type OpenedDatabase,
} from '@budget/db';
import { accounts } from '../../../../packages/db/src/repos/entities';
import { seedBasics, testCtx } from '../../../../packages/db/src/repos/test-helpers';
import { ToastProvider } from '@budget/ui';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import {
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
  createMemoryHistory,
  useLocation,
} from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLedgerApi } from '../../../server/src/api';
import { CategoriesPage } from '../budget/categories-page';
import { DataSourcesPage } from './data-sources';
import { AssetClassesSettingsPage } from './asset-classes-settings';
import { assetSettingsQuery } from './asset-classes-api';
import { SecurityPanel } from './security-page';
import { ProjectSettings } from './project-settings';
import { InflationBasketSettingsPage } from './inflation-basket-settings';
import { ExportPlaceholderPage } from './export-placeholder';
import { AppLink } from '../shell/app-link';
import { BookInputForm } from '../rules/book-input-form';
import { RulePanel } from '../rules/rule-panel';
import { SettingsRuleList } from '../rules/settings-rule-list';
import { rulesQuery } from '../rules/use-rule-writes';

vi.mock('../shell/redesign-flag', () => ({ REDESIGN_ENABLED: true }));
const databases: OpenedDatabase[] = [];
const clients: QueryClient[] = [];
beforeEach(() => {
  vi.stubGlobal('scrollTo', () => {});
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
  databases.splice(0).forEach((database) => database.close());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function mount(
  node: React.ReactNode,
  path: string,
  additionalPaths: string[] = [],
  beforeRequest: (path: string) => Promise<void> = async () => {},
) {
  const database = createTestDatabase();
  databases.push(database);
  seedBasics(database.db);
  ensureDefaultRules(database.db);
  const api = createLedgerApi({
    db: database.db,
    today: () => '2026-09-17',
    stepUp: async (_c, next) => next(),
  });
  const writes: string[] = [];
  let failAssetReads = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      await beforeRequest(url);
      if (init.method && init.method !== 'GET') writes.push(`${init.method} ${url}`);
      if (failAssetReads && url === '/api/asset-classes/settings')
        return new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 });
      if (url === '/api/auth/passkeys')
        return new Response(
          JSON.stringify({
            passkeys: [
              {
                id: 'synthetic',
                deviceName: 'Synthetic device',
                createdAt: '2026-09-01',
                lastUsedAt: '2026-09-17',
                current: true,
              },
            ],
            recoveryCodesRemaining: 8,
            otherSessions: 2,
          }),
        );
      return api.request(url.replace('/api', ''), init);
    }),
  );
  const root = createRootRoute({ component: Outlet });
  const routes = [path.split('?')[0]!, ...additionalPaths].map((routePath) =>
    createRoute({
      getParentRoute: () => root,
      path: routePath,
      component: () => node,
    }),
  );
  const router = createRouter({
    routeTree: root.addChildren(routes),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return {
    writes,
    api,
    client,
    router,
    failAssetReads: () => {
      failAssetReads = true;
    },
  };
}
it('E3 ON puts categories in compact groups and retains edit, order and hidden-category controls', async () => {
  mount(<CategoriesPage />, '/einstellungen/kategorien');
  await screen.findByRole('button', { name: 'Essen verschieben' });
  expect(screen.getByRole('button', { name: 'Kategorie anlegen' })).toBeTruthy();
  expect(screen.getByRole('switch', { name: /Ausgeblendete zeigen/ })).toBeTruthy();
  expect(document.querySelector('.settings-category-list')).not.toBeNull();
  expect(screen.getByRole('button', { name: 'Essen verschieben' })).toBeTruthy();
});
it('E4 ON orders the real sources and makes unavailable-source recovery accessible', async () => {
  const { writes } = mount(<DataSourcesPage />, '/einstellungen/datenquellen');
  await screen.findByRole('heading', { name: 'Verbindungen' });
  await waitFor(() => expect(document.querySelectorAll('[data-state="loading"]')).toHaveLength(0));
  expect(
    [...document.querySelectorAll('.settings-source-name strong')].map(
      (element) => element.textContent,
    ),
  ).toEqual(['Kurse', 'VPI', 'Bank', 'Krypto', 'Spritmonitor', 'Gehaltszettel']);
  const fuel = screen.getByRole('region', { name: 'Spritmonitor' });
  expect(within(fuel).getByText('Nicht eingerichtet')).toBeTruthy();
  expect(fuel.querySelector('.settings-source-mark')?.getAttribute('data-tone')).toBe('neutral');
  await userEvent.click(within(fuel).getByRole('button', { name: 'Einrichten' }));
  expect(document.activeElement).toBe(
    within(fuel).getByRole('group', { name: 'Spritmonitor: Einrichtung und Details' }),
  );
  await within(fuel).findByText(/Die Verbindung wird am Server eingerichtet/);
  expect(within(fuel).getByRole('button', { name: 'Jetzt abrufen' }).hasAttribute('disabled')).toBe(
    true,
  );
  expect(within(fuel).queryByRole('textbox')).toBeNull();
  const bank = screen.getByRole('region', { name: 'Bank' });
  await userEvent.click(
    within(bank).getByRole('button', { name: 'Bank: Einrichtung und Details' }),
  );
  await within(bank).findByText(/Bank-Sync ist noch nicht eingerichtet/);
  expect(within(bank).getByText(/noch kein erfolgreicher Abruf/)).toBeTruthy();
  expect(writes).toEqual([]);
});
it('shows loading source dates and reads only VPI reference metadata on settings entry', async () => {
  let release!: () => void;
  const pending = new Promise<void>((done) => {
    release = done;
  });
  const paths: string[] = [];
  const view = mount(<DataSourcesPage />, '/einstellungen/datenquellen', [], async (path) => {
    paths.push(path);
    await pending;
  });
  await screen.findByRole('heading', { name: 'Verbindungen' });
  for (const name of ['Bank', 'Krypto', 'Spritmonitor', 'Kurse', 'VPI', 'Gehaltszettel']) {
    const row = screen.getByRole('region', { name });
    expect(row.querySelector('.settings-source-time dt')?.textContent).toBe('Letzter Erfolg');
    expect(row.querySelector('.settings-source-time dd')?.textContent).toBe('Wird geladen …');
  }
  const payslipRow = screen.getByRole('region', { name: 'Gehaltszettel' });
  const payslip = within(payslipRow);
  expect(payslip.getByText('Letzter Scanversuch: Wird geladen …')).toBeTruthy();
  expect(payslip.queryByText(/Letzter Scanversuch: Nicht verfügbar/)).toBeNull();
  // The parent keeps the loading state; the compact run row must not invent counts.
  expect(
    within(screen.getByRole('region', { name: 'Kurse' })).getByText('Wird geladen'),
  ).toBeTruthy();
  expect(screen.queryByText(/0 Kurszeilen/)).toBeNull();
  expect(screen.queryByText(/Letzter Lauf: Nicht verfügbar/)).toBeNull();
  await act(async () => release());
  await waitFor(() => expect(view.client.isFetching()).toBe(0));
  expect(paths).toContain('/api/inflation-basket/reference');
  expect(paths).toContain('/api/sources/spritmonitor');
  expect(paths).not.toContain('/api/reports/spending/inflation');
  expect(payslipRow.querySelector('.settings-source-time dd')?.textContent).toBe(
    'noch kein erfolgreicher Abruf',
  );
  expect(payslip.queryByText(/Letzter Scanversuch: Wird geladen/)).toBeNull();
  expect(payslip.getByText('Letzter Scanversuch: Noch kein Scanversuch')).toBeTruthy();
  expect(view.writes).toEqual([]);
});
it('E5 ON provides the one persisted target editor as a settings destination', async () => {
  mount(<AssetClassesSettingsPage />, '/einstellungen/anlageklassen?ansicht=stufen');
  await screen.findByRole('heading', { name: 'Zielallokation und Stufen' });
  await screen.findByText('Dynamische Stufen nach Anlagesumme');
  expect(document.querySelectorAll('#settings-target-form')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Speichern' }).hasAttribute('disabled')).toBe(true);
  expect(screen.getByText('Gültigkeit und Version').closest('details')?.open).toBe(false);
});
it('E6 ON presents actual security factors and cancellation never ends another session', async () => {
  const { writes } = mount(<SecurityPanel onLoggedOut={() => {}} />, '/einstellungen/sicherheit');
  await screen.findByText('Synthetic device');
  expect(screen.getByText('8 von 10 Codes noch gültig.')).toBeTruthy();
  expect(screen.queryByText('Passwort')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Alle anderen Sitzungen beenden' }));
  const dialog = screen.getByRole('dialog', { name: 'Alle anderen Sitzungen beenden?' });
  await userEvent.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
  expect(writes).toEqual([]);
});
it('E7 ON distinguishes the CSV download from the encrypted restore backup', async () => {
  mount(<ExportPlaceholderPage />, '/einstellungen/export');
  await screen.findByRole('button', { name: 'ZIP-Export herunterladen' });
  expect(screen.getByRole('heading', { name: 'Verschlüsselte Sicherung' })).toBeTruthy();
  expect(
    screen.getByRole('button', { name: 'Verschlüsselte Sicherung herunterladen' }),
  ).toBeTruthy();
  expect(screen.getByText(/privaten age-Schlüssel/)).toBeTruthy();
});

it('E7 ON shows the monthly restore test result without storage details', async () => {
  mount(<ExportPlaceholderPage />, '/einstellungen/export');
  await screen.findByText('Wiederherstellung noch nicht geprüft');
  cleanup();
  const result = {
    status: 'failed',
    checkedAt: '2026-11-15T03:15:00.000Z',
    backupName: 'budget-2026-11-14.tar.age',
    message: 'Die Wiederherstellung in eine Prüfkopie ist fehlgeschlagen.',
    lastOkAt: '2026-10-15T03:15:00.000Z',
    overdue: false,
  };
  mount(<ExportPlaceholderPage />, '/einstellungen/export');
  // Serve the synthetic result for this one route; every other request keeps its handler.
  const inner = vi.mocked(globalThis.fetch).getMockImplementation()!;
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) =>
    String(input) === '/api/export/restore-test'
      ? new Response(JSON.stringify(result))
      : (inner as (u: string, i?: RequestInit) => Promise<Response>)(String(input), init),
  );
  const row = await screen.findByTestId('restore-test-status');
  await waitFor(() => expect(row.textContent).toContain('fehlgeschlagen'));
  expect(row.textContent).toContain('Zuletzt in Ordnung');
});

it('E7 ON downloads the encrypted artifact separately and keeps failures retryable', async () => {
  mount(<ExportPlaceholderPage />, '/einstellungen/export');
  const button = await screen.findByRole('button', {
    name: 'Verschlüsselte Sicherung herunterladen',
  });
  const fetch = vi.mocked(globalThis.fetch);
  fetch.mockResolvedValueOnce(
    new Response(JSON.stringify({ error: 'backup_missing' }), { status: 404 }),
  );
  await userEvent.click(button);
  await screen.findByRole('alert');
  expect(screen.getByRole('alert').textContent).toContain('keine abgeschlossene');
  expect(button.hasAttribute('disabled')).toBe(false);
  fetch.mockResolvedValueOnce(
    new Response('synthetic ciphertext', {
      headers: { 'content-disposition': 'attachment; filename="budget-2026-11-05.tar.age"' },
    }),
  );
  const createUrl = vi.fn(() => 'blob:synthetic');
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = createUrl;
      static override revokeObjectURL = vi.fn();
    },
  );
  const downloads: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download);
  });
  await userEvent.click(button);
  await screen.findByText('Sicherung heruntergeladen: budget-2026-11-05.tar.age');
  expect(downloads).toEqual(['budget-2026-11-05.tar.age']);
  expect(createUrl).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenLastCalledWith('/api/export/backup.age', { credentials: 'same-origin' });
  expect(screen.queryByRole('alert')).toBeNull();
});

it('E3 ON exposes advanced thresholds through the same settings detail route', async () => {
  mount(<SettingsRuleList />, '/einstellungen/regelwerk');
  const link = await screen.findByRole('link', { name: 'Schwellen bearbeiten R02 Notgroschen' });
  expect(link.getAttribute('href')).toBe('/einstellungen/regelwerk/R02?bearbeiten=true');
});

it('E3 ON guards even invalid threshold drafts, validates, saves and undoes through the existing writer', async () => {
  const close = vi.fn();
  function Threshold() {
    const query = useQuery(rulesQuery());
    return (
      <RulePanel
        rule={query.data?.rules.find((row) => row.code === 'R02') ?? null}
        onClose={close}
      />
    );
  }
  const { writes } = mount(<Threshold />, '/einstellungen/regelwerk/R02');
  const input = await screen.findByLabelText('Mindestens');
  await userEvent.clear(input);
  await userEvent.type(input, '5000');
  expect(screen.getByRole('button', { name: 'Speichern' }).hasAttribute('disabled')).toBe(true);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  await userEvent.click(screen.getByRole('button', { name: 'Schließen' }));
  expect(confirm).toHaveBeenCalledWith('Ungespeicherte Änderungen verwerfen?');
  expect(close).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
  await userEvent.clear(input);
  await userEvent.type(input, '2');
  await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));
  await waitFor(() =>
    expect((screen.getByLabelText('Mindestens') as HTMLInputElement).value).toBe('2'),
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Rückgängig' }));
  await waitFor(() =>
    expect((screen.getByLabelText('Mindestens') as HTMLInputElement).value).toBe('3'),
  );
  expect(writes).toContain('PATCH /api/rules/R02');
  expect(writes).toContain('POST /api/undo');
});

it('E3 ON guards book-input drafts and preserves validation, cents and Undo', async () => {
  const { router, writes } = mount(<BookInputForm />, '/einstellungen/regelwerk', [
    '/einstellungen/kategorien',
  ]);
  const month = await screen.findByLabelText('Beitragsmonat');
  await userEvent.type(month, '2026-08');
  const amount = screen.getByLabelText('Arbeitgeberbeitrag Pensionskasse');
  await userEvent.type(amount, '-1');
  await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));
  expect(screen.getByRole('alert').textContent).toContain('Bitte einen Beitrag');
  expect(writes).toEqual([]);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  await act(async () => {
    void router.navigate({ to: '/einstellungen/kategorien' });
  });
  await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
  expect(router.state.location.pathname).toBe('/einstellungen/regelwerk');
  expect(confirm).toHaveBeenCalledOnce();
  await userEvent.clear(amount);
  await userEvent.type(amount, '23');
  await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));
  await screen.findByRole('table');
  expect(screen.getByRole('table').textContent).toContain('23,00');
  await userEvent.click(await screen.findByRole('button', { name: 'Rückgängig' }));
  await waitFor(() => expect(screen.queryByRole('table')).toBeNull());
  expect((screen.getByLabelText('Beitragsmonat') as HTMLInputElement).value).toBe('');
  expect(writes).toContain('PATCH /api/rules/inputs');
  expect(writes).toContain('POST /api/undo');
});

it('E3 ON refuses a stale category save and retains the typed draft', async () => {
  const { writes, api } = mount(<CategoriesPage />, '/einstellungen/kategorien');
  await screen.findByRole('button', { name: 'Miete verschieben' });
  await userEvent.click(screen.getByLabelText('Aktionen für Miete'));
  await userEvent.click(screen.getByRole('button', { name: 'Miete bearbeiten' }));
  const dialog = screen.getByRole('dialog', { name: 'Kategorie' });
  const name = within(dialog).getByLabelText('Name');
  await userEvent.clear(name);
  await userEvent.type(name, 'Synthetic local draft');
  const response = await api.request('/categories/miete', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Synthetic remote change' }),
  });
  expect(response.status).toBe(200);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
  await within(dialog).findByText(/Die Kategorie wurde inzwischen geändert/);
  expect((name as HTMLInputElement).value).toBe('Synthetic local draft');
  expect(writes).toEqual([]);
});

it('E7 ON renames a project through its existing writer and refuses a conflicting draft', async () => {
  const { writes, api } = mount(<ProjectSettings />, '/einstellungen/projekte');
  const name = await screen.findByLabelText('Projektname');
  await userEvent.type(name, 'Synthetic project');
  await userEvent.click(screen.getByRole('button', { name: 'Projekt anlegen' }));
  await screen.findByText('Projekt angelegt.');
  await userEvent.click(screen.getByLabelText('Aktionen für Synthetic project'));
  await userEvent.click(screen.getByRole('button', { name: 'Umbenennen' }));
  await userEvent.clear(name);
  await userEvent.type(name, 'Synthetic renamed');
  await userEvent.click(
    within(document.querySelector('.settings-project-form')!).getByRole('button', {
      name: 'Umbenennen',
    }),
  );
  await screen.findByText('Projekt umbenannt.');
  await userEvent.click(screen.getByLabelText('Aktionen für Synthetic renamed'));
  await userEvent.click(screen.getByRole('button', { name: 'Umbenennen' }));
  await userEvent.clear(name);
  await userEvent.type(name, 'Synthetic local draft');
  const stored = (await (await api.request('/projects')).json()) as { projects: { id: string }[] };
  await api.request('/projects/' + stored.projects[0]!.id, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Synthetic remote change' }),
  });
  await userEvent.click(
    within(document.querySelector('.settings-project-form')!).getByRole('button', {
      name: 'Umbenennen',
    }),
  );
  await screen.findByText(/Das Projekt wurde inzwischen geändert/);
  expect((name as HTMLInputElement).value).toBe('Synthetic local draft');
  expect(writes).toHaveLength(2);
});
it('E3 ON returns from the basket to the exact report selection and anchor', async () => {
  const source = '/reports/inflation?monat=2026-09&zeitraum=1J#synthetic-source';
  mount(
    <InflationBasketSettingsPage />,
    '/einstellungen/warenkorb?von=' + encodeURIComponent(source),
  );
  const link = await screen.findByRole('link', { name: 'Zur persönlichen Inflation' });
  expect(link.getAttribute('href')).toBe(source);
});

it('E5 ON keeps a dirty policy draft when a background settings read fails', async () => {
  const { writes, client, failAssetReads } = mount(
    <AssetClassesSettingsPage />,
    '/einstellungen/anlageklassen?ansicht=stufen',
  );
  await screen.findByText('Gültigkeit und Version');
  await userEvent.click(screen.getByText('Gültigkeit und Version'));
  const input = screen.getByLabelText('Bezeichnung (optional)');
  await userEvent.type(input, 'Synthetic policy draft');
  failAssetReads();
  await act(async () => {
    await client.invalidateQueries({ queryKey: assetSettingsQuery().queryKey });
  });
  await screen.findByRole('alert');
  expect((screen.getByLabelText('Bezeichnung (optional)') as HTMLInputElement).value).toBe(
    'Synthetic policy draft',
  );
  expect(writes).toEqual([]);
});

it('E3 ON captures the actual report entry and returns to its full selection without writing', async () => {
  const source = '/reports/inflation?monat=2026-09&zeitraum=1J#synthetic-source';
  function ReportBasketJourney() {
    const location = useLocation();
    return location.pathname === '/einstellungen/warenkorb' ? (
      <InflationBasketSettingsPage />
    ) : (
      <AppLink to="/einstellungen/warenkorb">Warenkorb bearbeiten</AppLink>
    );
  }
  const { router, writes } = mount(<ReportBasketJourney />, source, ['/einstellungen/warenkorb']);
  await userEvent.click(await screen.findByRole('link', { name: 'Warenkorb bearbeiten' }));
  const back = await screen.findByRole('link', { name: 'Zur persönlichen Inflation' });
  expect(
    new URL(router.state.location.href, 'https://budget.invalid').searchParams.get('von'),
  ).toBe(source);
  expect(back.getAttribute('href')).toBe(source);
  await userEvent.click(back);
  await screen.findByRole('link', { name: 'Warenkorb bearbeiten' });
  expect(router.state.location.href).toBe(source);
  expect(writes).toEqual([]);
});
it('E4 ON exposes upload immediately and retains source setup in a single disclosure', async () => {
  const { writes } = mount(<DataSourcesPage />, '/einstellungen/datenquellen');
  await screen.findByRole('heading', { name: 'Verbindungen' });
  expect(screen.getByRole('button', { name: 'PDF hochladen' }).hasAttribute('disabled')).toBe(
    false,
  );
  expect(document.querySelector('.settings-source-toggle[aria-expanded="true"]')).toBeNull();
  for (const [name, form] of [
    ['Bank', '#bank-source-title'],
    ['Krypto', '#crypto-source-title'],
    ['Gehaltszettel', '#payslip-source-title'],
  ] as const) {
    const card = screen.getByRole('region', { name });
    await userEvent.click(
      within(card).getByRole('button', { name: `${name}: Einrichtung und Details` }),
    );
    const details = card.querySelector('.settings-source-details');
    expect(details, name).not.toBeNull();
    await waitFor(() => expect(card.querySelector(form), name).not.toBeNull());
    expect(card.querySelector(form)?.closest('[hidden]'), name).toBeNull();
    expect(
      card.querySelector('details details, .settings-source-details details'),
      name,
    ).toBeNull();
  }
  expect(document.querySelector('.data-sources > .data-source-section')).toBeNull();
  expect(writes).toEqual([]);
});

it('follows a source anchor after reads settle without scrolling again on status changes', () => {
  const originalHash = window.location.hash;
  window.location.hash = 'crypto-source-title';
  const scroll = vi.fn();
  const crypto = {
    id: 'quelle-krypto',
    title: 'Krypto',
    icon: Bitcoin,
    scope: 'Bewegungen und Bestände',
    state: 'connected' as const,
    initiallyOpen: true,
    children: (
      <h3
        id="crypto-source-title"
        ref={(node) => {
          if (node) node.scrollIntoView = scroll;
        }}
      >
        Krypto-Lesequelle
      </h3>
    ),
  };
  const bank = { ...crypto, id: 'quelle-bank', title: 'Bank', children: null };
  try {
    const view = render(<SourceRegister sources={[crypto, { ...bank, state: 'loading' }]} />);
    expect(scroll).not.toHaveBeenCalled();
    view.rerender(<SourceRegister sources={[crypto, bank]} />);
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: 'center' });
    view.rerender(<SourceRegister sources={[crypto, { ...bank, state: 'failed' }]} />);
    expect(scroll).toHaveBeenCalledTimes(1);
  } finally {
    window.location.hash = originalHash;
  }
});

it('formats connection timestamps consistently and keeps optional setup neutral', () => {
  expect(registerDate('2026-01-02T03:04:59Z')).toBe('02.01.2026 04:04');
  expect(sourceDate('2026-01-02T03:04:59Z')).toBe('02.01.2026 04:04');
  expect(sourceDate(null)).toBe('noch kein erfolgreicher Abruf');
  expect(sourceDate(undefined)).toBe('Nicht verfügbar');
  expect(sourceSeverity('unconfigured')).toBe(0);
  expect(sourceSeverity('connected')).toBe(0);
  for (const state of [
    'unavailable',
    'failed',
    'expired',
    'unmapped',
    'partial',
    'pending',
  ] as const)
    expect(sourceSeverity(state)).toBeGreaterThan(0);
});

it('E5 ON names what is behind a class and shows the sum problem next to Speichern', async () => {
  const view = mount(<AssetClassesSettingsPage />, '/einstellungen/anlageklassen?ansicht=stufen');
  const database = databases.at(-1)!;
  createAssetClass(database.db, { id: 'class-a', name: 'Synthetic class A' }, testCtx);
  accounts.create(
    database.db,
    {
      id: 'behind',
      name: 'Synthetic holding account',
      type: 'savings',
      role: 'reserve',
      onBudget: false,
      openingDate: '2023-10-01',
      openingBalanceCents: 100,
      allocationScope: 'included',
      allocationAssetClassId: 'class-a',
    },
    testCtx,
  );
  await act(async () => {
    await view.client.invalidateQueries();
  });
  await screen.findByTitle('Synthetic holding account');
  expect(screen.getByRole('link', { name: 'Synthetic class A' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Anlageklasse anlegen' })).toBeTruthy();
  await userEvent.click(
    screen.getByRole('checkbox', { name: 'Synthetic class A im Sollmodell berücksichtigen' }),
  );
  const share = screen.getByLabelText('Synthetic class A · Soll (%)');
  await userEvent.clear(share);
  await userEvent.type(share, '88,5');
  const status = document.querySelector('.settings-target-status')!;
  expect(status.textContent).toBe('Summe 88,50 % · es fehlen 11,50 %');
  await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));
  const alert = screen.getByRole('alert');
  expect(status.contains(alert)).toBe(true);
  expect(alert.textContent).toContain('Erforderlich sind genau 100,00 %');
  await waitFor(() => expect(document.activeElement).toBe(alert));
  expect(view.writes).toEqual([]);
  await userEvent.clear(share);
  await userEvent.type(share, '103');
  expect(status.textContent).toBe('Summe 0,00 % · es fehlen 100,00 %');
  await userEvent.clear(share);
  await userEvent.type(share, '100');
  expect(status.textContent).toBe('Summe 100,00 %');
});
