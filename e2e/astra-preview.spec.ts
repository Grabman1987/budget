import type { Locator } from '@playwright/test';
import { astraFixture, longAccount, longCategory, longSecurity } from './astra-fixture';
import { openSpendingGroups } from './income-spending-controls';
import { expect, sampleTest as test } from './sample';

test('Astra keeps capture reachable by keyboard and restores the original shell', async ({
  page,
  isMobile,
}) => {
  const app = page.locator('.app');
  await page.goto('/?astra=0');
  await expect(app).toBeVisible();
  const original = await app.getAttribute('data-budget-redesign');
  await expect(page.locator('[data-budget-astra]')).toHaveCount(0);

  await page.goto('/?astra=1');
  await expect(app).toHaveAttribute('data-budget-astra', '2');
  await expect(page.getByTestId('heute-lead-value')).toBeVisible();
  const capture = page.locator(isMobile ? '.fab' : '.page-header-booking');
  if (isMobile) {
    const dock = await page.locator('.tabbar').boundingBox();
    const last = await page.locator('.tabbar a').last().boundingBox();
    const target = await capture.boundingBox();
    expect(target!.y).toBeGreaterThanOrEqual(dock!.y);
    expect(target!.x).toBeGreaterThanOrEqual(last!.x + last!.width);
    expect(target!.width).toBeGreaterThanOrEqual(44);
    expect(target!.height).toBeGreaterThanOrEqual(44);
  }
  await capture.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Buchung erfassen' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await page.goto('/reports');
  await expect(app).toHaveAttribute('data-budget-astra', '2');
  await page.locator('.report-hub-list a[href="/reports/vermoegen-schulden"]').click();
  await expect(page.getByTestId('ad-net')).toBeVisible();
  await page.goto('/?astra=0');
  await expect(app).toBeVisible();
  await expect(page.locator('[data-budget-astra]')).toHaveCount(0);
  expect(await app.getAttribute('data-budget-redesign')).toBe(original);
});

test('Astra is the standard design and the way back survives an app restart', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await expect(page.locator('.app')).toHaveAttribute('data-budget-astra', '2');
  await page.goto('/?astra=0');
  await expect(page.locator('.app')).toBeVisible();
  await page.close();
  // A new tab has no session storage, like an installed app after a restart.
  const restarted = await context.newPage();
  await restarted.goto('/plan/monat');
  await expect(restarted.locator('.app')).toHaveAttribute('data-budget-redesign', '1');
  await expect(restarted.locator('[data-budget-astra]')).toHaveCount(0);
  await restarted.goto('/plan/monat?astra=1');
  await expect(restarted.locator('.app')).toHaveAttribute('data-budget-astra', '2');
});

test('Astra keeps the spent and committed portions visible in dark mode', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/?astra=1');
  const bar = page.locator('.hv-chain-bar');
  await expect(bar).toBeVisible();
  expect((await bar.boundingBox())!.height).toBeGreaterThan(1);
  await expect(bar.locator('.hv-segment-0')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(bar.locator('.hv-segment-1')).not.toHaveCSS('background-image', 'none');
});

test('Astra marks waiting work only on the occupied sample segment and the header', async ({
  page,
}) => {
  await page.goto('/konten/pruefen?astra=1');
  const segments = page.getByRole('group', { name: 'Teil von Prüfen' });
  const tasks = segments.getByRole('button', { name: 'Aufgaben', exact: true });
  const sales = segments.getByRole('button', { name: 'Umsätze', exact: true });
  await expect(tasks).toBeVisible();
  await expect(tasks).toHaveAccessibleDescription('Offene Einträge');
  await expect(sales).toHaveAccessibleDescription('');
  const header = page.locator('.page-header .review-pill');
  await expect(header).toHaveAccessibleName('Prüfen, offene Einträge');
  for (const control of [header, tasks, sales]) {
    const marker = await control.evaluate((el) => getComputedStyle(el, '::after').content);
    expect(marker).toBe(control === sales ? 'none' : '""');
  }
});

test('Astra covers a standalone page unless opted out', async ({ page }) => {
  await page.goto('/missing-test-route?astra=1');
  const standalone = page.locator('main.not-found');
  await expect(standalone).toBeVisible();
  await expect(page.locator('[data-budget-astra="2"] main.not-found')).toBeVisible();
  await page.goto('/missing-test-route?astra=0');
  await expect(standalone).toBeVisible();
  await expect(page.locator('[data-budget-astra]')).toHaveCount(0);
});

