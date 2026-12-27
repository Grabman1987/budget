import { captureSaveControl } from './ledger-helpers';
import { redesignLoaded } from './ledger-helpers';
import AxeBuilder from '@axe-core/playwright';
import { inboxItem, insertTracked, openDatabase } from '@budget/db';
import { expect, test, type Route } from '@playwright/test';
import type { InboxBooking, InboxPage, InboxStored } from '../apps/web/src/inbox/api';
import { DB_MAIN, MAIN_URL } from '../playwright.config';

test.setTimeout(120_000);

type InboxFixture = {
  asOf: string;
  count: number;
  entries: Array<{ kind: string }>;
} & Partial<Pick<InboxPage, 'segment' | 'segments' | 'taskSources' | 'accountReminders'>>;

async function fulfillInboxFixture(route: Route, fixture: InboxFixture) {
  const url = new URL(route.request().url());
  const limitText = url.searchParams.get('limit');
  if (limitText === null) return route.fulfill({ json: fixture });
  const limit = Number(limitText);
  const offset = Number(url.searchParams.get('offset') ?? 0);
  const countsByKind = fixture.entries.reduce<Record<string, number>>((counts, entry) => {
    counts[entry.kind] = (counts[entry.kind] ?? 0) + 1;
    return counts;
  }, {});
  const entries = fixture.entries.slice(offset, offset + limit);
  return route.fulfill({
    json: {
      ...fixture,
      entries,
      totalEntries: fixture.entries.length,
      countsByKind,
      countsByCause: {},
      readSourceSummaries: [],
      limit,
      offset,
      next: offset + entries.length < fixture.entries.length ? offset + entries.length : null,
    },
  });
}

