import { expect, sampleTest as test } from './sample';

test('Astra keeps capture reachable by keyboard and restores the original shell', async ({
  page,
  isMobile,
}) => {
  const app = page.locator('.app');
  await page.goto('/');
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
