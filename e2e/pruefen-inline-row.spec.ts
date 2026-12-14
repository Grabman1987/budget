import { randomUUID } from 'node:crypto';
import { createBooking, openDatabase, schema } from '@budget/db';
import { expect } from '@playwright/test';
import { test } from './isolated-ledger';
import { openBankPreview } from './ledger-helpers';

test.use({ ledgerToday: '2026-09-17', bankingConfigured: true });
test.setTimeout(60_000);

test('Prüfen confirms category, transfer and ready-to-assign income inline', async ({
  page,
  request,
  isolatedLedger,
}) => {
  const { origin, databasePath } = isolatedLedger;
  const post = async (path: string, data: unknown) => {
    const response = await request.post(origin + '/api' + path, { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { account } = await post('/accounts', {
    name: 'Konto Muster',
    type: 'checking',
    openingDate: '2026-09-01',
  });
  const { account: card } = await post('/accounts', {
    name: 'Karte Muster',
    type: 'credit_card',
    openingDate: '2026-09-01',
  });
  const { group } = await post('/categories/groups', { name: 'Gruppe Muster' });
  const { category } = await post('/categories', {
    name: 'Kategorie Muster',
    groupId: group.id,
    class: 'need',
  });
  const { payee } = await post('/payees', { name: 'Empfänger Muster' });
  const income = randomUUID();
  const { db, close } = openDatabase(databasePath);
  let categorized: string;
  let transferred: string;
  try {
    const imported = (memo: string, amountCents: number) =>
      createBooking(
        db,
        {
          accountId: account.id,
          date: '2026-09-16',
          amountCents,
          memo,
          source: 'bank',
          status: 'pending',
          importKey: 'bank-sync:' + memo,
          splits: [{ amountCents }],
        },
        { actor: 'synthetic-import' },
      );
    categorized = imported('Musteraufwand', -1807);
    transferred = imported('Musterkartenabrechnung', -2143);
    db.insert(schema.bankSyncCandidate)
      .values({
        id: income,
        dedupeKey: income,
        accountId: account.id,
        date: '2026-09-16',
        amountCents: 2971,
        currency: 'EUR',
        memo: 'Mustereingang',
      })
      .run();
    db.insert(schema.inboxItem)
      .values({
        id: income,
        kind: 'import',
        title: 'Bankumsatz prüfen',
        refType: 'bank-sync-candidate',
        refId: income,
        createdAt: '2026-09-16T12:00:00Z',
      })
      .run();
  } finally {
    close();
  }

  await page.goto('/konten/pruefen');
  const ledger = async (id: string) => {
    const response = await request.get(origin + '/api/bookings/' + id);
    expect(response.ok()).toBe(true);
    return (await response.json()).booking;
  };
  const row = (memo: string) => page.getByTestId('inbox-row').filter({ hasText: memo });
  const choose = async (memo: string, search: string, label: string) => {
    const item = row(memo);
    await item.locator('.bank-inline-value').click();
    // On a busy phone run the list can close (blur) before the option is clicked; type again then.
    await expect(async () => {
      await item.getByRole('combobox', { name: 'Kategorie', exact: true }).fill(search);
      await item.getByRole('option', { name: label, exact: true }).click({ timeout: 4_000 });
    }).toPass({ timeout: 20_000 });
    await expect(item.locator('.bank-inline-value')).toHaveText(label);
    return item.getByRole('button', { name: /^Buchung bestätigen/ });
  };

  const expense = row('Musteraufwand');
  await openBankPreview(expense);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Löschen', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(expense).toBeFocused();
  const categoryCheck = await choose('Musteraufwand', 'Kategorie Mus', 'Kategorie Muster');
  expect((await ledger(categorized)).splits[0].categoryId).toBeNull();
  // The check stays disabled while the chosen category saves; Tab would skip it until then.
  await expect(categoryCheck).toBeEnabled();
  await expense.getByRole('button', { name: 'Zuordnung entfernen' }).press('Tab');
  await expect(categoryCheck).toBeFocused();
  await categoryCheck.press('Enter');
  await expect(expense).toHaveCount(0);
  expect(await ledger(categorized)).toMatchObject({
    status: 'confirmed',
    splits: [{ categoryId: category.id, amountCents: -1807 }],
  });

  const transferCheck = await choose('Musterkartenabrechnung', 'umbuch', 'Karte Muster');
  expect((await ledger(transferred)).transferId).toBeNull();
  await transferCheck.click();
  await expect(row('Musterkartenabrechnung')).toHaveCount(0);
  const transferId = (await ledger(transferred)).transferId;
  expect(transferId).toBeTruthy();
  const cardBookings = await request.get(origin + '/api/bookings?accountId=' + card.id);
  expect((await cardBookings.json()).items).toEqual([
    expect.objectContaining({ transferId, amountCents: 2143 }),
  ]);

  const inflow = row('Mustereingang');
  await inflow.getByRole('button', { name: /^Empfänger wählen/ }).click();
  await inflow.getByRole('combobox', { name: 'Empfänger', exact: true }).selectOption(payee.id);
  const incomeCheck = await choose('Mustereingang', 'zu verteilen', 'Gehalt');
  await incomeCheck.click();
  await expect(inflow).toHaveCount(0);
  const sourceBookings = await request.get(origin + '/api/bookings?accountId=' + account.id);
  expect((await sourceBookings.json()).items).toContainEqual(
    expect.objectContaining({
      amountCents: 2971,
      payeeId: payee.id,
      status: 'confirmed',
      splits: [expect.objectContaining({ categoryId: null, incomeTypeId: 'income-salary' })],
    }),
  );
});
