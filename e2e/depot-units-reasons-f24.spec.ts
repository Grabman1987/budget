import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import { test } from './isolated-ledger';

test.setTimeout(120_000);
test.use({ ledgerToday: '2026-10-02' });

// Synthetic data only.
test('a depot check books its differences with a reason and enters a missing trade (F24)', async ({
  page,
  isolatedLedger,
}, info) => {
  const { origin } = isolatedLedger;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  if (info.project.name !== 'desktop') await page.setViewportSize({ width: 375, height: 812 });
  await page.clock.setFixedTime(new Date('2026-10-02T10:00:00Z'));
  const post = async (path: string, data: unknown) => {
    const response = await page.request.post(`${origin}/api${path}`, { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const read = async (path: string) => (await page.request.get(`${origin}/api${path}`)).json();
  const account = async (data: Record<string, unknown>) =>
    (await post('/accounts', { openingDate: '2026-01-01', ...data })).account;
  const cash = await account({
    name: 'Testverrechnung',
    type: 'checking',
    openingBalanceCents: 500_000,
  });
  const depot = await account({
    name: 'Testdepot',
    type: 'brokerage',
    referenceAccountId: cash.id,
  });
  const names = ['Krypto Muster', 'Aktie Muster mit einem recht langen Namen', 'Fonds Muster'];
  const ids: string[] = [];
  for (const name of names) {
    const { security } = await post('/securities', { name, kind: 'stock', currency: 'EUR' });
    ids.push(security.id);
    await post('/trades', {
      accountId: depot.id,
      securityId: security.id,
      date: '2026-09-17',
      kind: 'buy',
      unitsE8: 200_000_000,
      amountCents: 10_000,
      feeCents: 0,
      taxCents: 0,
      settlementAccountId: cash.id,
      importKey: `manual:${security.id}`,
    });
  }
  const { security: fresh } = await post('/securities', {
    name: 'Neuer Fonds Muster',
    kind: 'etf',
    currency: 'EUR',
  });

  await page.goto(`/konten/${depot.id}?pruefen=reconcile`);
  const dialog = page.getByRole('dialog', { name: 'Bestände prüfen · Testdepot' });
  await expect(dialog).toBeVisible();
  const field = (name: string) => dialog.getByLabel(`Stück beim Anbieter: ${name}`);
  const reason = (name: string) => dialog.getByLabel(`Grund: ${name}`);
  await field(names[0]!).fill('1,999');
  await field(names[1]!).fill('2,5');
  await field(names[2]!).fill('3');
  await expect(dialog.getByRole('button', { name: 'Bestände stimmen' })).toBeDisabled();
  await expect(reason(names[0]!)).toHaveValue('');
  // Keyboard only: from the quantity to the reason of the same line.
  await field(names[0]!).focus();
  await page.keyboard.press('Tab');
  await expect(reason(names[0]!)).toBeFocused();
  await page.keyboard.type('Geb');
  await expect(reason(names[0]!)).toHaveValue('fee');
  await reason(names[1]!).selectOption({ label: 'Staking oder Bonus' });
  await reason(names[2]!).selectOption({ label: 'Fehlender Trade' });
  await expect(dialog.getByRole('button', { name: /buchen und abgleichen/ })).toBeDisabled();
  const plan = dialog.getByRole('region', { name: 'Wird gebucht' });
  await expect(plan.getByRole('listitem')).toHaveCount(2);

  const checkLook = async (name: string) => {
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.dataset['theme'] = value;
      }, theme);
      expect((await new AxeBuilder({ page }).include('dialog[open]').analyze()).violations).toEqual(
        [],
      );
      if (process.env['F24_SHOTS']) {
        if (info.project.name === 'desktop')
          await page.setViewportSize({ width: 1362, height: 1006 });
        await page.screenshot({
          path: `${process.env['F24_SHOTS']}/${name}-${info.project.name}-${theme}.png`,
          animations: 'disabled',
        });
      }
    }
    await page.evaluate(() => {
      document.documentElement.dataset['theme'] = 'light';
    });
  };
  await checkLook('bestaende-gruende');
  expect(
    await dialog.evaluate((node) =>
      [node, ...node.querySelectorAll('.panel-body, .units-row, .units-booking')].every(
        (el) => el.scrollWidth <= el.clientWidth + 1,
      ),
    ),
  ).toBe(true);
  if (info.project.name !== 'desktop')
    for (const control of await dialog.locator('.units-reason :is(select, button)').all())
      expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  // The missing trade: prefilled, and the check shows the new quantity afterwards.
  await dialog.getByRole('button', { name: `Handel erfassen: ${names[2]}` }).press('Enter');
  const form = page.getByRole('dialog', { name: 'Handel erfassen' });
  await expect(form.getByLabel('Handelsart')).toHaveValue('buy');
  await expect(form.getByLabel('Anlagekonto')).toHaveValue(depot.id);
  await expect(form.getByLabel('Instrument')).toHaveValue(ids[2]!);
  await expect(form.getByLabel('Handelsdatum')).toHaveValue('02.10.2026');
  await expect(form.getByLabel('Stück', { exact: true })).toHaveValue('1');
  await page.keyboard.press('Escape');
  await expect(form).toBeHidden();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: `Handel erfassen: ${names[2]}` }).click();
  await form.getByLabel(/^Bruttobetrag/).fill('50');
  await form.getByRole('button', { name: 'Handel erfassen' }).click();
  await expect(form).toBeHidden();
  await expect(reason(names[2]!)).toHaveCount(0);

  // An asset the app did not hold becomes a normal line with its own trade.
  await dialog.getByRole('button', { name: 'Weiterer Wert beim Anbieter' }).click();
  await dialog.getByLabel('Name des weiteren Werts').fill('Neuer Wert');
  await field('Neuer Wert').fill('4');
  await dialog.getByRole('button', { name: 'Handel erfassen: Neuer Wert' }).click();
  await expect(form.getByLabel('Instrument')).toHaveValue('');
  await form.getByLabel('Instrument').selectOption(fresh.id);
  await form.getByLabel(/^Bruttobetrag/).fill('40');
  await form.getByRole('button', { name: 'Handel erfassen' }).click();
  await expect(form).toBeHidden();
  await expect(field('Neuer Fonds Muster')).toHaveValue('4');

  await dialog.getByRole('button', { name: '2 Differenzen buchen und abgleichen' }).click();
  await expect(dialog).toBeHidden();
  const deliveries = async () =>
    ((await read(`/trades?account=${depot.id}`)).trades as { kind: string }[]).filter((t) =>
      t.kind.startsWith('delivery'),
    );
  expect(await deliveries()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'delivery_out',
        unitsE8: -100_000,
        amountCents: 0,
        note: 'Gebühr in Stück',
        date: '2026-10-02',
      }),
      expect.objectContaining({
        kind: 'delivery_in',
        unitsE8: 50_000_000,
        amountCents: 0,
        note: 'Staking oder Bonus',
      }),
    ]),
  );
  await page.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect.poll(deliveries).toEqual([]);
  expect(await read(`/accounts/${depot.id}/reconciliations`)).toEqual({ reconciliations: [] });
});
