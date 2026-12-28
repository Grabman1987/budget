import { sampleTest as test, expect } from './sample';
import { redesignLoaded } from './ledger-helpers';

test('a payment keeps a readable name beside its open details', async ({ page }) => {
  await page.goto('/plan/erwartet');
  test.skip(!(await redesignLoaded(page)) || page.viewportSize()!.width < 768, 'desktop layout');
  await page.getByRole('button', { name: 'Fälligkeiten aktualisieren', exact: true }).click();
  const name = page.locator('.xp-table tr.prow .xp-name').first();
  await name.click();
  await expect(page.locator('.payments-reference-detail')).toBeVisible();
  expect((await page.locator('.xp-next th.col-name').boundingBox())!.width).toBeGreaterThan(150);
});
