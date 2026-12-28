import AxeBuilder from '@axe-core/playwright';
import { expect, type APIRequestContext } from '@playwright/test';
import { test } from './isolated-ledger';

test.setTimeout(120_000);
test.use({ ledgerToday: '2026-10-02' });

// Synthetic data only.
async function post(request: APIRequestContext, origin: string, path: string, data: unknown) {
  const response = await request.post(`${origin}/api${path}`, { headers: { origin }, data });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

test('a depot with a settlement account is checked by quantity', async ({
  page,
  request,
  isolatedLedger,
}, info) => {
  const origin = isolatedLedger.origin;
  const account = async (data: Record<string, unknown>) =>
    (await post(request, origin, '/accounts', { openingDate: '2026-01-01', ...data })).account;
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
  const instruments = [
    ['Aktie Muster mit einem recht langen Namen für die Zeile', 1_234_500_000_000, 120_000],
    ['Fonds Muster', 200_000_000, 2_468],
    ['Krypto Muster', 12_345_678, 9_900],
  ] as const;
  let total = 0;
  for (const [name, unitsE8, amountCents] of instruments) {
    const { security } = await post(request, origin, '/securities', {
      name,
      kind: 'stock',
      currency: 'EUR',
    });
    await post(request, origin, '/trades', {
      accountId: depot.id,
      securityId: security.id,
      date: '2026-09-17',
      kind: 'buy',
      unitsE8,
      amountCents,
      feeCents: 0,
      taxCents: 0,
    });
    total += amountCents;
  }
  // The app's own transfer: the depot side is confirmed at once, so no depot cash is left.
  const moved = await post(request, origin, '/bookings', {
    type: 'transfer',
    fromAccountId: cash.id,
    toAccountId: depot.id,
    date: '2026-09-17',
    amountCents: total,
    status: 'pending',
  });
  const statusOn = (id: string) =>
    moved.bookings.find((b: { accountId: string }) => b.accountId === id).status;
  expect([statusOn(cash.id), statusOn(depot.id)]).toEqual(['pending', 'confirmed']);

  await page.goto(`/konten/${depot.id}?pruefen=reconcile`);
  const dialog = page.getByRole('dialog', { name: 'Bestände prüfen · Testdepot' });
  await expect(dialog).toBeVisible();
  const shot = async (name: string) => {
    if (!process.env['DEPOT_CHECK_SHOTS']) return;
    if (info.project.name === 'desktop') await page.setViewportSize({ width: 1362, height: 1006 });
    await page.screenshot({
      path: `${process.env['DEPOT_CHECK_SHOTS']}/${info.project.name}-${name}.png`,
    });
  };
  const field = (name: string) => dialog.getByLabel(`Stück beim Anbieter: ${name}`);
  const done = dialog.getByRole('button', { name: 'Bestände stimmen' });
  await expect(field('Fonds Muster')).toHaveValue('');
  await expect(done).toBeDisabled();
  await expect(dialog.getByText(/Bargeld im Depotkonto/)).toHaveCount(0);

  await field(instruments[0][0]).fill('12.345');
  await field('Fonds Muster').fill('2,5');
  await field('Krypto Muster').fill('0,12345678');
  await expect(dialog.getByText('Weicht ab: Fonds Muster')).toBeVisible();
  await expect(done).toBeDisabled();
  await shot('difference');

  await field('Fonds Muster').fill('2');
  await expect(done).toBeEnabled();
  await dialog.getByRole('button', { name: 'Weiterer Wert beim Anbieter' }).click();
  await dialog.getByLabel('Name des weiteren Werts').fill('Neu Muster');
  await field('Neu Muster').fill('3');
  await expect(dialog.getByText('Weicht ab: Neu Muster')).toBeVisible();
  await expect(done).toBeDisabled();
  await shot('extra');
  expect(
    await dialog.evaluate((node) =>
      [node, ...node.querySelectorAll('.panel-body, .units-row')].every(
        (el) => el.scrollWidth <= el.clientWidth + 1,
      ),
    ),
  ).toBe(true);
  expect((await new AxeBuilder({ page }).include('dialog[open]').analyze()).violations).toEqual([]);

  await dialog.getByRole('button', { name: 'Neu Muster entfernen' }).click();
  await expect(dialog.getByText('Alle Stückzahlen stimmen überein')).toBeVisible();
  await shot('equal');
  await done.click();
  await expect(dialog).toBeHidden();
  const { reconciliations } = await (
    await request.get(`${origin}/api/accounts/${depot.id}/reconciliations`)
  ).json();
  expect(reconciliations).toMatchObject([{ kind: 'units', date: '2026-10-02' }]);
  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect
    .poll(async () =>
      (await request.get(`${origin}/api/accounts/${depot.id}/reconciliations`)).json(),
    )
    .toEqual({ reconciliations: [] });
});
