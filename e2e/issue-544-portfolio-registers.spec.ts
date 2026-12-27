import {
  gotoWealthAnalysis,
  portfolioNavigation,
  selectPortfolioView,
  wealthRedesign,
} from './wealth-navigation';
import { withShellControls } from './shell-actions';
import AxeBuilder from '@axe-core/playwright';
import type { PortfolioPerformanceHistory, PortfolioPositionsView } from '@budget/db';
import type { Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { expect, sampleTest as test } from './sample';

const registers = [
  ['Übersicht', '/vermoegen/portfolio'],
  ['Positionen', '/vermoegen/portfolio/positionen'],
  ['Allokation', '/vermoegen/portfolio/allokation'],
  ['Sparpläne', '/vermoegen/portfolio/sparplaene'],
  ['Kennzahlen', '/vermoegen/portfolio/kennzahlen'],
] as const;

test('portfolio navigation rows do not overlap at the 640px shell breakpoint', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 640, height: 900 });
  await gotoWealthAnalysis(page, '/vermoegen/portfolio');
  await expect(page.getByTestId('portfolio-overview-chart')).toBeVisible();
  const area = (await wealthRedesign(page))
    ? page.locator('.area-page-menu').first()
    : page.getByRole('navigation', { name: 'Register von Vermögen', exact: true });
  const portfolio = await portfolioNavigation(page);
  const areaBox = (await area.boundingBox())!;
  const portfolioBox = (await portfolio.boundingBox())!;
  expect(portfolioBox.y).toBeGreaterThanOrEqual(areaBox.y + areaBox.height);
  for (const link of await portfolio.getByRole('link').all()) {
    const box = (await link.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(640);
  }
  await page.screenshot({ path: info.outputPath('640-registers.png'), fullPage: false });
});

async function expectLoadedRegister(page: Page, label: (typeof registers)[number][0]) {
  // Measure the loaded register, not the shorter loading shell after reload.
  if (label === 'Übersicht')
    await expect(page.getByTestId('portfolio-overview-chart')).toBeVisible();
  if (label === 'Übersicht' || label === 'Positionen')
    await expect(page.getByTestId('portfolio-value')).toHaveText('88.000,00 €');
  if (label === 'Positionen')
    await expect(
      page.locator((await wealthRedesign(page)) ? '.wealth-position-table' : '.portfolio-table'),
    ).toBeVisible();
  if (label === 'Allokation')
    await expect(
      page.locator((await wealthRedesign(page)) ? '.wealth-allocation-table' : '.vallo'),
    ).toBeVisible();
  if (label === 'Sparpläne')
    await expect(
      page.getByRole('region', { name: 'Sparpläne', exact: true }).getByRole('table'),
    ).toBeVisible();
  if (label === 'Kennzahlen')
    await expect(page.getByRole('link', { name: 'Portfolio-Auswertung öffnen' })).toBeVisible();
}

