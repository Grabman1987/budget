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

test('Astra covers a standalone page only while opted in', async ({ page }) => {
  await page.goto('/missing-test-route?astra=1');
  const standalone = page.locator('main.not-found');
  await expect(standalone).toBeVisible();
  await expect(page.locator('[data-budget-astra="2"] main.not-found')).toBeVisible();
  await page.goto('/missing-test-route?astra=0');
  await expect(standalone).toBeVisible();
  await expect(page.locator('[data-budget-astra]')).toHaveCount(0);
});

test('Astra shows one heading and one close button in the contact form', async ({
  page,
  isMobile,
}) => {
  await page.goto('/konten/kontakte?astra=1');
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
