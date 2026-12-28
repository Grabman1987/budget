import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import { test } from './isolated-ledger';

test.use({ ledgerToday: '2026-10-11' });

test('F16: the account page and Prüfen name a changed opening balance until it is undone', async ({
  page,
  isolatedLedger,
}, info) => {
  const write = async (method: string, path: string, data: unknown) => {
    const response = await page.request.fetch(`${isolatedLedger.origin}/api${path}`, {
      method,
      data,
      headers: { origin: isolatedLedger.origin },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { account } = await write('POST', '/accounts', {
    name: 'Muster Giro',
    type: 'checking',
    onBudget: true,
    openingDate: '2026-09-01',
    openingBalanceCents: 10000,
  });
  await write('POST', `/accounts/${account.id}/reconciliation`, {
    date: '2026-09-06',
    statementBalanceCents: 10000,
  });
  const warning = page.getByTestId('reconciliation-warning');
  await page.goto(`/konten/${account.id}`);
  await expect(page.getByTestId('account-balance')).toHaveText('100,00 €');
  await page.waitForLoadState('networkidle');
  await expect(warning).toHaveCount(0);

  const { groupId } = await write('PATCH', `/accounts/${account.id}`, {
    openingBalanceCents: 15000,
    unlockReconciled: true,
  });
  await page.reload();
  await expect(warning).toHaveText(
    /^Abgleich vom 06\.09\.2026: bestätigt 100,00 €, jetzt gebucht 150,00 € \(Differenz \+50,00 €\)\. Ursache: Startsaldo am \d\d\.\d\d\.\d{4} von 100,00 € auf 150,00 € geändert\.$/,
  );
  const text = (await warning.textContent())!;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.screenshot({ path: info.outputPath(`warning-${colorScheme}.png`) });
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  await page.goto('/konten/pruefen?teil=aufgaben');
  const task = page
    .getByRole('row')
    .filter({ hasText: 'Kontoprüfung stimmt nicht mehr · Muster Giro' });
  await expect(async () => {
    if (!(await task.isVisible()))
      await page
        .getByRole('button', { name: /(?:Prüfen · Weitere Aufgaben|Weitere Aufgaben öffnen)/ })
        .click({ timeout: 1000 });
    await expect(task).toContainText(text, { timeout: 1000 });
  }).toPass();
  await task.getByRole('button', { name: 'Was hat sich geändert?' }).click();
  await expect(task.getByText(/Startsaldo geändert · 100,00 € → 150,00 €/)).toBeVisible();

  await write('POST', '/undo', { groupId });
  await page.goto(`/konten/${account.id}`);
  await expect(page.getByTestId('account-balance')).toHaveText('100,00 €');
  await page.waitForLoadState('networkidle');
  await expect(warning).toHaveCount(0);
});
