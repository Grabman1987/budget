import { detectHeuteRedesign } from './heute-visual-fixture';
import AxeBuilder from '@axe-core/playwright';
import { sampleTest as test, expect as baseExpect } from './sample';

const expect = baseExpect.configure({ timeout: 15_000 });

let redesign = false;
test.beforeAll(async ({ browser }) => {
  redesign = await detectHeuteRedesign(browser);
});

test('actual monthly pace starts on the first phone screen and both folds clear bottom controls', async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    localStorage.removeItem('budget-heute-more-phone');
    localStorage.removeItem('budget-heute-more-desktop');
  });
  if (redesign) {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await page.goto('/?monat=2026-09&period=month');
        await expect(page.locator('.hv-revisions tbody tr').first()).toBeVisible();
        const lead = (await page.locator('.hv-lead-value').boundingBox())!;
        const action = (await page.locator('.hv-revisions a').first().boundingBox())!;
        expect(lead.y + lead.height).toBeLessThanOrEqual(780);
        if (width === 390) expect(action.y + action.height).toBeLessThanOrEqual(780);
        else await page.locator('.hv-revisions a').first().scrollIntoViewIfNeeded();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await page.locator('.hv-pace').getByRole('link', { name: 'Pace', exact: true }).click();
        await expect(page.getByTestId('heute-pace-chart')).toBeVisible();
        await expect(
          page.getByRole('link', { name: 'Zurück zu Heute', exact: true }),
        ).toBeVisible();
        expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toEqual([]);
      }
      await page.goto('/heute/details/month?monat=2026-09&period=month');
      const fold = page.getByRole('button', { name: 'Mehr zum Monat', exact: true });
      await expect(fold).toHaveAttribute('aria-expanded', 'false');
      await fold.click();
      await expect(fold).toHaveAttribute('aria-expanded', 'true');
      await fold.scrollIntoViewIfNeeded();
      const box = (await fold.boundingBox())!;
      const tab = (await page.locator('.tabbar').boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(tab.y);
    }
    return;
  }
  const configured = page.viewportSize()!;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    if (info.project.name === 'desktop') {
      await page.setViewportSize(configured);
      await page.goto('/?monat=2026-09&period=month');
      await expect(page.getByTestId('heute-wealth-history')).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      for (const selector of redesign
        ? ['.heute-lead', '.heute-attention']
        : [
            '.heute-kennzahlen',
            '[data-testid="heute-pace-chart"]',
            '[data-testid="heute-wealth-history"]',
          ]) {
        const box = (await page.locator(selector).boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(900);
      }
    }
    const phoneSizes =
      configured.width === 390 && configured.height !== 844
        ? [configured, { width: 390, height: 844 }]
        : [{ width: 390, height: 844 }];
    for (const viewport of phoneSizes) {
      await page.setViewportSize(viewport);
      await page.goto('/?monat=2026-09&period=month');
      await expect(page.getByTestId('heute-wealth-history')).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(() => window.scrollTo(0, 0));
      const firstScreen =
        redesign && viewport.height < 844
          ? page.locator('.heute-priorities .attention-row').first()
          : page.locator('#heute-pace-title');
      const pace = (await firstScreen.boundingBox())!;
      expect(pace.y).toBeGreaterThanOrEqual(0);
      expect(pace.y, 'the actual monthly chart section starts below the first screen').toBeLessThan(
        viewport.height,
      );
      if (redesign && viewport.height < 844) {
        const primary = (await page.locator('.heute-primary-answer').boundingBox())!;
        expect(primary.y).toBeGreaterThanOrEqual(0);
        expect(primary.y + primary.height).toBeLessThanOrEqual(viewport.height);
        const chart = page.getByTestId('heute-pace-chart');
        await page
          .locator('#heute-pace-title')
          .evaluate((element) => element.scrollIntoView({ block: 'center' }));
        await expect(chart).toBeVisible();
        await expect(chart).toBeInViewport();
        const title = (await page.locator('#heute-pace-title').boundingBox())!;
        expect(title.y).toBeGreaterThanOrEqual(0);
        expect(title.y + title.height).toBeLessThanOrEqual(viewport.height);
        await page.evaluate(() => window.scrollTo(0, 0));
      }
      const order = await page
        .locator(
          redesign
            ? '.heute-work-main > section, .heute-work-aside > .heute-wealth-line'
            : '.heute-overview-charts > section',
        )
        .evaluateAll((sections) =>
          sections.map((section) => section.getAttribute('aria-labelledby')),
        );
      expect(order).toEqual(['heute-pace-title', 'heute-forecast-title', 'heute-wealth-title']);
      const fold = page.getByRole('button', { name: 'Mehr zum Monat' });
      await expect(fold).toHaveAttribute('aria-expanded', 'false');
      for (const open of [false, true]) {
        if (open) await fold.click();
        await expect(fold).toHaveAttribute('aria-expanded', String(open));
        await page.evaluate(async () => {
          window.scrollTo(0, document.documentElement.scrollHeight);
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
        });
        await expect(page.locator('.fab')).toBeHidden();
        const bottom = await page.evaluate(() => window.scrollY);
        await page.evaluate(async () => {
          window.scrollBy(0, -60);
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
        });
        expect(await page.evaluate(() => window.scrollY)).toBeLessThan(bottom);
        await expect(page.locator('.fab')).toBeVisible();
        const controls = await page
          .locator('.tabbar, .fab')
          .evaluateAll((elements) =>
            elements.map((element) => element.getBoundingClientRect().top),
          );
        const controlsTop = Math.min(...controls);
        const last = page
          .locator('.heute li:visible, .heute .heute-more p:visible, .heute .heute-more a:visible')
          .last();
        const row = (await last.boundingBox())!;
        expect(row.y).toBeGreaterThanOrEqual(0);
        expect(row.y + row.height).toBeLessThanOrEqual(controlsTop);
        if (!open) {
          const booking = (await page.locator('.heute-booking').last().boundingBox())!;
          expect(booking.y).toBeGreaterThanOrEqual(0);
          expect(booking.y + booking.height).toBeLessThanOrEqual(controlsTop);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toEqual([]);
        for (const target of await page
          .locator(
            '.heute-lead-head .btn, .heute-primary-answer > .btn, .pace-context-toggle, .heute-compact-forecast-head .btn, .heute-more > button, .heute-wealth-line > a',
          )
          .all()) {
          const box = (await target.boundingBox())!;
          expect(box.width).toBeGreaterThanOrEqual(44);
          expect(box.height).toBeGreaterThanOrEqual(44);
        }
        await page.screenshot({
          path: info.outputPath(
            `575-${viewport.height}-${colorScheme}-${open ? 'open' : 'closed'}.png`,
          ),
        });
      }
    }
  }
});
