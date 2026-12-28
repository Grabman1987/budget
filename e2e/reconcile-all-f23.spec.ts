import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { openDatabase, schema } from '@budget/db';
import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './isolated-ledger';

test.setTimeout(120_000);
test.use({ ledgerToday: '2026-10-02' });

/** Tab until `target` has the focus; the page must be usable without a pointer. */
async function tabTo(page: Page, target: Locator, key = 'Tab') {
  for (let i = 0; i < 80; i++) {
    if (await target.evaluate((node) => node === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  await expect(target).toBeFocused();
}

// Synthetic data only.
test('all accounts are compared and checked with the keyboard alone', async ({
  page,
  isolatedLedger,
}, info) => {
  const { origin, databasePath } = isolatedLedger;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  if (info.project.name !== 'desktop') await page.setViewportSize({ width: 375, height: 812 });
  await page.clock.setFixedTime(new Date('2026-10-02T10:00:00Z'));
  const post = async (path: string, data: unknown) => {
    const response = await page.request.post(`${origin}/api${path}`, { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const account = async (name: string, data: Record<string, unknown> = {}) =>
    (
      await post('/accounts', {
        name,
        type: 'checking',
        openingDate: '2026-09-01',
        openingBalanceCents: 100_000,
        ...data,
      })
    ).account;
  const book = (accountId: string, amountCents: number, status: string, memo: string) =>
    post('/bookings', {
      type: 'booking',
      accountId,
      date: '2026-09-30',
      amountCents,
      status,
      memo,
    });
  const giro = await account('Giro Muster');
  const stale = await account('Zweitkonto mit einem recht langen Namen für eine Zeile');
  const wallet = await account('Geldbörse Muster', { type: 'cash', openingBalanceCents: 5_000 });
  const card = await account('Karte Muster', { type: 'credit_card', openingBalanceCents: 0 });
  await account('Depot Muster', {
    type: 'brokerage',
    openingBalanceCents: 0,
    referenceAccountId: giro.id,
  });
  await account('Sachwert Muster', { type: 'other_asset', openingBalanceCents: 20_000 });
  await book(giro.id, -3_000, 'pending', 'Synthetic pending');
  await book(card.id, -4_500, 'confirmed', 'Synthetic card');
  const staged = openDatabase(databasePath);
  try {
    const consentId = randomUUID();
    staged.db
      .insert(schema.bankSyncConsent)
      .values({
        id: consentId,
        initiator: 'synthetic',
        stateHash: consentId,
        expiresAt: '2027-01-01T00:00:00Z',
        nextRunAt: '2027-01-01T00:00:00Z',
        label: 'Bank Muster',
        status: 'paused',
      })
      .run();
    for (const [accountId, balanceCents, day] of [
      [giro.id, 97_000, '2026-10-02'],
      [stale.id, 100_000, '2026-10-01'],
      [card.id, -4_000, '2026-10-02'],
    ] as const)
      staged.db
        .insert(schema.bankSyncAccount)
        .values({
          id: randomUUID(),
          consentId,
          secret: 'synthetic',
          label: 'Konto Muster',
          accountId,
          currency: 'EUR',
          balanceCents,
          balanceDate: day,
          balanceFetchedAt: `${day}T08:00:00Z`,
        })
        .run();
  } finally {
    staged.close();
  }
  const reconciled = async () =>
    (
      (await (await page.request.get(`${origin}/api/accounts`)).json()).accounts as {
        id: string;
        lastReconciledOn: string | null;
      }[]
    )
      .filter((row) => row.lastReconciledOn !== null)
      .map((row) => row.id)
      .sort();

  await page.goto('/konten');
  const entry = page.getByRole('link', { name: 'Alle Konten abgleichen' });
  await tabTo(page, entry);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/konten\/abgleichen$/);
  const table = page.getByRole('table', { name: /Offene Konten/ });
  await expect(table).toBeVisible();
  const row = (id: string) => page.getByTestId(`reconcile-all-${id}`);
  // Today's bank balance compares at once, the pending booking counts; yesterday's never counts.
  await expect(row(giro.id)).toContainText('0,00 €');
  await expect(row(giro.id).getByRole('textbox')).toHaveCount(0);
  await expect(row(stale.id)).toContainText('01.10. 1.000,00 €');
  await expect(row(stale.id).getByRole('button', { name: /^Ansehen/ })).toBeVisible();
  await expect(row(card.id)).toContainText('−5,00 €');
  await expect(table.getByRole('button', { name: 'Bestände: Depot Muster' })).toBeVisible();
  await expect(
    table.getByRole('link', { name: 'Wert aktualisieren: Sachwert Muster' }),
  ).toBeVisible();

  // Focus runs down the rows; typing compares without the server.
  const field = row(wallet.id).getByRole('textbox', { name: 'Saldo laut Bank: Geldbörse Muster' });
  await tabTo(page, field);
  await page.keyboard.type('49');
  await expect(row(wallet.id)).toContainText('+1,00 €');
  await page.keyboard.press('Tab');
  const view = row(wallet.id).getByRole('button', { name: /^Ansehen/ });
  await expect(view).toBeFocused();
  await page.keyboard.press('Enter');
  const check = page.getByRole('dialog', { name: 'Kontostand prüfen · Geldbörse Muster' });
  await expect(check.getByLabel('Saldo laut Bank', { exact: true })).toHaveValue('49,00');
  await expect(check.getByTestId('reconcile-difference')).toContainText('+1,00 €');
  await page.keyboard.press('Escape');
  await expect(check).toBeHidden();
  await expect(view).toBeFocused();
  await tabTo(page, field, 'Shift+Tab');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('50');
  await expect(row(wallet.id).getByRole('button', { name: /^Abgleichen/ })).toBeVisible();

  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset['theme'] = value;
    }, theme);
    expect((await new AxeBuilder({ page }).include('.reconcile-all').analyze()).violations).toEqual(
      [],
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'no sideways scrolling',
    ).toBe(true);
    if (process.env['F22_SHOTS'])
      await page.screenshot({
        path: `${process.env['F22_SHOTS']}/alle-konten-${info.project.name}-${theme}.png`,
        fullPage: true,
        animations: 'disabled',
      });
  }
  if (info.project.name !== 'desktop')
    for (const control of await table.locator('button, input, a.btn').all())
      expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  // The common action first lists what it does: two accounts, not the older bank balance.
  const all = page.getByRole('button', { name: 'Alle ohne Differenz abgleichen' });
  await tabTo(page, all, 'Shift+Tab');
  await page.keyboard.press('Enter');
  const confirm = page.getByRole('dialog', { name: 'Alle ohne Differenz abgleichen' });
  await expect(confirm.getByRole('listitem')).toHaveCount(2);
  await expect(confirm.getByRole('listitem').filter({ hasText: 'Giro Muster' })).toContainText(
    '1 vorgemerkte bestätigen · 970,00 €',
  );
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset['theme'] = value;
    }, theme);
    expect((await new AxeBuilder({ page }).include('dialog[open]').analyze()).violations).toEqual(
      [],
    );
  }
  expect(await reconciled()).toEqual([]);
  await tabTo(page, confirm.getByRole('button', { name: '2 Konten abgleichen' }));
  await page.keyboard.press('Enter');
  await expect(confirm).toBeHidden();
  await expect(row(giro.id)).toContainText('Abgeglichen');
  expect(await reconciled()).toEqual([giro.id, wallet.id].sort());
  expect(
    await page.evaluate(() => document.activeElement !== document.body),
    'focus is not lost',
  ).toBe(true);
  const undo = page.getByRole('button', { name: 'Rückgängig', exact: true });
  await undo.focus();
  await page.keyboard.press('Enter');
  await expect.poll(reconciled).toEqual([]);

  // One row alone: its button goes away, so the focus moves to the account name.
  const single = row(giro.id).getByRole('button', { name: /^Abgleichen/ });
  await single.focus();
  await page.keyboard.press('Enter');
  await expect(row(giro.id)).toContainText('Abgeglichen');
  await expect(row(giro.id).getByRole('link', { name: 'Giro Muster' })).toBeFocused();
  expect(await reconciled()).toEqual([giro.id]);
});

