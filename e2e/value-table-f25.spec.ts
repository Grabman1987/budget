import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './isolated-ledger';

test.setTimeout(120_000);
test.use({ ledgerToday: '2026-10-02' });

async function tabTo(page: Page, target: Locator, key = 'Tab') {
  for (let i = 0; i < 80; i++) {
    if (await target.evaluate((node) => node === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  await expect(target).toBeFocused();
}

// Synthetic data only.
test('the values of several accounts are typed in one table and saved together', async ({
  page,
  isolatedLedger,
}, info) => {
  const { origin } = isolatedLedger;
  const desktop = info.project.name === 'desktop';
  await page.emulateMedia({ reducedMotion: 'reduce' });
  if (!desktop) await page.setViewportSize({ width: 375, height: 812 });
  await page.clock.setFixedTime(new Date('2026-10-02T10:00:00Z'));
  const send = async (method: 'POST' | 'PUT', path: string, data: unknown) => {
    const response = await page.request.fetch(`${origin}/api${path}`, {
      method,
      headers: { origin },
      data,
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const ids: string[] = [];
  for (const [name, type] of [
    ['Kreditplattform Muster', 'p2p'],
    ['Sachwert mit einem recht langen Namen für eine Zeile', 'other_asset'],
    ['Drittes Muster', 'p2p'],
  ])
    ids.push(
      (
        await send('POST', '/accounts', {
          name,
          type,
          openingDate: '2026-09-01',
          openingBalanceCents: 100_000,
        })
      ).account.id,
    );
  await send('PUT', `/accounts/${ids[0]}/valuation`, { date: '2026-09-15', valueCents: 110_000 });
  const values = async () => {
    const { accounts } = await (await page.request.get(`${origin}/api/accounts`)).json();
    return ids.map(
      (id) =>
        accounts.find((row: { id: string; manualValueCents: number }) => row.id === id)
          .manualValueCents,
    );
  };

  await page.goto('/konten/abgleichen');
  const opener = page.getByRole('button', { name: 'Wert aktualisieren: Kreditplattform Muster' });
  await tabTo(page, opener);
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Werte aktualisieren' });
  const first = dialog.getByRole('textbox', { name: 'Neuer Wert: Kreditplattform Muster in EUR' });
  await expect(first).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();

  const head = page.getByRole('button', { name: 'Werte aktualisieren', exact: true });
  await tabTo(page, head, 'Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('listitem')).toHaveCount(3);
  await expect(dialog.getByRole('listitem').first()).toContainText('1.100,00 €');
  await tabTo(page, first);
  await page.keyboard.type('1120,5');
  const second = dialog.getByRole('textbox', { name: /^Neuer Wert: Sachwert/ });
  await tabTo(page, second);
  await page.keyboard.type('950');
  await expect(dialog.getByRole('listitem').first()).toContainText('+20,50 €');
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset['theme'] = value;
    }, theme);
    expect((await new AxeBuilder({ page }).include('dialog[open]').analyze()).violations).toEqual(
      [],
    );
    expect(
      await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
      'no sideways scrolling',
    ).toBe(true);
    if (process.env['F24_SHOTS'])
      await page.screenshot({
        path: `${process.env['F24_SHOTS']}/f25-werte-${info.project.name}-${theme}.png`,
        animations: 'disabled',
      });
  }
  if (!desktop)
    for (const control of await dialog.locator('input, button').all())
      expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  // Changed elsewhere meanwhile: nothing is saved, the new old value appears, the typing stays.
  await send('PUT', `/accounts/${ids[1]}/valuation`, { date: '2026-10-01', valueCents: 90_000 });
  await tabTo(page, dialog.getByRole('button', { name: '2 Werte speichern' }));
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('Es wurde nichts gespeichert.');
  expect(await values()).toEqual([110_000, 90_000, 100_000]);
  await expect(dialog.getByRole('listitem').nth(1)).toContainText('900,00 €');
  await expect(second).toHaveValue('950,00');
  await dialog.getByRole('button', { name: '2 Werte speichern' }).press('Enter');
  await expect(dialog).toBeHidden();
  expect(await values()).toEqual([112_050, 95_000, 100_000]);
  await page.getByRole('button', { name: 'Rückgängig', exact: true }).press('Enter');
  await expect.poll(values).toEqual([110_000, 90_000, 100_000]);

  // The accounts overview offers the same table.
  await page.goto('/konten');
  const entry = page.getByRole('button', { name: 'Werte aktualisieren', exact: true });
  await expect(page.getByRole('link', { name: 'Alle Konten abgleichen' })).toBeVisible();
  if (!(await entry.isVisible()))
    await page.locator('summary[aria-label="Kontenaktionen"]').click();
  await entry.click();
  await expect(dialog.getByRole('listitem')).toHaveCount(3);
});
