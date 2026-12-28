import AxeBuilder from '@axe-core/playwright';
import type { Page, Route } from '@playwright/test';
import { ROUTES } from './routes';
import { expect, sampleTest as test } from './sample';

// Z1 (#872) evidence sweeps. They close three gaps found in docs/redesign/z1-evidence-matrix.md:
// the dark-theme axe scan covered four sitemap routes only, no sweep opened the detail routes
// (envelope, payment, goal, instrument, rule, ...) with the accessibility scanner, and the 320 px
// reflow check lived in per-area specs only. Synthetic sample ledger, reduced motion, no thresholds
// are relaxed: serious and critical WCAG 2.x A/AA violations fail, as in a11y.spec.ts.
test.describe.configure({ timeout: 240_000 });

/** Detail routes of the sample ledger that are not part of the sitemap list (see the A2 baseline). */
const DETAIL_ROUTES = [
  '/heute/details/liquid?monat=2026-09&period=month',
  '/plan/monat/envelope/cat-miete?monat=2026-09',
  '/plan/monat/einnahmen?monat=2026-09',
  '/plan/erwartet/ep-gehalt?monat=2026-09',
  '/plan/erwartet/einnahmen?monat=2026-09',
  '/plan/sparziele/goal-weihnachten?monat=2026-09',
  '/monatsabschluss/2026-09',
  '/konten/kontakte/con-muster',
  '/vermoegen/portfolio/instrument/sec-etfw?zeitraum=Alles',
  '/vermoegen/portfolio/sparplan/sp-etfw-1',
  '/reports/gehalt/historie?monat=2026-08',
  '/reports/einnahmen-ausgaben/buchungen?zeitraum=1J&zelle=inc&spalte=2025-10',
  '/einstellungen/kategorien/cat-lebensmittel',
  '/einstellungen/regelwerk/R07?monat=2026-09',
  '/suche',
] as const;

async function seriousViolations(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  return result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => ({ rule: v.id, targets: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) }));
}

async function openSettled(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
}

async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await page.evaluate((value) => (document.documentElement.dataset['theme'] = value), theme);
}

const overflow = (page: Page) =>
  page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth,
  }));

const HALVES = [
  ['first half', ROUTES.slice(0, Math.ceil(ROUTES.length / 2))],
  ['second half', ROUTES.slice(Math.ceil(ROUTES.length / 2))],
] as const;

for (const [label, paths] of HALVES)
  test(`dark theme: sitemap routes (${label}) have no serious or critical axe violation`, async ({
    page,
  }) => {
    const failures: Record<string, unknown> = {};
    for (const path of paths) {
      await openSettled(page, path);
      await setTheme(page, 'dark');
      const found = await seriousViolations(page);
      if (found.length > 0) failures[path] = found;
    }
    expect(failures).toEqual({});
  });

test('detail routes of the sample ledger: axe in both themes, no document overflow', async ({
  page,
}) => {
  const failures: Record<string, unknown> = {};
  for (const path of DETAIL_ROUTES) {
    await openSettled(page, path);
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      const found = await seriousViolations(page);
      if (found.length > 0) failures[`${theme} ${path}`] = found;
      const { scroll, inner } = await overflow(page);
      if (scroll > inner) failures[`${theme} ${path} overflow`] = { scroll, inner };
    }
  }
  expect(failures).toEqual({});
});

const REFLOW = [...ROUTES, ...DETAIL_ROUTES];
for (const [label, paths] of [
  ['first half', REFLOW.slice(0, Math.ceil(REFLOW.length / 2))],
  ['second half', REFLOW.slice(Math.ceil(REFLOW.length / 2))],
] as const)
  test(`320 px reflow (${label}): no sitemap or detail route scrolls the document sideways`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    const failures: Record<string, unknown> = {};
    for (const path of paths) {
      await openSettled(page, path);
      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme);
        const { scroll, inner } = await overflow(page);
        if (scroll > inner) failures[`${theme} ${path}`] = { scroll, inner };
      }
    }
    expect(failures).toEqual({});
  });