test('a booking changed elsewhere refuses the whole action and shows the new numbers', async ({
  page,
  isolatedLedger,
}) => {
  const { origin } = isolatedLedger;
  const send = async (method: 'POST' | 'PATCH', path: string, data: unknown) => {
    const response = await page.request.fetch(`${origin}/api${path}`, {
      method,
      headers: { origin },
      data,
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const ids: string[] = [];
  for (const name of ['Konto Eins', 'Konto Zwei'])
    ids.push(
      (
        await send('POST', '/accounts', {
          name,
          type: 'checking',
          openingDate: '2026-09-01',
          openingBalanceCents: 10_000,
        })
      ).account.id,
    );
  const created = await send('POST', '/bookings', {
    type: 'booking',
    accountId: ids[1],
    date: '2026-09-30',
    amountCents: -1_000,
    status: 'pending',
  });
  await page.goto('/konten/abgleichen');
  await page.getByRole('textbox', { name: 'Saldo laut Bank: Konto Eins' }).fill('100');
  await page.getByRole('textbox', { name: 'Saldo laut Bank: Konto Zwei' }).fill('90');
  await page.getByRole('button', { name: 'Alle ohne Differenz abgleichen' }).click();
  const confirm = page.getByRole('dialog', { name: 'Alle ohne Differenz abgleichen' });
  await expect(confirm.getByRole('listitem')).toHaveCount(2);
  const bookingId = (created.booking ?? created.bookings[0]).id;
  await send('PATCH', `/bookings/${bookingId}`, { amountCents: -2_000 });
  await confirm.getByRole('button', { name: '2 Konten abgleichen' }).click();
  await expect(page.locator('.reconcile-all').getByRole('alert')).toBeVisible();
  await expect(page.getByTestId(`reconcile-all-${ids[1]}`)).toContainText('−10,00 €');
  const { accounts } = await (await page.request.get(`${origin}/api/accounts`)).json();
  expect(accounts.map((row: { lastReconciledOn: string | null }) => row.lastReconciledOn)).toEqual([
    null,
    null,
  ]);
});