test('Astra indents categories further than their group in the month plan', async ({
  page,
  isMobile,
}) => {
  await page.goto('/plan/monat?astra=1');
  const table = page.locator('.ptable-zero');
  const groups = table.locator('tr.pgroup:not(.prow)');
  const categories = table.locator('tr.prow:not(.psingle)');
  await expect(categories.first()).toBeVisible();
  const left = (rows: Locator, target: string) =>
    rows
      .locator(target)
      .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)));
  if (isMobile) {
    const group = Math.max(...(await left(groups, '.grp-toggle > svg')));
    const category = Math.min(...(await left(categories, '.pname')));
    const inset = await categories
      .locator('.pname')
      .first()
      .evaluate((el) => parseFloat(getComputedStyle(el).paddingInlineStart));
    expect(category + inset).toBeGreaterThan(group);
    return;
  }
  for (const width of [768, 1280, 1362, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const box = '.plan-select input';
    const [header] = await left(table.locator('thead'), box);
    const edge = [...(await left(groups, box)), ...(await left(table.locator('.psingle'), box))];
    expect(edge.length, `${width}px`).toBeGreaterThan(2);
    for (const x of edge) expect(Math.abs(x - header!), `${width}px`).toBeLessThanOrEqual(1);
    for (const x of await left(categories, box))
      expect(x - header!, `${width}px`).toBeGreaterThanOrEqual(16);
    for (const row of [groups.first(), table.locator('.psingle').first()]) {
      await row.hover();
      const grip = row.locator('.cat-grip');
      await expect(grip).toHaveCSS('opacity', '1');
      const bounds = (await grip.boundingBox())!;
      expect(bounds.x + bounds.width, `${width}px`).toBeLessThanOrEqual(header!);
    }
  }
});