// Keep the complete sequential journey; accessibility/captures get independent register cases.
test('five portfolio registers preserve period across navigation and reload', async ({ page }) => {
  await gotoWealthAnalysis(page, '/vermoegen/portfolio?zeitraum=3J');
  await expectLoadedRegister(page, 'Übersicht');
  const redesign = await wealthRedesign(page);
  for (const [label, path] of registers) {
    let nav = await portfolioNavigation(page);
    await expect(nav.getByRole('link')).toHaveCount(5);
    await selectPortfolioView(page, label);
    // The metrics moved into the Portfolio-Auswertung report (#1157); its bookmark keeps the period.
    if (redesign && label === 'Kennzahlen') {
      await expect(page).toHaveURL(
        (url) =>
          url.pathname === '/reports/pallocation' &&
          url.searchParams.get('zeitraum') === '3J' &&
          url.searchParams.get('ansicht') === 'kennzahlen',
      );
      await page.reload();
      await expect(page).toHaveURL(
        (url) =>
          url.pathname === '/reports/pallocation' && url.searchParams.get('zeitraum') === '3J',
      );
      await expect(
        page.getByRole('heading', { name: 'Portfolio-Auswertung', exact: true }).first(),
      ).toBeVisible();
      continue;
    }
    const destination = path;
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === destination &&
        url.searchParams.get('zeitraum') === '3J' &&
        (!redesign || label !== 'Übersicht' || url.searchParams.get('ansicht') === 'analyse'),
    );
    await expectLoadedRegister(page, label);
    nav = await portfolioNavigation(page);
    expect(new URL(page.url()).pathname).toBe(path);
    expect(new URL(page.url()).searchParams.get('zeitraum')).toBe('3J');
    await expect(nav.getByRole('link', { name: label, exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await page.reload();
    await expectLoadedRegister(page, label);
    nav = await portfolioNavigation(page);
    await expect(nav.getByRole('link', { name: label, exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expectLoadedRegister(page, label);
  }
});

// Each register retains both themes and every existing accessibility/geometry oracle at 30s.
for (const [label, path] of registers) {
  test(`${label}: portfolio register fits accessible light and dark pages`, async ({
    page,
  }, info) => {
    if (label === 'Übersicht') await gotoWealthAnalysis(page, `${path}?zeitraum=3J`);
    else await page.goto(`${path}?zeitraum=3J`);
    const nav = await portfolioNavigation(page);
    await expectLoadedRegister(page, label);
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.dataset['theme'] = value;
      }, theme);
      await page.evaluate(() => document.fonts.ready);
      expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toEqual([]);
      const dimensions = await page.evaluate(() => ({
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
      }));
      expect(dimensions.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      if (info.project.name === 'desktop') expect(dimensions.height).toBeLessThanOrEqual(1800);
      for (const link of await nav.getByRole('link').all()) {
        const box = (await link.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
        // 44 px on touch, 36 px for the mouse.
        expect(box.height).toBeGreaterThanOrEqual(info.project.name === 'desktop' ? 36 : 44);
        expect(await link.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
          true,
        );
      }
      await page.screenshot({
        path: info.outputPath(`${label}-${theme}.png`),
        fullPage: false,
      });
    }
  });
}

// Independent sample arithmetic: 88,000 EUR of securities, excluding depot cash.
test('portfolio endpoint, lead and independently summed positions share exact dated cents', async ({
  page,
  request,
}) => {
  const response = await request.get(
    '/api/portfolio?period=3J&view=securities&history=performance',
  );
  expect(response.ok()).toBe(true);
  const history = (await response.json()).portfolio.performanceHistory.dailyValues;
  expect(history.at(-1)).toMatchObject({ date: '2026-09-17', valueCents: 8_800_000 });
  const positionsResponse = await request.get('/api/portfolio/positions?asOf=2026-09-17');
  expect(positionsResponse.ok()).toBe(true);
  const positions = (await positionsResponse.json()) as PortfolioPositionsView;
  expect(positions.asOf).toBe('2026-09-17');
  expect(positions.valueCents).toBe(8_800_000);
  const rows = positions.classes.flatMap((group) => group.positions);
  expect(rows.every((row) => row.valueCents !== null)).toBe(true);
  expect(rows.reduce((sum, row) => sum + row.valueCents!, 0)).toBe(8_800_000);
  for (const path of ['/vermoegen/portfolio', '/vermoegen/portfolio/positionen']) {
    if (path === '/vermoegen/portfolio') await gotoWealthAnalysis(page, `${path}?zeitraum=3J`);
    else await page.goto(`${path}?zeitraum=3J`);
    await expect(page.getByTestId('portfolio-value')).toHaveText('88.000,00 €');
    await expect(
      page.locator(
        (await wealthRedesign(page)) && path.endsWith('positionen') ? '.wealth-toolbar' : '.vnw',
      ),
    ).toContainText('17.09.2026');
    await expect(
      page.locator(
        (await wealthRedesign(page)) && path.endsWith('positionen')
          ? '.wealth-positions-v3'
          : '.vnw',
      ),
    ).toContainText(
      (await wealthRedesign(page)) && path.endsWith('positionen')
        ? 'ohne Kassa'
        : 'Wertpapiere ohne Depot-Bargeld',
    );
  }
  await page
    .getByRole('region', { name: 'Positionen', exact: true })
    .getByRole('button', { name: 'ETF Welt', exact: true })
    .click();
  await expect(page).toHaveURL(/\/instrument\/[^?]+\?zeitraum=3J$/);
});

test('a closed calendar month uses the chart endpoint date for lead and positions', async ({
  page,
  request,
}) => {
  const response = await request.get(
    '/api/portfolio?period=2026-08..2026-08&view=securities&history=performance',
  );
  expect(response.ok()).toBe(true);
  const endpoint = (await response.json()).portfolio.performanceHistory.dailyValues.at(-1);
  expect(endpoint.date).toBe('2026-08-31');
  expect(endpoint.valueCents).toBe(8_686_069);
  const positionsResponse = await request.get('/api/portfolio/positions?asOf=2026-08-31');
  expect(positionsResponse.ok()).toBe(true);
  const positions = (await positionsResponse.json()) as PortfolioPositionsView;
  expect(positions.asOf).toBe('2026-08-31');
  expect(positions.valueCents).toBe(endpoint.valueCents);
  expect(
    positions.classes
      .flatMap((group) => group.positions)
      .reduce((sum, position) => sum + position.valueCents!, 0),
  ).toBe(endpoint.valueCents);
  for (const path of ['/vermoegen/portfolio', '/vermoegen/portfolio/positionen']) {
    if (path === '/vermoegen/portfolio')
      await gotoWealthAnalysis(page, `${path}?zeitraum=2026-08..2026-08`);
    else await page.goto(`${path}?zeitraum=2026-08..2026-08`);
    await expect(
      page.locator(
        (await wealthRedesign(page)) && path.endsWith('positionen') ? '.wealth-toolbar' : '.vnw',
      ),
    ).toContainText('31.08.2026');
    await expect(page.getByTestId('portfolio-value')).toHaveText('86.860,69 €');
  }
});

test('class mini histories retain the shared period, full class universe and monthly source indexes', async ({
  page,
  request,
}, info) => {
  for (const [period, end] of [
    ['2026-01..2026-05', '2026-05-31'],
    ['2026-08..2026-08', '2026-08-31'],
  ]) {
    const response = await request.get(
      `/api/portfolio?period=${period}&view=securities&history=performance`,
    );
    expect(response.ok()).toBe(true);
    const history = (await response.json()).portfolio
      .performanceHistory as PortfolioPerformanceHistory;
    expect(history.index.at(-1)?.date).toBe(end);
    expect(history.classes.map((cls) => cls.name)).toEqual([
      'Aktien Welt',
      'Schwellenländer',
      'Spekulativ',
      'Ohne Anlageklasse',
    ]);
    await gotoWealthAnalysis(page, `/vermoegen/portfolio?zeitraum=${period}`);
    const classes = page.getByRole('region', { name: 'Anlageklassen im Verlauf', exact: true });
    await expect(classes.getByTestId('portfolio-class-history')).toHaveCount(4);
    await expect(classes.getByRole('heading', { level: 3 })).toHaveText(
      history.classes.map((cls) => cls.name),
    );
    await expect(classes).toContainText('Monatliche TTWROR · Indexbasis 100');
    await expect(classes.getByTestId('portfolio-flow-marker')).toHaveCount(0);
    const dailyMarkers = history.dailyValues.filter(
      (point) => point.depositsCents > 0 || point.withdrawalsCents > 0,
    );
    await expect(page.getByTestId('portfolio-flow-marker')).toHaveCount(dailyMarkers.length);
    await classes.getByText('Klassenverläufe als Tabelle', { exact: true }).click();
    const rows = classes.getByTestId('portfolio-class-history-table').locator('tbody tr');
    await expect(rows).toHaveCount(history.index.length);
    for (const [i, point] of history.index.entries()) {
      const date = `${point.date.slice(8)}.${point.date.slice(5, 7)}.${point.date.slice(0, 4)}`;
      await expect(rows.nth(i).getByRole('rowheader')).toHaveText(date);
      await expect(rows.nth(i).getByRole('cell')).toHaveText(
        history.classes.map((cls) => {
          const value = cls.index.find((entry) => entry.date === point.date)?.portfolio;
          return value == null
            ? 'Nicht verfügbar'
            : new Intl.NumberFormat('de-AT', { maximumFractionDigits: 2 }).format(value);
        }),
      );
    }
    const first = classes.getByTestId('portfolio-class-history').first();
    const clear = await first.locator('figcaption').innerText();
    expect(clear).not.toContain('Nicht verfügbar');
    const chart = first.locator('.chart-interactive');
    await chart.focus();
    for (let i = 1; i < history.index.length; i++) await chart.press('ArrowRight');
    const known = new Intl.NumberFormat('de-AT', { maximumFractionDigits: 2 }).format(
      history.classes[0]!.index.at(-1)!.portfolio!,
    );
    const tooltipId = (await chart.getAttribute('aria-describedby'))
      ?.split(/\s+/)
      .find((id) => id.endsWith('-tooltip'));
    expect(tooltipId).toBeTruthy();
    const tooltip = page.locator(`[id="${tooltipId}"]`);
    await expect(tooltip).toContainText(known);
    await chart.press('Escape');
    await withShellControls(page, async ({ privacy }) => {
      await privacy.click();
    });
    await expect(first.locator('figcaption')).toContainText('Letzter Index: •••');
    await expect(classes.getByTestId('portfolio-class-history-table')).not.toContainText(known);
    await chart.focus();
    for (let i = 1; i < history.index.length; i++) await chart.press('ArrowRight');
    await expect(tooltip).toContainText('•••');
    await expect(tooltip).not.toContainText(known);
    const accessible = await classes
      .locator('[aria-label], [title], [aria-valuetext]')
      .evaluateAll((elements) =>
        elements
          .flatMap((element) => [
            element.getAttribute('aria-label'),
            element.getAttribute('title'),
            element.getAttribute('aria-valuetext'),
          ])
          .join('\n'),
      );
    expect(accessible).not.toContain(known);
    await chart.press('Escape');
    await withShellControls(page, async ({ privacy }) => {
      await privacy.click();
    });
    await expect(first.locator('figcaption')).toHaveText(clear, { useInnerText: true });
    const responseAfter = await request.get(
      `/api/portfolio?period=${period}&view=securities&history=performance`,
    );
    expect((await responseAfter.json()).portfolio.performanceHistory.dailyValues).toEqual(
      history.dailyValues,
    );
    await page.evaluate(
      (theme) => {
        document.documentElement.dataset['theme'] = theme;
      },
      period === '2026-01..2026-05' ? 'light' : 'dark',
    );
    expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toEqual([]);
    await classes.getByText('Klassenverläufe als Tabelle', { exact: true }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );
    if (info.project.name !== 'desktop') {
      const summary = (await classes.locator('summary').boundingBox())!;
      expect(summary.height).toBeGreaterThanOrEqual(44);
      expect(summary.width).toBeGreaterThanOrEqual(44);
    }
    await page.evaluate(() => document.fonts.ready);
    const measurements = [];
    for (const figure of await classes.getByTestId('portfolio-class-history').all()) {
      await figure.scrollIntoViewIfNeeded();
      for (const child of await figure.locator('figcaption > *').all()) {
        const measurement = await child.evaluate((element) => {
          const rect = (bounds: DOMRect) => ({
            left: bounds.left,
            right: bounds.right,
            top: bounds.top,
            bottom: bounds.bottom,
            width: bounds.width,
            height: bounds.height,
          });
          const range = document.createRange();
          range.selectNodeContents(element);
          const clipping = [];
          for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
            const style = getComputedStyle(ancestor);
            const clipX = /^(auto|scroll|hidden|clip)$/.test(style.overflowX);
            const clipY = /^(auto|scroll|hidden|clip)$/.test(style.overflowY);
            if (clipX || clipY) {
              const bounds = ancestor.getBoundingClientRect();
              clipping.push({
                tag: ancestor.tagName,
                className: ancestor.className,
                overflowX: style.overflowX,
                overflowY: style.overflowY,
                clipX,
                clipY,
                bounds: {
                  left: bounds.left + ancestor.clientLeft,
                  right: bounds.left + ancestor.clientLeft + ancestor.clientWidth,
                  top: bounds.top + ancestor.clientTop,
                  bottom: bounds.top + ancestor.clientTop + ancestor.clientHeight,
                },
              });
            }
          }
          return {
            text: element.textContent,
            textRange: rect(range.getBoundingClientRect()),
            element: rect(element.getBoundingClientRect()),
            figure: rect(element.closest('figure')!.getBoundingClientRect()),
            section: rect(element.closest('section')!.getBoundingClientRect()),
            viewport: { left: 0, right: innerWidth, top: 0, bottom: innerHeight },
            clientWidth: element.clientWidth,
            scrollWidth: element.scrollWidth,
            clipping,
          };
        });
        measurements.push(measurement);
      }
    }
    await writeFile(
      info.outputPath(`class-caption-bounds-${period}.json`),
      JSON.stringify(measurements, null, 2),
    );
    for (const measurement of measurements) {
      // Figure/section bounds are diagnostic; only actual viewport or ancestor clipping fails.
      expect(
        measurement.textRange.left,
        `${measurement.text}: viewport left`,
      ).toBeGreaterThanOrEqual(measurement.viewport.left);
      expect(
        measurement.textRange.right,
        `${measurement.text}: viewport right`,
      ).toBeLessThanOrEqual(measurement.viewport.right);
      expect(measurement.textRange.top, `${measurement.text}: viewport top`).toBeGreaterThanOrEqual(
        measurement.viewport.top,
      );
      expect(
        measurement.textRange.bottom,
        `${measurement.text}: viewport bottom`,
      ).toBeLessThanOrEqual(measurement.viewport.bottom);
      for (const ancestor of measurement.clipping) {
        if (ancestor.clipX) {
          expect(measurement.textRange.left).toBeGreaterThanOrEqual(ancestor.bounds.left);
          expect(measurement.textRange.right).toBeLessThanOrEqual(ancestor.bounds.right);
        }
        if (ancestor.clipY) {
          expect(measurement.textRange.top).toBeGreaterThanOrEqual(ancestor.bounds.top);
          expect(measurement.textRange.bottom).toBeLessThanOrEqual(ancestor.bounds.bottom);
        }
      }
    }
    await classes
      .getByTestId('portfolio-class-history')
      .last()
      .locator('figcaption')
      .scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await expect(page.locator('.chart-tooltip')).toHaveCount(0);
    const skip = page.getByRole('link', { name: 'Zum Inhalt springen', exact: true });
    await expect(skip).not.toBeFocused();
    expect(
      await skip.evaluate((element) => element.getBoundingClientRect().bottom),
    ).toBeLessThanOrEqual(0);
    await page.screenshot({
      path: info.outputPath(`class-histories-viewport-${period}.png`),
      fullPage: false,
    });
    await classes.screenshot({ path: info.outputPath(`class-histories-${period}.png`) });
  }
});
