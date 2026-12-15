import AxeBuilder from '@axe-core/playwright';
import { sampleTest as test, expect } from './sample';

// Invented sample ledger only.
const PATH = '/reports/kosten-gehalt';

test('selection, period and drilldown survive a reload and stay accessible', async ({
  page,
}, info) => {
  if (info.project.name !== 'desktop') await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${PATH}?zeitraum=Alles`);
  const body = page.getByTestId('cost-salary-report');
  const picker = page.getByTestId('cost-salary-selection');
  await expect(picker).toHaveAttribute('open', '');
  await picker.getByRole('group', { name: 'Fixe Kosten' }).getByRole('checkbox').first().check();
  await expect(page).toHaveURL(/kategorien=/);
  await expect(page.getByTestId('cost-salary-years-chart')).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/kategorien=.*/);
  await expect(page).toHaveURL(/zeitraum=Alles/);
  await expect(page.getByTestId('report-verdict')).toContainText('des Nettogehalts');

  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await expect(page.getByTestId('cost-salary-months-chart')).toBeVisible();
    const axe = await new AxeBuilder({ page })
      .include('[data-testid="cost-salary-report"]')
      .analyze();
    expect(axe.violations).toEqual([]);
    // The page itself never scrolls sideways; tables scroll inside their region.
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
    await page.screenshot({ path: info.outputPath(`cost-salary-${theme}.png`), fullPage: true });
  }

  const year = page.getByTestId('cost-salary-years').locator('tbody button').first();
  await year.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByTestId('cost-salary-bookings');
  await expect(panel.getByText('Summe Gehalt')).toBeVisible();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(year).toBeFocused();

  // A shared link with a category that is gone answers with a hint.
  await page.goto(`${PATH}?zeitraum=Alles&kategorien=${encodeURIComponent('["gibt-es-nicht"]')}`);
  await expect(
    body.getByText('Eine gewählte Kategorie steht nicht mehr zur Auswahl.'),
  ).toBeVisible();
});
