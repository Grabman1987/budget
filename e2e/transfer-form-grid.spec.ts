import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './isolated-ledger';
import { redesignLoaded } from './ledger-helpers';

/** A transfer uses one two-column grid on desktop: accounts, then date beside note. */
test.use({ ledgerToday: '2026-10-20' });

async function account(page: Page, origin: string, name: string, type: string) {
  const response = await page.request.post('/api/accounts', {
    headers: { origin },
    data: { name, type, openingDate: '2026-01-01', openingBalanceCents: 100000 },
  });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { account: { id: string } }).account.id;
}

const box = async (locator: Locator) => (await locator.boundingBox())!;
const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(1);

test('transfer fields share one two-column grid', async ({ page, isolatedLedger }, info) => {
  test.skip(info.project.name !== 'desktop', 'The phone keeps one column.');
  const { origin } = isolatedLedger;
  const giro = await account(page, origin, 'Giro Muster', 'checking');
  const savings = await account(page, origin, 'Sparen Muster', 'savings');
  const depot = await account(page, origin, 'Depot Muster', 'brokerage');
  const cash = await account(page, origin, 'Bargeld Muster', 'cash');

  for (const width of [1440, 800]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/konten/${giro}?panel=buchung`);
    const dialog = page.getByRole('dialog', { name: 'Buchung erfassen', exact: true });
    await expect(dialog).toBeVisible();
    test.skip(!(await redesignLoaded(page)), 'Redesign layout only.');
    await dialog.getByRole('button', { name: 'Umbuchung', exact: true }).click();
    const from = dialog.getByLabel('Von Konto', { exact: true });
    const to = dialog.getByLabel('Nach Konto', { exact: true });
    const date = dialog.locator('.bk-date-row');
    const dateInput = dialog.getByLabel('Datum', { exact: true });
    const note = dialog.getByLabel('Notiz', { exact: true });
    const amount = dialog.locator('.bk-amount-primary');
    const kind = dialog.locator('.bk-kind');
    const shot = (name: string) =>
      page.screenshot({ path: info.outputPath(`${name}-${width}.png`), animations: 'disabled' });

    const checkColumns = async () => {
      const [k, a, f, t, d] = await Promise.all([kind, amount, from, to, date].map(box));
      near(k!.x, f!.x);
      near(d!.x, f!.x);
      near(a!.x, t!.x);
      near(d!.x + d!.width, f!.x + f!.width);
      near(a!.x + a!.width, t!.x + t!.width);
    };

    for (const target of ['', savings]) {
      await to.selectOption(target);
      await checkColumns();
      const [t, n, d] = await Promise.all([to, note, dateInput].map(box));
      near(n!.x, t!.x);
      near(n!.width, t!.width);
      // The note starts beside the date, without an empty row between.
      expect(Math.abs(n!.y - d!.y)).toBeLessThanOrEqual(4);
    }
    await shot('plain');

    // A budget-relevant transfer adds the category beside the date; the note follows full width.
    await to.selectOption(depot);
    const category = dialog.getByLabel('Kategorie', { exact: true });
    await expect(category).toBeVisible();
    await checkColumns();
    const [f, t, c, n, d] = await Promise.all([from, to, category, note, dateInput].map(box));
    near(c!.x, t!.x);
    near(c!.height, d!.height);
    expect(Math.abs(c!.y - d!.y)).toBeLessThanOrEqual(4);
    near(n!.x, f!.x);
    near(n!.x + n!.width, t!.x + t!.width);
    expect(n!.y).toBeGreaterThan(d!.y + d!.height);
    await shot('category');

    // Cash and bank: both labelled states sit under their columns, date and note below.
    await to.selectOption(cash);
    await expect(dialog.getByLabel('Bargeld Muster: Status', { exact: true })).toBeVisible();
    await checkColumns();
    const [amountBox, cashTo] = await Promise.all([dialog.locator('.amount-box'), to].map(box));
    near(amountBox!.x + amountBox!.width, cashTo!.x + cashTo!.width);
    await shot('cash');
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});
