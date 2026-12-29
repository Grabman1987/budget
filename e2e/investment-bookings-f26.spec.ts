import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './isolated-ledger';
import { openPruefenSource } from './pruefen-part';

test.setTimeout(120_000);
test.use({ ledgerToday: '2026-10-25' });

async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 120; i++) {
    if (await target.evaluate((node) => node === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

// Synthetic data only.
test('a depot booking needs no category and a missing distribution opens the trade form', async ({
  page,
  isolatedLedger,
}, info) => {
  const { origin } = isolatedLedger;
  const desktop = info.project.name === 'desktop';
  await page.emulateMedia({ reducedMotion: 'reduce' });
  if (!desktop) await page.setViewportSize({ width: 375, height: 812 });
  await page.clock.setFixedTime(new Date('2026-10-25T10:00:00Z'));
  const post = async (path: string, data: unknown) => {
    const response = await page.request.post(`${origin}/api${path}`, { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const account = async (name: string, type: string) =>
    (
      await post('/accounts', {
        name,
        type,
        openingDate: '2026-01-01',
        openingBalanceCents: 100_000,
      })
    ).account;
  const giro = await account('Giro Muster', 'checking');
  const depot = await account('Depot Muster', 'brokerage');
  const { security } = await post('/securities', {
    name: 'Ausschüttender Fonds Muster mit einem recht langen Namen',
    kind: 'etf',
    currency: 'EUR',
  });
  const trade = (date: string, kind: string, unitsE8: number, amountCents: number) =>
    post('/trades', {
      securityId: security.id,
      accountId: depot.id,
      date,
      kind,
      unitsE8,
      amountCents,
    });
  await trade('2026-01-05', 'buy', 100_000_000, 10_000);
  for (const date of ['2026-01-15', '2026-04-14', '2026-07-16'])
    await trade(date, 'dividend', 0, 300);
  const book = async (accountId: string, memo: string): Promise<string> => {
    const created = await post('/bookings', {
      type: 'booking',
      accountId,
      date: '2026-10-20',
      amountCents: -500,
      memo,
    });
    return (created.booking ?? created.bookings[0]).id;
  };
  const onBudget = await book(giro.id, 'Synthetic household');
  const offBudget = await book(depot.id, 'Synthetic custody');

  await page.goto('/konten/buchungen');
  const row = (id: string) => page.locator(`[data-booking="${id}"]`);
  await expect(row(onBudget).locator('.kcat.is-none:visible')).toContainText('ohne Kategorie');
  await expect(row(offBudget).locator('.kcat:visible')).toContainText('Investment');
  await expect(row(offBudget).locator('.kcat.is-none')).toHaveCount(0);
  if (process.env['F24_SHOTS'])
    await page.screenshot({
      path: `${process.env['F24_SHOTS']}/f26-buchungen-${info.project.name}-light.png`,
      animations: 'disabled',
    });
  await page.goto('/konten/buchungen?kategorie=none');
  await expect(row(onBudget)).toBeVisible();
  await expect(row(offBudget)).toHaveCount(0);

  await page.goto('/konten/pruefen');
  await openPruefenSource(page, 'Weitere Aufgaben');
  const task = page.getByTestId('inbox-row').filter({ hasText: 'Ausschüttung erwartet' });
  await expect(task).toContainText('Ausschüttung erwartet · Ausschüttender Fonds Muster');
  await expect(task).toContainText('vierteljährlich');
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset['theme'] = value;
    }, theme);
    expect(
      (await new AxeBuilder({ page }).include('[data-testid="inbox-row"]').analyze()).violations,
    ).toEqual([]);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'no sideways scrolling',
    ).toBe(true);
    if (process.env['F24_SHOTS'])
      await page.screenshot({
        path: `${process.env['F24_SHOTS']}/f26-pruefen-${info.project.name}-${theme}.png`,
        animations: 'disabled',
      });
  }
  const button = task.getByRole('button', { name: 'Ausschüttung erfassen' });
  await tabTo(page, button);
  await page.keyboard.press('Enter');
  const form = page.getByRole('dialog');
  await expect(form.getByLabel('Handelsart')).toHaveValue('dividend');
  await expect(form.getByLabel(/^Handelsdatum/)).toHaveValue('16.10.2026');
  const amount = form.getByLabel(/^Bruttobetrag/);
  await expect(amount).toHaveValue('');
  const dividends = async () =>
    (
      await (await page.request.get(`${origin}/api/trades?account=${depot.id}`)).json()
    ).trades.filter((entry: { kind: string }) => entry.kind === 'dividend').length;
  expect(await dividends()).toBe(3);
  await amount.fill('4,20');
  await form.getByRole('button', { name: 'Handel erfassen' }).click();
  await expect(form).toBeHidden();
  expect(await dividends()).toBe(4);
  await expect(task).toHaveCount(0);
});