test('actual inbox: confirm, categorize, resolve warning, undo and keyboard navigation', async ({
  page,
  request,
}, info) => {
  const tag = `Inbox ${info.project.name} r${info.retry}`;
  const post = async (path: string, data: unknown) => {
    const response = await request.post(`${MAIN_URL}/api${path}`, {
      headers: { origin: MAIN_URL },
      data,
    });
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  const account = await post('/accounts', {
    name: tag,
    type: 'checking',
    openingDate: '2026-09-01',
    openingBalanceCents: 10000,
  });
  const booking = await post('/bookings', {
    type: 'booking',
    accountId: account.account.id,
    date: '2026-09-01',
    amountCents: -1200,
    status: 'pending',
    splits: [{ amountCents: -1200 }],
  });
  const warningId = `inbox-warning-${info.project.name}-${info.retry}`;
  const { db, close } = openDatabase(DB_MAIN);
  try {
    insertTracked(
      db,
      inboxItem,
      {
        id: warningId,
        kind: 'stale_value',
        title: `Quelle ${tag}`,
        detail: 'Die synthetische Quelle ist wieder verfügbar.',
        refType: 'fx',
        refId: 'synthetic-fx',
      },
      { actor: 'e2e' },
    );
  } finally {
    close();
  }
  const countResponse = page.waitForResponse(
    (response) => response.url() === `${MAIN_URL}/api/inbox/count` && response.ok(),
  );
  await page.goto('/konten/posteingang');
  const count = (await (await countResponse).json()).count;
  const redesign = await redesignLoaded(page);
  const inboxTrigger = page
    .locator(info.project.name === 'mobile' ? (redesign ? '.m-head' : '.m-status') : '.topbar')
    .getByRole('link', {
      name: redesign
        ? 'Prüfen, offene Einträge'
        : info.project.name === 'mobile'
          ? /\d+ zu prüfen/
          : /Prüfen, \d+ offen/,
    });
  expect(count).toBeGreaterThan(0);
  await expect(inboxTrigger).toHaveText(
    redesign
      ? info.project.name === 'mobile'
        ? ''
        : 'Prüfen'
      : info.project.name === 'mobile'
        ? `${count} zu prüfen`
        : `Prüfen · ${count}`,
  );
  const row = page.getByTestId('inbox-row').filter({ hasText: tag }).filter({ hasText: '12,00' });
  await expect(row).toContainText('vorgemerkt');
  await row.getByRole('button', { name: 'Bestätigen', exact: true }).click();
  await expect(row).not.toContainText('vorgemerkt');
  await expect(row).toBeVisible(); // Confirmation alone does not categorize.
  await inboxTrigger.focus();
  await page.keyboard.press('Enter');
  const panel = page.locator(redesign ? '.konten-frame-inbox' : '.kinbox');
  await expect(panel).toBeVisible();
  await panel
    .getByTestId('inbox-row')
    .filter({ hasText: tag })
    .filter({ hasText: '12,00' })
    .getByRole('button', { name: 'Zuordnen' })
    .click();
  const release = page.getByRole('alertdialog', { name: 'Geprüfte Buchung wirklich bearbeiten?' });
  const editor = page.getByRole('dialog', { name: 'Buchung bearbeiten' });
  await expect(release).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(release).toBeHidden();
  const assign = row.getByRole('button', { name: 'Zuordnen' });
  await expect(assign).toBeFocused();
  await assign.click();
  await release.getByRole('button', { name: 'Bearbeitung freigeben', exact: true }).click();
  await expect(editor).toBeVisible();
  await editor.getByLabel('Kategorie', { exact: true }).fill('Essen');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await captureSaveControl(editor).click();
  await expect(editor).toBeHidden();
  await expect(panel).toBeVisible();
  await expect(
    panel.getByTestId('inbox-row').filter({ hasText: tag }).filter({ hasText: '12,00' }),
  ).toHaveCount(0);
  await page.locator('.toast.is-open').getByRole('button', { name: 'Rückgängig' }).click();
  await expect(
    panel.getByTestId('inbox-row').filter({ hasText: tag }).filter({ hasText: '12,00' }),
  ).toBeVisible();
  await page.locator('.toast.is-open').getByRole('button', { name: 'Wiederholen' }).click();
  await expect(
    panel.getByTestId('inbox-row').filter({ hasText: tag }).filter({ hasText: '12,00' }),
  ).toHaveCount(0);
  const warning = panel.getByTestId('inbox-row').filter({ hasText: `Quelle ${tag}` });
  // Accessibility scans must not consume the short undo/redo toast lifetime.
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(() => document.fonts.ready);
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual(
      [],
    );
    await page.screenshot({
      path: info.outputPath(`inbox-${info.project.name}-${theme}.png`),
      fullPage: true,
    });
  }
  // Since #561 the page opens on "Umsätze"; the stored warning belongs to "Aufgaben".
  const aufgaben = page.getByRole('group', { name: 'Teil von Prüfen' }).getByRole('button', {
    name: (await redesignLoaded(page)) ? 'Aufgaben' : /^Aufgaben · \d+$/,
    exact: true,
  });
  await aufgaben.click();
  await expect(aufgaben).toHaveAttribute('aria-pressed', 'true');
  await page
    .getByRole('button', {
      name: (await redesignLoaded(page)) ? 'Prüfen · Weitere Aufgaben' : 'Weitere Aufgaben öffnen',
      exact: true,
    })
    .click();
  const resolve = warning.getByRole('button', { name: 'Als erledigt markieren' });
  await expect(resolve).toHaveClass(/btn-ghost/);
  await expect(resolve).not.toHaveClass(/btn-alert/);
  await resolve.click();
  await expect(warning).toHaveCount(0);
  await page.locator('.toast.is-open').getByRole('button', { name: 'Rückgängig' }).click();
  await expect(warning).toBeVisible();
  await page.locator('.toast.is-open').getByRole('button', { name: 'Wiederholen' }).click();
  await expect(warning).toHaveCount(0);
  // #664: the booking and the warning above are done, so the queue may legitimately be empty here.
  // Own synthetic pending task, so the "N zu prüfen" / "Prüfen · N" link exists in every shard layout.
  const pendingId = `inbox-pending-${info.project.name}-${info.retry}`;
  const pending = openDatabase(DB_MAIN);
  try {
    insertTracked(
      pending.db,
      inboxItem,
      {
        id: pendingId,
        kind: 'stale_value',
        title: `Offene Quelle ${tag}`,
        detail: 'Synthetische offene Aufgabe für den Prüfen-Zähler.',
        refType: 'fx',
        refId: 'synthetic-fx-pending',
      },
      { actor: 'e2e' },
    );
  } finally {
    pending.close();
  }
  try {
    await page.goto('/konten');
    // The accessible name in the locator already asserts that work is waiting.
    if (redesign) await expect(inboxTrigger).toBeVisible();
    else
      await expect(inboxTrigger).toHaveText(
        info.project.name === 'mobile' ? /^[1-9]\d* zu prüfen$/ : /^Prüfen · [1-9]\d*$/,
      );
    await inboxTrigger.click();
    await expect(page).toHaveURL(/\/konten\/pruefen/);
    await expect(page.getByRole('dialog', { name: 'Posteingang', exact: true })).toHaveCount(0);
  } finally {
    const cleaned = await request.post(`${MAIN_URL}/api/inbox/${pendingId}/resolve`, {
      headers: { origin: MAIN_URL },
      data: {},
    });
    expect(cleaned.ok()).toBeTruthy();
  }
  // Own synthetic fixtures only; no shared ledger assumptions or real data.
  const deleted = await request.delete(`${MAIN_URL}/api/bookings/${booking.id}?unlock=1`, {
    headers: { origin: MAIN_URL },
  });
  expect(deleted.ok()).toBeTruthy();
});