// URL panels (plan 8.4): direct links had no browser evidence for anlageklasse and instrument, and
// no panel was checked at 320 px. Each dialog must also fit the narrowest viewport.
for (const [panel, base] of [
  ['buchung', '/plan/monat'],
  ['anlageklasse', '/einstellungen/anlageklassen'],
  ['anlagegruppe', '/einstellungen/anlageklassen'],
  ['sollquoten', '/einstellungen/anlageklassen'],
  ['instrument', '/einstellungen/anlageklassen'],
] as const) {
  test(`?panel=${panel}: direct link opens an accessible dialog that fits 320 px, reload keeps it, Escape clears the URL`, async ({
    page,
  }) => {
    await page.goto(`${base}?panel=${panel}`);
    await expect(page.getByRole('dialog')).toBeVisible();
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      expect(await seriousViolations(page), `${panel} ${theme}`).toEqual([]);
    }
    await page.reload();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(new URL(page.url()).searchParams.get('panel')).toBe(panel);
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: 320, height: 844 });
    const box = await page.getByRole('dialog').boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(320 + 1);
    const { scroll, inner } = await overflow(page);
    expect(scroll).toBeLessThanOrEqual(inner);
    await page.setViewportSize(viewport);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(new URL(page.url()).searchParams.has('panel')).toBe(false);
  });
}

// Failed reads (plan A3/F11: conflict vs error, missing data stays distinct from zero): every main
// page of the five areas answers a failing read with an explicit alert and a retry control, and never
// shows a zero amount. The reads fail with 500; the first page load after the route is removed
// recovers without an alert.
const FAILED_READ_PAGES = [
  '/',
  '/plan/monat?monat=2026-09',
  '/plan/jahr?monat=2026-01',
  '/plan/erwartet?monat=2026-09',
  '/plan/sparziele?monat=2026-09',
  '/plan/prognose?monat=2026-09',
  '/konten',
  '/konten/acc-giro',
  '/konten/buchungen',
  '/konten/kontakte',
  '/vermoegen/nettovermoegen',
  '/vermoegen/portfolio/positionen',
  '/vermoegen/schulden',
  '/vermoegen/freiheit',
  '/reports',
  '/reports/onepager?monat=2026-08',
  '/einstellungen/konten',
  '/einstellungen/kategorien',
  '/einstellungen/regelwerk',
  '/einstellungen/anlageklassen',
  '/einstellungen/projekte',
] as const;

test('failed reads show an explicit alert with retry and never a zero amount, then recover', async ({
  page,
}) => {
  const isRead = (url: URL) =>
    url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/auth');
  const failing = (route: Route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: '{"error":"synthetic"}',
        })
      : route.continue();
  // Every document starts like a new device: the app keeps the last answers about a second after a
  // read (`query-persist.ts`) and would rightly show those balances beside the alert.
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    const own = crypto.randomUUID();
    IDBFactory.prototype.open = function (name, version) {
      return open.call(this, name === 'budget-query-cache' ? `${name}-${own}` : name, version);
    };
  });
  // The bank review filter takes account UUIDs only, which the sample account ids are not: ask for
  // an account without bank rows instead, else the page rightly reports a refused read.
  await page.route(
    (url) => url.pathname === '/api/inbox' && url.searchParams.has('bankAccountId'),
    (route) => {
      const url = new URL(route.request().url());
      url.searchParams.set('bankAccountId', '00000000-0000-4000-8000-000000000000');
      return route.continue({ url: url.href });
    },
  );
  const failures: Record<string, string> = {};
  for (const path of FAILED_READ_PAGES) {
    await page.route(isRead, failing);
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    const alert = page.getByRole('alert').first();
    try {
      await expect(alert).toBeVisible();
      await expect(page.getByRole('button', { name: /Erneut versuchen/ }).first()).toBeVisible();
    } catch {
      failures[path] = 'no alert or no retry control';
    }
    const shown = await page.locator('main').innerText();
    if (/\b0(,00)?\s?€/.test(shown)) failures[`${path} zero`] = 'zero amount on a failed read';
    await page.unroute(isRead, failing);
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await expect(page.getByText(/konnten? nicht geladen werden/)).toHaveCount(0);
  }
  expect(failures).toEqual({});
});
