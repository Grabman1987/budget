import AxeBuilder from '@axe-core/playwright';
import { createBooking, openDatabase } from '@budget/db';
import { expect, type Page } from '@playwright/test';
import { test } from './isolated-ledger';

test.use({ ledgerToday: '2026-10-18' });

const RAW = 'AT 7,00 POS 17.10.26 11:00 K2, GARAGE MUSTERPLATZ 1010 WIEN';
const OTHER = 'Reservekonto Muster';

async function setup(page: Page, origin: string, databasePath: string) {
  const post = async (path: string, data: unknown) => {
    const response = await page.request.post(`/api${path}`, { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const account = async (name: string, extra = {}) =>
    (
      await post('/accounts', {
        name,
        type: 'checking',
        openingDate: '2026-01-01',
        openingBalanceCents: 500000,
        ...extra,
      })
    ).account.id as string;
  const giro = await account('Giro Muster', { overdraftLimitCents: 300000 });
  const other = await account(OTHER);
  const { group } = await post('/categories/groups', { name: 'Alltag Muster' });
  const category = async (name: string) =>
    (await post('/categories', { groupId: group.id, name, class: 'need' })).category.id as string;
  const fuel = await category('Google Muster');
  const gifts = await category('Geschenke Muster');
  const { payee } = await post('/payees', { name: 'Musterladen' });
  const base = { type: 'booking', accountId: giro, payeeId: payee.id, status: 'confirmed' };
  const single = (
    await post('/bookings', {
      ...base,
      date: '2026-10-16',
      amountCents: -4550,
      splits: [{ categoryId: fuel, amountCents: -4550 }],
    })
  ).id as string;
  const split = (
    await post('/bookings', {
      ...base,
      date: '2026-10-15',
      amountCents: -1000,
      memo: 'Muster-Notiz zur Buchung',
      splits: [
        { categoryId: fuel, amountCents: -600 },
        { categoryId: gifts, amountCents: -400, memo: 'Muster-Teil' },
      ],
    })
  ).id as string;
  await post('/bookings', {
    type: 'transfer',
    fromAccountId: giro,
    toAccountId: other,
    date: '2026-10-14',
    amountCents: 25000,
  });
  const opened = openDatabase(databasePath);
  try {
    createBooking(
      opened.db,
      {
        accountId: giro,
        date: '2026-10-17',
        amountCents: -700,
        source: 'bank',
        status: 'pending',
        importKey: 'bank-sync:synthetic',
        memo: RAW,
        bankRawText: RAW,
        splits: [{ categoryId: null, amountCents: -700 }],
      },
      { actor: 'synthetic' },
    );
  } finally {
    opened.close();
  }
  return { giro, single, split };
}

const axe = async (page: Page, selector: string) => {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    expect(
      (await new AxeBuilder({ page }).include(selector).analyze()).violations,
      colorScheme,
    ).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
};

test('register: searchable category cell, readable names and details (F27, F29, F30, F5)', async ({
  page,
  isolatedLedger: { origin, databasePath },
}, info) => {
  test.skip(info.project.name !== 'desktop', 'Inline cells and the details button are desktop.');
  await page.setViewportSize({ width: 1232, height: 900 });
  const ids = await setup(page, origin, databasePath);
  await page.goto(`/konten/${ids.giro}`);
  const row = page.locator(`[data-booking="${ids.single}"]`);
  const cell = row.getByRole('button', { name: /^Kategorie ändern/ });
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') writes.push(request.url());
  });

  // Every plain shortcut letter ("n", "g", "c", "?") is only text here; Esc keeps the old value.
  await cell.press('Enter');
  const field = row.getByRole('combobox');
  await expect(field).toBeFocused();
  await expect(page.locator('table.ktx').getByRole('combobox')).toHaveCount(1);
  await page.keyboard.type('ngc?');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/konten/${ids.giro}`));
  await page.keyboard.press('Escape');
  await expect(cell).toBeFocused();
  await expect(cell).toContainText('Google Muster');
  expect(writes).toEqual([]);

  await cell.press('Enter');
  await axe(page, 'table.ktx');
  await field.fill('Gesch');
  expect(writes).toEqual([]);
  await field.press('Enter');
  await expect(cell).toContainText('Geschenke Muster');
  await expect(cell).toBeFocused();
  expect(writes).toHaveLength(1);

  // The other account of a transfer is readable, and its full text stands in the title.
  const transfer = page.locator('tr[data-booking]').filter({ hasText: OTHER });
  const other = transfer.locator('.kx-cat > span');
  await expect(other).toHaveAttribute('title', `Umbuchung auf ${OTHER}`);
  for (const width of [1232, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    // The limit stands in the header; the rows repeat it only where nothing else needs the room.
    await expect(transfer.locator('.kdispo')).toBeVisible({ visible: width === 1440 });
    expect(
      await transfer.locator('.kname-s').evaluate((el) => el.clientWidth),
      `${width}`,
    ).toBeGreaterThan(180);
  }

  const card = page.locator('tr[data-booking]').filter({ hasText: 'GARAGE' });
  await page.setViewportSize({ width: 1232, height: 900 });
  await page.mouse.move(0, 0);
  const missing = card.locator('.kx-cat .kcat');
  await expect(missing).toContainText('ohne Kategorie');
  expect(await missing.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(card.locator('.kname-s')).toHaveText('GARAGE MUSTERPLATZ');
  await page
    .locator(`[data-booking="${ids.split}"]`)
    .getByLabel(/^Buchungsdetails/)
    .click();
  const panel = page.getByRole('dialog', { name: 'Buchungsdetails', exact: true });
  await expect(panel.getByRole('region', { name: 'Aufteilung' }).getByRole('listitem')).toHaveText([
    /Google Muster.*−6,00/,
    /Geschenke Muster.*Muster-Teil.*−4,00/,
  ]);
  await expect(panel.getByRole('region', { name: 'Notiz' })).toContainText('Muster-Notiz');
  await axe(page, 'dialog[open]');
  await page.keyboard.press('Escape');

  // All bookings keep room for names too; the raw text is still found and still readable.
  await page.setViewportSize({ width: 1232, height: 900 });
  await page.goto(`/konten/buchungen?q=${encodeURIComponent('17.10.26 11:00')}`);
  await expect(page.locator('tr[data-booking]')).toHaveCount(1);
  const found = page.locator('tr[data-booking]').first();
  await expect(found.locator('.kname-s')).toHaveText('GARAGE MUSTERPLATZ');
  expect(await found.locator('.kname-s').evaluate((el) => el.clientWidth)).toBeGreaterThan(150);
  // The account keeps its name as well; a wide window also shows a long one in full.
  await page.goto('/konten/buchungen');
  for (const [width, name] of [
    [1280, 'Giro Muster'],
    [1440, 'Giro Muster'],
    [1800, OTHER],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    const row = page
      .locator('tr[data-booking]')
      .filter({ has: page.locator('.kx-acct', { hasText: name }) })
      .first();
    const room = (selector: string) =>
      row.locator(selector).evaluate((el) => el.scrollWidth <= el.clientWidth);
    await expect(row).toBeVisible();
    expect(await room('.kx-acct'), `account at ${width}`).toBe(true);
    expect(await room('.kname-s'), `payee at ${width}`).toBe(true);
  }
  await page.goto(`/konten/buchungen?q=${encodeURIComponent('17.10.26 11:00')}`);
  await found.getByLabel(/^Buchungsdetails/).click();
  await expect(panel).toContainText(RAW);
});

test('edit dialog: delete stands apart from discard and save (F31)', async ({
  page,
  isolatedLedger: { origin, databasePath },
}, info) => {
  if (info.project.name !== 'desktop') await page.setViewportSize({ width: 375, height: 812 });
  const ids = await setup(page, origin, databasePath);
  await page.goto(`/konten/${ids.giro}`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page
    .locator(`[data-booking="${ids.single}"]`)
    .getByRole('button', { name: /bearbeiten/ })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Buchung bearbeiten' });
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  await button('Löschen').scrollIntoViewIfNeeded();
  const [remove, discard, save] = await Promise.all(
    ['Löschen', 'Verwerfen', 'Speichern'].map(async (name) => (await button(name).boundingBox())!),
  );
  // One line: delete on the left, then clearly more than a normal gap, discard and save right.
  expect(Math.abs(remove!.y - discard!.y)).toBeLessThan(4);
  expect(Math.abs(save!.y - discard!.y)).toBeLessThan(4);
  expect(discard!.x - (remove!.x + remove!.width)).toBeGreaterThan(20);
  expect(save!.x).toBeGreaterThan(discard!.x);
  await expect(dialog.locator('.bk-keyboard-save')).toBeHidden();
  await button('Verwerfen').focus();
  await page.keyboard.press('Tab');
  await expect(button('Speichern')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(button('Löschen')).toBeFocused();
  await axe(page, 'dialog[open]');
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await button('Löschen').click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Rückgängig' })).toBeVisible();
});