test('empty and failed inbox count never present a fabricated nine', async ({ page, isMobile }) => {
  await page.route('**/api/inbox/count', (route) => route.fulfill({ json: { count: 0 } }));
  await page.route(
    (url) => url.pathname === '/api/inbox',
    (route) => fulfillInboxFixture(route, { asOf: '2026-09-17', count: 0, entries: [] }),
  );
  await page.goto('/konten/posteingang');
  await expect(
    page.getByText((await redesignLoaded(page)) ? 'Alles geprüft' : 'Prüfen leer.', {
      exact: await redesignLoaded(page),
    }),
  ).toBeVisible();
  if (isMobile)
    await expect(page.locator('.m-status').getByRole('link', { name: /zu prüfen/ })).toHaveCount(0);
  else await expect(page.locator('.review-pill')).toHaveText('Prüfen');
  await page.unroute('**/api/inbox/count');
  await page.route('**/api/inbox/count', (route) =>
    route.fulfill({ status: 503, json: { error: 'unavailable' } }),
  );
  await page.reload();
  await expect(
    page
      .getByRole('link', {
        name:
          isMobile && !(await redesignLoaded(page))
            ? 'Prüfen: Anzahl nicht verfügbar'
            : 'Prüfen, Anzahl noch nicht verfügbar',
      })
      .filter({ visible: true }),
  ).toBeVisible();
});

test('a long queue draws in pages of 100 rows and keeps the group count', async ({ page }) => {
  const entries = Array.from({ length: 130 }, (_, i) => ({
    type: 'stored',
    id: `long-${i}`,
    kind: 'revision',
    title: `Synthetische Aufgabe ${i}`,
    detail: null,
    refType: null,
    refId: null,
    urgent: false,
    createdAt: '2026-09-01T10:00:00.000Z',
  }));
  await page.route('**/api/inbox/count', (route) => route.fulfill({ json: { count: 130 } }));
  await page.route(
    (url) => url.pathname === '/api/inbox',
    (route) => fulfillInboxFixture(route, { asOf: '2026-09-17', count: 130, entries }),
  );
  await page.goto('/konten/posteingang');
  await expect(page.getByTestId('inbox-row')).toHaveCount(100);
  await expect(page.locator('.kgcount')).toHaveText('130');
  await page
    .getByRole('button', { name: /Weitere anzeigen \(30 von 130 noch verborgen\)/ })
    .click();
  await expect(page.getByTestId('inbox-row')).toHaveCount(130);
  await expect(page.getByRole('button', { name: /Weitere anzeigen/ })).toHaveCount(0);
});

