import AxeBuilder from '@axe-core/playwright';
import { sampleTest as test, expect } from './sample';

// Invented sample ledger only.
const PATH = '/reports/einnahmen-ausgaben?darstellung=normalmonat';

test('the normal month answers on top, adds up and opens its bookings by keyboard', async ({
  page,
}, info) => {
  if (info.project.name !== 'desktop') await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(PATH);
  const body = page.getByTestId('normal-month-report');
  const calc = page.getByTestId('normal-month-calc');
  await expect(
    calc.getByRole('rowheader', { name: '= Normaler Monat', exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId('normal-month-chart')).toBeVisible();
  await expect(page.getByTestId('normal-month-balance')).toBeVisible();
  await expect(page.getByTestId('normal-month-drivers')).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/darstellung=normalmonat/);
  await expect(calc).toBeVisible();

  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await expect(page.getByTestId('normal-month-chart')).toBeVisible();
    const axe = await new AxeBuilder({ page })
      .include('[data-testid="normal-month-report"]')
      .analyze();
    expect(axe.violations).toEqual([]);
    // The page itself never scrolls sideways; tables scroll inside their region.
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
    await page.screenshot({ path: info.outputPath(`normal-month-${theme}.png`), fullPage: true });
  }

  // Every figure opens its bookings, whose sum is the figure (no mismatch alert).
  const running = calc.getByRole('button', { name: / – Laufende Ausgaben, Buchungen zeigen$/ });
  await running.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByTestId('normal-month-bookings');
  await expect(panel.getByRole('rowheader', { name: 'Summe' })).toBeVisible();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await expect(panel.getByRole('link').first()).toHaveAttribute(
    'href',
    /\/konten\/buchungen\?buchung=/,
  );
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(running).toBeFocused();

  // The report menu offers the presentation as an entry of its report.
  await expect(body.getByRole('link', { name: 'Zurück zu Einnahmen und Ausgaben' })).toBeVisible();
});
