import { createBooking, openDatabase } from '@budget/db';
import { expect } from '@playwright/test';
import { test } from './isolated-ledger';

test.use({ ledgerToday: '2026-09-17', bankingConfigured: true });

for (const fee of [false, true]) {
  test(
    fee
      ? 'books a card settlement and fee from the edit dialog'
      : 'books an imported card settlement from Konten in Prüfen',
    async ({ page, isolatedLedger }) => {
      const { origin, databasePath } = isolatedLedger;
      const post = async (path: string, data: unknown) => {
        const response = await page.request.post(origin + '/api' + path, {
          headers: { origin },
          data,
        });
        expect(response.ok(), await response.text()).toBe(true);
        return response.json();
      };
      const { account: checking } = await post('/accounts', {
        name: 'Konto A',
        type: 'checking',
        openingDate: '2026-09-01',
        openingBalanceCents: 5000,
      });
      const { account: card } = await post('/accounts', {
        name: 'Konto B',
        type: 'credit_card',
        openingDate: '2026-09-01',
        openingBalanceCents: -1200,
      });
      const { group } = await post('/categories/groups', { name: 'Gruppe X' });
      const { category } = await post('/categories', {
        name: 'Kategorie X',
        groupId: group.id,
        class: 'need',
      });
      const amountCents = fee ? -1275 : -1200;
      const opened = openDatabase(databasePath);
      let id: string;
      try {
        id = createBooking(
          opened.db,
          {
            accountId: checking.id,
            date: '2026-09-16',
            amountCents,
            source: 'bank',
            status: 'pending',
            importKey: 'bank-sync:synthetic-transfer',
            bankRawPayee: 'Händler X',
            bankRawText: 'Händler X',
            memo: 'Händler X',
            splits: [{ amountCents }],
          },
          { actor: 'synthetic-import' },
        );
      } finally {
        opened.close();
      }

      await page.goto('/konten/pruefen');
      const row = page.getByTestId('inbox-row').filter({ hasText: 'Händler X' });
      await expect(row).toBeVisible();
      if (fee) {
        const actions = row.getByRole('button', { name: 'Weitere Aktionen' });
        if (await actions.isVisible()) await actions.click();
        await page.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByText('Umbuchung', { exact: true }).click();
        await dialog.getByLabel('Nach Konto', { exact: true }).selectOption(card.id);
        await dialog.getByLabel('Gebühr', { exact: true }).fill('0,75');
        await dialog.getByLabel('Gebührenkategorie').selectOption(category.id);
        await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
        await expect(dialog).toBeHidden();
      } else {
        await row.getByRole('button', { name: 'Kategorie wählen', exact: true }).click();
        await expect(row.getByRole('button', { name: 'Übernehmen' })).toBeDisabled();
        await expect(row.getByRole('button', { name: 'Abbrechen' })).toBeVisible();
        await expect(row.getByText('Konten', { exact: true })).toBeVisible();
        await row.getByRole('option', { name: 'Konto B', exact: true }).click();
      }
      await expect(row).toHaveCount(0);
      const learn = page.getByRole('button', { name: 'Immer so buchen' }).first();
      await expect(learn).toBeVisible();
      await learn.click();
      await expect
        .poll(async () => {
          const response = await page.request.get(origin + '/api/assignment-rules');
          const { rules } = await response.json();
          return rules.map((rule: { actions: unknown }) => rule.actions);
        })
        .toContainEqual({ transferAccountId: card.id });

      for (const [accountId, balance] of [
        [checking.id, fee ? '37,25 €' : '38,00 €'],
        [card.id, '0,00 €'],
      ]) {
        await page.goto('/konten/' + accountId);
        await expect(page.getByTestId('account-balance')).toHaveText(balance);
      }
      const { booking } = await (await page.request.get(origin + '/api/bookings/' + id)).json();
      expect(booking.amountCents).toBe(amountCents);
      if (fee)
        expect(booking.splits).toEqual([
          expect.objectContaining({
            amountCents: -1200,
            transferId: expect.any(String),
            categoryId: null,
          }),
          expect.objectContaining({ amountCents: -75, transferId: null, categoryId: category.id }),
        ]);
    },
  );
}
