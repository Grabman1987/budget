// Entry dialog, issue #1499: F20 (negative amount), F28 (Enter on suggestions), F4 (money passed on).
import { expect, type Page } from '@playwright/test';
import { captureSaveControl } from './ledger-helpers';
import { test } from './isolated-ledger';

test.use({ ledgerToday: '2026-10-20' });
const shots = process.env['SYNC27_SHOTS'];

async function ledger(page: Page, origin: string) {
  const send = async (method: 'get' | 'post', path: string, data?: unknown) => {
    const r = await page.request[method](`/api${path}`, { headers: { origin }, data });
    expect(r.ok(), await r.text()).toBe(true);
    return r.json();
  };
  const { account } = await send('post', '/accounts', {
    name: 'Giro Muster',
    type: 'checking',
    openingDate: '2026-01-01',
    openingBalanceCents: 100_000,
  });
  const open = async () => {
    await page.goto(`/konten/${account.id}?panel=buchung`);
    const dialog = page.getByRole('dialog', { name: 'Buchung erfassen', exact: true });
    await expect(dialog).toBeVisible();
    return dialog;
  };
  const bookings = async () => (await send('get', '/bookings')).items;
  return { account, send, open, bookings };
}
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}-${page.viewportSize()!.width}.png` });
};

test.beforeEach(() => test.setTimeout(100_000));

test('a negative income stays usable and becomes an expense with one click', async ({
  page,
  isolatedLedger,
}) => {
  const { open, bookings } = await ledger(page, isolatedLedger.origin);
  const dialog = await open();
  const amount = dialog.getByLabel('Betrag', { exact: true });
  await dialog.getByRole('button', { name: 'Einnahme', exact: true }).click();
  await dialog.getByLabel('Notiz', { exact: true }).fill('Notiz bleibt');
  await dialog.getByLabel('Einnahmeart', { exact: true }).selectOption({ label: 'Geschenke' });
  await amount.click();
  await amount.pressSequentially('-25,50');
  await expect(dialog.getByText('Negativer Betrag: als Ausgabe erfassen?')).toBeVisible();
  await shot(page, 'f20-negative-income');
  await dialog.getByRole('button', { name: 'Ja, umstellen' }).click();
  await expect(dialog.getByRole('button', { name: 'Ausgabe', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(amount).toHaveValue('25,50');
  await expect(dialog.getByLabel('Notiz', { exact: true })).toHaveValue('Notiz bleibt');
  await captureSaveControl(dialog).click();
  await expect(dialog).toBeHidden();
  expect(await bookings()).toMatchObject([{ amountCents: -2_550, memo: 'Notiz bleibt' }]);
});

test('Enter takes the highlighted payee of several and does not save', async ({
  page,
  isolatedLedger,
}) => {
  const { account, send, open, bookings } = await ledger(page, isolatedLedger.origin);
  for (const payeeName of ['Laden Alpha', 'Laden Beta'])
    await send('post', '/bookings', {
      type: 'booking',
      accountId: account.id,
      date: '2026-10-01',
      amountCents: 100,
      payeeName,
    });
  const dialog = await open();
  await dialog.getByRole('button', { name: 'Einnahme', exact: true }).click();
  await dialog.getByLabel('Betrag', { exact: true }).fill('5');
  const payee = dialog.getByRole('combobox', { name: 'Von (Zahler)' });
  await payee.click();
  await payee.pressSequentially('Laden');
  await expect(dialog.getByRole('option', { name: /^Laden/ })).toHaveCount(2);
  await shot(page, 'f28-payee-highlight');
  const first = await dialog.locator('[role="option"][aria-selected="true"]').innerText();
  await payee.press('Enter');
  await expect(payee).toHaveValue(first);
  await expect(dialog).toBeVisible();
  expect(await bookings()).toHaveLength(2);
  // A new name that starts like others: Esc closes the list and keeps the text.
  await payee.fill('Laden');
  await payee.press('Escape');
  await payee.press('Enter');
  await expect(dialog).toBeHidden();
  expect((await bookings()).map((b: { payeeName: string }) => b.payeeName)).toContain('Laden');
});

test('a spend out of Zu verteilen needs an Einnahmeart and lowers the money to assign', async ({
  page,
  isolatedLedger,
}) => {
  const { send, open, bookings } = await ledger(page, isolatedLedger.origin);
  const toAssign = async () => (await send('get', '/budget/2026-10')).summary.toBeAssignedCents;
  const before = await toAssign();
  const dialog = await open();
  await dialog.getByLabel('Betrag', { exact: true }).fill('120');
  const category = dialog.getByRole('combobox', { name: 'Kategorie', exact: true });
  await category.click();
  await category.fill('Zu ver');
  await category.press('Enter');
  await expect(category).toHaveValue('Zu verteilen');
  // The phone keeps „Speichern“ disabled until the entry is complete; the keyboard names the reason.
  await dialog.getByLabel('Betrag', { exact: true }).press('Control+Enter');
  await expect(dialog.getByText(/Bitte eine Einnahmeart wählen/).first()).toBeVisible();
  await shot(page, 'f4-passed-on-missing');
  await dialog.getByLabel('Einnahmeart', { exact: true }).selectOption({ label: 'Geschenke' });
  await shot(page, 'f4-passed-on');
  await captureSaveControl(dialog).click();
  await expect(dialog).toBeHidden();
  const [stored] = await bookings();
  expect(stored).toMatchObject({ amountCents: -12_000, splits: [{ categoryId: null }] });
  expect(stored.splits[0].incomeTypeId).toBeTruthy();
  expect((await toAssign()) - before).toBe(-12_000);
  await expect(page.getByText('Zu verteilen').filter({ visible: true }).first()).toBeVisible();
  await shot(page, 'f4-register');
});