for (const segment of ['aufgaben', 'umsaetze'] as const) {
  test(`legacy inbox panel URLs lead to the existing page (${segment})`, async ({ page }) => {
    // The shared ledger can legitimately auto-open either part; both must render after redirect.
    const task: InboxStored = {
      type: 'stored',
      id: 'legacy-panel-task',
      kind: 'stale_value',
      title: 'Synthetische Altlink-Aufgabe',
      detail: 'Synthetische Quelle erneut prüfen.',
      refType: 'fx',
      refId: 'synthetic-legacy-source',
      urgent: false,
      createdAt: '2026-09-17T10:00:00.000Z',
    };
    const booking: InboxBooking = {
      type: 'booking',
      id: 'legacy-panel-booking',
      bookingId: 'legacy-panel-booking',
      kind: 'uncategorized',
      urgent: false,
      date: '2026-09-17',
      accountName: 'Synthetisches Altlink-Konto',
      payeeName: 'Synthetischer Altlink-Umsatz',
      memo: null,
      amountCents: -1200,
      currency: 'EUR',
      status: 'pending',
      source: 'manual',
      missingSplits: 1,
    };
    await page.route('**/api/inbox/count', (route) =>
      route.fulfill({ json: { asOf: '2026-09-17', count: 1 } }),
    );
    await page.route(
      (url) => url.pathname === '/api/inbox',
      (route) =>
        fulfillInboxFixture(route, {
          asOf: '2026-09-17',
          count: 1,
          entries: segment === 'aufgaben' ? [task] : [booking],
          segment,
          segments:
            segment === 'aufgaben' ? { umsaetze: 0, aufgaben: 1 } : { umsaetze: 1, aufgaben: 0 },
          taskSources: {
            accounts: 0,
            receipts: 0,
            plan: 0,
            payslips: 0,
            other: segment === 'aufgaben' ? 1 : 0,
          },
          accountReminders: [],
        }),
    );
    const initialRequest = page.waitForRequest(
      (request) => new URL(request.url()).pathname === '/api/inbox',
    );
    await page.goto('/konten?panel=posteingang');
    await expect(page).toHaveURL(
      (url) => url.pathname === '/konten/pruefen' && url.searchParams.get('von') === '/konten',
    );
    await expect(page.getByRole('dialog', { name: 'Posteingang', exact: true })).toHaveCount(0);
    const initialUrl = new URL((await initialRequest).url());
    expect(initialUrl.searchParams.get('segment')).toBe('auto');
    expect(initialUrl.searchParams.get('limit')).toBe('100');
    expect(initialUrl.searchParams.get('offset')).toBe('0');
    await expect(
      page.getByRole('group', { name: 'Teil von Prüfen' }).getByRole('button', {
        name:
          segment === 'aufgaben'
            ? (await redesignLoaded(page))
              ? 'Aufgaben'
              : 'Aufgaben · 1'
            : (await redesignLoaded(page))
              ? 'Umsätze'
              : 'Umsätze · 1',
        exact: true,
      }),
    ).toHaveAttribute('aria-pressed', 'true');
    if (segment === 'aufgaben') {
      await expect(
        page.getByRole('heading', { name: 'Offene Aufgaben · 1', exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole('table', { name: 'Alle offenen Aufgaben nach Quelle', exact: true }),
      ).toBeVisible();
      await page
        .getByRole('button', {
          name: (await redesignLoaded(page))
            ? 'Prüfen · Weitere Aufgaben'
            : 'Weitere Aufgaben öffnen',
          exact: true,
        })
        .click();
    }
    await expect(page.getByRole('heading', { name: 'Offene Entscheidungen' })).toBeVisible();
    const row = page.getByTestId('inbox-row').filter({
      hasText:
        segment === 'aufgaben' ? 'Synthetische Altlink-Aufgabe' : 'Synthetischer Altlink-Umsatz',
    });
    await expect(row).toBeVisible();
    await expect(row).toContainText(
      segment === 'aufgaben' ? 'Synthetische Quelle erneut prüfen.' : 'Synthetisches Altlink-Konto',
    );
  });
}