test('Astra shows one heading and one close button in the contact form', async ({
  page,
  isMobile,
}) => {
  await page.goto('/konten/kontakte?astra=1');
  await expect(page.locator('.konten-frame-contacts .area-page-menu')).toBeVisible();
  await expect(page.locator('main .titleblock')).toHaveCount(0);
  const opener = page.getByRole('button', { name: 'Neuer Kontakt' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Neuer Kontakt' });
  await expect(dialog.locator('.bk-head > h2:visible')).toHaveText(['Neuer Kontakt']);
  await expect(dialog.locator('h2.sr-only')).toHaveText('Neuer Kontakt');
  await expect(dialog.getByRole('button', { name: 'Schließen', exact: true })).toHaveCount(1);
  await expect(dialog.getByRole('button', { name: 'Blatt schließen', exact: true })).toHaveCount(
    isMobile ? 1 : 0,
  );
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('Astra moves focus to the account heading without framing it and preserves keyboard focus', async ({
  page,
  isMobile,
}) => {
  await page.goto('/konten/acc-giro?astra=1');
  const heading = page.getByRole('heading', {
    name: 'Girokonto',
    exact: true,
    level: isMobile ? 1 : 2,
  });
  await expect(heading).toBeFocused();
  expect(await heading.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none');
  await page.keyboard.press('Tab');
  const control = page.locator(':is(button,a,summary,input,select):focus-visible');
  await expect(control).toBeVisible();
  await expect(control).toHaveCSS('outline-style', 'solid');
  const low = page.getByTestId('balance-chart-low').locator('text');
  await expect(low).toBeAttached();
  expect(
    await low.evaluate((el) => {
      const label = el.getBoundingClientRect();
      return (
        label.bottom <
        el.closest('svg')!.querySelector('[role="slider"]')!.getBoundingClientRect().top
      );
    }),
  ).toBe(true);
});

test('Astra matches investment and debt keys to the chart and keeps the bridge compact', async ({
  page,
  isMobile,
}) => {
  await page.goto('/vermoegen?astra=1');
  const chart = page.getByTestId('wealth-compact-chart');
  const key = page.locator('.wealth-course .chart-legend');
  await expect(key.locator('circle')).toBeVisible();
  for (const selector of ['.wealth-net-flows', '.wealth-deposit']) {
    const mark = chart.locator(selector).first();
    await expect(mark).toBeVisible();
    for (const property of ['stroke', 'stroke-dasharray', 'fill']) {
      await expect(key.locator(selector)).toHaveCSS(
        property,
        await mark.evaluate((el, prop) => getComputedStyle(el).getPropertyValue(prop), property),
      );
    }
  }
  await expect(chart.locator('.wealth-net-flows')).not.toHaveCSS('stroke-dasharray', 'none');
  await page.goto('/reports/vermoegen-schulden?astra=1');
  await expect(page.locator('.assets-debts-report .rf-sq-debt')).toHaveCSS(
    'border-style',
    'dashed',
  );
  const figure = page.getByTestId('ad-net');
  await expect(figure.locator('.cents')).toHaveCSS(
    'font-size',
    await figure.evaluate((el) => getComputedStyle(el).fontSize),
  );
  const row = page.locator('.assets-debts-report .rf-table-whole tr:has(.rf-month-btn)').first();
  await expect(row).toBeVisible();
  expect((await row.boundingBox())!.height).toBe(isMobile ? 44 : 36);
});

test('Astra removes only the repeated headline and signs spending changes', async ({ page }) => {
  await page.goto('/reports/ausgaben?astra=1');
  await expect(page.getByTestId('report-frame-result')).toContainText('€');
  await expect(page.getByTestId('report-verdict')).toHaveCount(0);
  await openSpendingGroups(page);
  await expect(page.locator('.sa-delta-heading')).toContainText('Änderung');
  await expect(page.locator('.sa-group-row .sa-delta').first()).toHaveText(/^\+/);
  await page.locator('.sa-group-name').first().click();
  await expect(
    page.locator('.sa-category-rows:visible .sa-delta').filter({ hasText: /^\+/ }).first(),
  ).toBeVisible();
  await page.goto('/reports/budgettreue?astra=1');
  await expect(page.getByTestId('report-calculation')).toContainText('Rest zum Monatsplan');
  await expect(page.getByTestId('report-verdict')).toHaveCount(0);
  await page.goto('/reports/vermoegen-schulden?astra=1');
  await expect(page.getByTestId('report-verdict')).toContainText('Schuldenstand');
});

test.describe('Astra at desktop zoom', () => {
  test.use({ deviceScaleFactor: 1.25 });
  test.afterEach(async ({ page }) => {
    // The payments page can still be fetching its background budget summary.
    await page.unrouteAll({ behavior: 'wait' });
  });
  for (const [width, tree] of [
    [1280, 360],
    [1362, 325],
    [1362, 360],
  ] as const) {
    test(`Astra shows complete amount columns at ${width}px, tree ${tree}px`, async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'Desktop table layout');
      await page.setViewportSize({ width, height: 900 });
      await astraFixture(page, tree);
      for (const [path, selector, fixture] of [
        ['/plan/monat', '.ptable-zero td.col-num', longCategory],
        ['/konten/acc-giro', '.ktx-account td.kc-num', longCategory],
        ['/vermoegen/portfolio/positionen', '.wealth-position-table td.num', longSecurity],
        ['/plan/erwartet', '.xp-next td.col-num', longAccount],
      ] as const) {
        await page.goto(path + '?astra=1');
        await expect(
          page.locator('main').getByText(fixture, { exact: true }).first(),
        ).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        const amounts = page.locator(selector).filter({ hasText: '€' });
        await expect(amounts.first()).toBeVisible();
        const clipped = await amounts.evaluateAll((cells) =>
          cells.flatMap((cell) => {
            const nodes = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
            for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
              if (!node.textContent?.includes('€') || node.parentElement?.closest('.sr-only'))
                continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              const text = range.getBoundingClientRect();
              if (!text.width) continue;
              for (let el = node.parentElement; el; el = el.parentElement) {
                if (el !== cell && getComputedStyle(el).overflowX === 'visible') continue;
                const bounds = el.getBoundingClientRect();
                if (
                  text.left < Math.max(0, bounds.left) - 1 ||
                  text.right > Math.min(innerWidth, bounds.right) + 1
                )
                  return [node.textContent + ' in ' + el.className];
              }
            }
            return [];
          }),
        );
        expect.soft(clipped, path).toEqual([]);
        if (path !== '/plan/monat') {
          const label = page.locator('main').getByText(fixture, { exact: true }).first();
          await expect(label).toHaveAttribute('title', fixture);
          await expect(label).toHaveCSS('white-space', 'nowrap');
          await expect(label).toHaveCSS('text-overflow', 'ellipsis');
        }
        if (path === '/plan/monat') {
          const scroll = page.locator('.pmulti-scroll');
          expect.soft(await scroll.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
          await expect
            .soft(page.locator('[data-category-id="cat-miete"] .cat-icon'))
            .toHaveCount(0, { timeout: 500 });
          await expect.soft(page.locator('#acct-tree-budget .acct-amount.is-pill')).toHaveCount(2);
          await expect
            .soft(page.locator('.sidebar .acct-amount.is-pill').first())
            .toHaveCSS('border-style', 'solid', { timeout: 500 });
        }
      }
    });
  }
});
