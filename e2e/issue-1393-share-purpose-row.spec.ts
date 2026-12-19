import { expect } from '@playwright/test';
import { test } from './isolated-ledger';
import { redesignLoaded } from './ledger-helpers';

// Invented names and amounts only.
test.use({ ledgerToday: '2026-10-02', reducedMotion: 'reduce' });

test('a contact share with a purpose fits the dialog, and a transfer keeps its status by the amount', async ({
  page,
  request,
  isolatedLedger,
}, info) => {
  const post = async (path: string, data: unknown) => {
    const response = await request.post(`/api${path}`, {
      data,
      headers: { origin: isolatedLedger.origin },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const group = (await post('/categories/groups', { name: 'Beispielgruppe' })).group;
  await post('/categories', {
    name: 'Beispiel Auslagen',
    groupId: group.id,
    kind: 'advance',
  });
  const account = (
    await post('/accounts', {
      name: 'Beispielkonto',
      type: 'checking',
      onBudget: true,
      openingDate: '2026-09-01',
      openingBalanceCents: 500000,
    })
  ).account;
  await post('/accounts', {
    name: 'Beispielsparkonto',
    type: 'savings',
    onBudget: true,
    openingDate: '2026-09-01',
    openingBalanceCents: 0,
  });
  const contact = (await post('/contacts', { name: 'Beispielkontakt' })).contact;
  await page.goto(`/konten/${account.id}?panel=buchung`);
  const dialog = page.getByRole('dialog', { name: 'Buchung erfassen' });
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  test.skip(!(await redesignLoaded(page)), 'layout of the redesigned dialog');
  await dialog.getByLabel('Betrag', { exact: true }).fill('71,80');

  // "50/50" books the contact's half on the advance category and keeps the purpose.
  await dialog.getByRole('button', { name: '50/50 mit Kontakt' }).click();
  await expect(dialog.getByLabel('Kontakt 1.1', { exact: true })).toHaveValue(contact.id);
  const share = dialog.getByLabel('Anteil 1.1 (€)');
  await expect(share).toHaveValue('35,90');
  const purpose = dialog.getByLabel('Zweck 1.1', { exact: true });
  await expect(purpose).toBeVisible();
  // Contact, purpose, amount and remove all stay inside the row: nothing is cut off.
  const row = dialog.getByRole('group', { name: 'Kontaktanteil 1.1' });
  await page.screenshot({ path: info.outputPath('share-purpose.png') });
  const rowBox = (await row.boundingBox())!;
  const outside: string[] = [];
  for (const [name, control] of [
    ['purpose', purpose],
    ['amount', share],
    ['remove', row.getByRole('button', { name: 'Kontaktanteil 1.1 entfernen' })],
  ] as const) {
    const box = (await control.boundingBox())!;
    if (box.x < rowBox.x - 1 || box.x + box.width > rowBox.x + rowBox.width + 1)
      outside.push(`${name}: ${Math.round(box.x)}–${Math.round(box.x + box.width)}`);
  }
  expect(outside, `row ${Math.round(rowBox.x)}–${Math.round(rowBox.x + rowBox.width)}`).toEqual([]);
  expect((await share.boundingBox())!.width).toBeGreaterThanOrEqual(60);
  expect(await dialog.locator('.bk-body').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );

  if (page.viewportSize()!.width >= 768) {
    await dialog.getByRole('button', { name: 'Umbuchung', exact: true }).click();
    const status = dialog.locator('.bk-status');
    await expect(status).toHaveCount(1);
    await expect(dialog.locator('.bk-amount-primary .bk-status')).toBeVisible();
    expect((await status.boundingBox())!.width).toBeLessThanOrEqual(48);
    await page.screenshot({ path: info.outputPath('transfer-status.png') });
  }
});
