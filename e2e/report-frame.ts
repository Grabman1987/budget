import { expect, type Page } from '@playwright/test';

/** The build under test decides the presentation; Node's environment is not authoritative. */
export async function redesignReportsOn(page: Page) {
  await expect(page.locator('.app')).toBeVisible();
  return (await page.locator('.app').getAttribute('data-budget-redesign')) === '1';
}
export async function revealReportDetail(page: Page) {
  if (await redesignReportsOn(page)) {
    const summary = page.locator('.redesign-report-detail:not([open]) > summary');
    if (await summary.count()) await summary.click();
  }
}

/**
 * The assessment of a loaded report. Astra states a result once: an assessment that would only
 * repeat the headline is left out, so the headline carries the statement there.
 */
export async function reportStatement(page: Page) {
  const verdict = page.getByTestId('report-verdict');
  if (!(await redesignReportsOn(page))) return verdict;
  await expect(page.getByTestId('report-frame-basis')).not.toHaveText('wird geladen', {
    timeout: 45_000,
  });
  await page.waitForLoadState('networkidle');
  return (await verdict.count()) ? verdict : page.getByTestId('report-frame-result');
}

export async function openPaperView(page: Page) {
  if (await redesignReportsOn(page)) {
    const yearly = new URL(page.url()).pathname === '/reports/jahresreport';
    await page.getByLabel('Bericht wechseln', { exact: true }).click();
    await page
      .getByRole('link', {
        name: yearly ? 'A4 Druckblatt · Jahr' : 'A4 Druckblatt · Monat',
        exact: true,
      })
      .click();
    await expect(page).toHaveURL(/darstellung=druckblatt/);
  }
}
export async function revealComparisonDetail(page: Page) {
  if (await redesignReportsOn(page)) {
    const panel = page.locator('.period-comparison-detail');
    await expect(panel).toBeVisible();
    if ((await panel.getAttribute('open')) === null) await panel.locator('summary').click();
  }
}
