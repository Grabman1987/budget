import { expect, test } from '@playwright/test';
import { redesignLoaded } from './ledger-helpers';

test('the capture dialog keeps its two columns after a visit to Kontakte', async ({ page }) => {
  await page.goto('/konten/kontakte');
  test.skip(!(await redesignLoaded(page)) || page.viewportSize()!.width < 768, 'desktop layout');
  await expect(page.locator('.contacts-page').first()).toBeVisible();
  await page.getByRole('link', { name: 'Buchung', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Buchung erfassen' });
  const box = async (label: string) =>
    (await dialog.getByLabel(label, { exact: true }).first().boundingBox())!;
  const [amount, payee, date, note] = [
    await box('Betrag'),
    await box('Empfänger'),
    await box('Datum'),
    await box('Notiz'),
  ];
  // Left column: payee. Right column, top to bottom: amount, date, note.
  expect(payee.x + payee.width).toBeLessThan(date.x);
  expect(amount.y + amount.height).toBeLessThan(date.y);
  expect(date.y + date.height).toBeLessThan(note.y);
});
