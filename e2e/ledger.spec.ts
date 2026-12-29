import { captureSaveControl, fillBookingSearch, redesignLoaded } from './ledger-helpers';
import {
  openAccountCapture,
  historyChart,
  categoryLineControl,
  again,
  balance,
  createAccount,
  openAccount,
  pickCategory,
  toast,
  openLedgerFilters,
  applyLedgerFilters,
} from './ledger-helpers';

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { test as isolatedTest } from './isolated-ledger';

/**
 * The ledger end to end on the real server: accounts, bookings with split and transfer, edit in
 * place, undo and redo, Alle Buchungen with filter and bulk edit. Desktop and phone run in
 * parallel against the same database, so every name carries the project name.
 */

/** Select-all lives in the table head on desktop and above the list on the phone. */
const selectAll = async (page: Page) => {
  const select = page.getByRole('button', { name: 'Auswählen', exact: true });
  if ((page.viewportSize()?.width ?? 1440) < 768 && (await select.isVisible()))
    await select.click();
  const head = page.getByLabel('Alle sichtbaren Buchungen auswählen');
  if (await head.isVisible()) await head.check();
  else await page.getByLabel('Alle sichtbaren auswählen').check();
};

const openBulkMore = async (page: Page) => {
  const more = page
    .getByRole('group', { name: 'Auswahl bearbeiten', exact: true })
    .locator('details');
  if ((await more.getAttribute('open')) === null) await more.locator('summary').click();
};

test('accounts, bookings, split, transfer, undo and redo', async ({ page }, testInfo) => {
  const tag = `${testInfo.project.name}${again(testInfo)}`;
  const giro = `Giro ${tag}`;
  const spar = `Tagesgeld ${tag}`;
  const shop = `Supermarkt ${tag}`;

  await createAccount(page, giro, 'Giro', '1000');
  await createAccount(page, spar, 'Tagesgeld', '0');

  await openAccount(page, giro);
  await expect(balance(page)).toHaveText('1.000,00 €');
  await historyChart(page);
  await expect(page.getByTestId('balance-chart')).toBeVisible();

  // A plain expense with category.
  await openAccountCapture(page);
  let panel = page.getByRole('dialog', { name: 'Buchung erfassen' });
  await panel.getByLabel('Betrag', { exact: true }).fill('12,50');
  await panel.getByLabel('Empfänger').fill(shop);
  await pickCategory(panel, 'Essen');
  await captureSaveControl(panel).click();
  await expect(page.getByRole('row', { name: new RegExp(shop) })).toBeVisible();
  await expect(balance(page)).toHaveText('987,50 €');

  // Undo brings the balance back, redo books it again.
  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(balance(page)).toHaveText('1.000,00 €');
  await expect(page.getByRole('row', { name: new RegExp(shop) })).toHaveCount(0);
  await page.getByRole('button', { name: 'Wiederholen' }).click();
  await expect(balance(page)).toHaveText('987,50 €');

  // A split booking: 30,00 as 20,00 Essen and 10,00 Reise; a wrong sum is refused first.
  await openAccountCapture(page);
  panel = page.getByRole('dialog', { name: 'Buchung erfassen' });
  await panel.getByLabel('Betrag', { exact: true }).fill('30,00');
  await panel.getByLabel('Empfänger').fill(`Splitmarkt ${tag}`);
  await (await categoryLineControl(panel)).click();
  await panel.getByLabel('Kategorie 1').fill('Essen');
  await panel.getByRole('option', { name: /^Essen/ }).click();
  await panel.getByLabel('Betrag 1').fill('20');
  await panel.getByLabel('Kategorie 2').fill('Reise');
  await panel.getByRole('option', { name: /^Reise/ }).click();
  await panel.getByLabel('Betrag 2').fill('5');
  await expect(panel.getByText('Rest: 5,00 €', { exact: false })).toBeVisible();
  // Saving waits until the split adds up.
  await expect(captureSaveControl(panel)).toBeDisabled();
  await panel.getByLabel('Betrag 2').fill('10');
  await expect(panel.getByText('Rest: 0,00 €')).toBeVisible();
  await captureSaveControl(panel).click();
  await expect(page.getByRole('row', { name: new RegExp(`Splitmarkt ${tag}`) })).toContainText(
    'Aufgeteilt (2)',
  );
  await expect(balance(page)).toHaveText('957,50 €');

  // A transfer to the savings account: both balances move.
  await openAccountCapture(page);
  panel = page.getByRole('dialog', { name: 'Buchung erfassen' });
  await panel.getByRole('button', { name: 'Umbuchung' }).click();
  await panel.getByLabel('Nach Konto').selectOption({ label: spar });
  await panel.getByLabel('Betrag', { exact: true }).fill('100,00');
  await captureSaveControl(panel).click();
  await expect(page.getByRole('row', { name: /Umbuchung auf/ })).toBeVisible();
  await expect(balance(page)).toHaveText('857,50 €');
  await openAccount(page, spar);
  await expect(balance(page)).toHaveText('100,00 €');
  await expect(page.getByRole('row', { name: /Umbuchung von/ })).toBeVisible();

  // Desktop edits the category in place without opening the booking; the phone row is two-line
  // without inline cells (owner decision 16.10., #581), so the phone changes it in the dialog.
  await openAccount(page, giro);
  const row = page.getByRole('row', { name: new RegExp(shop) });
  if (testInfo.project.name === 'desktop') {
    await row.getByRole('button', { name: /Kategorie ändern/ }).click();
    await row.getByRole('combobox', { name: /Kategorie für/ }).fill('Miete');
    await row.getByRole('combobox', { name: /Kategorie für/ }).press('Enter');
  } else {
    await expect(row.getByRole('button', { name: /Kategorie ändern/ })).toBeHidden();
    await row.getByRole('button', { name: /bearbeiten/ }).click();
    const edit = page.getByRole('dialog', { name: 'Buchung bearbeiten' });
    await pickCategory(edit, 'Miete');
    await captureSaveControl(edit).click();
    await expect(edit).toBeHidden();
  }
  await expect(row).toContainText('Miete');
  await expect(toast(page)).toContainText('Buchung geändert');

  // Edit the amount in the panel; the running balance follows.
  await row.getByRole('button', { name: /bearbeiten/ }).click();
  panel = page.getByRole('dialog', { name: 'Buchung bearbeiten' });
  await panel.getByLabel('Betrag', { exact: true }).fill('10,00');
  await captureSaveControl(panel).click();
  await expect(balance(page)).toHaveText('860,00 €');

  // Delete with undo.
  await row.getByRole('button', { name: /bearbeiten/ }).click();
  panel = page.getByRole('dialog', { name: 'Buchung bearbeiten' });
  await panel.getByRole('button', { name: 'Löschen' }).click();
  await expect(page.getByRole('row', { name: new RegExp(shop) })).toHaveCount(0);
  await expect(balance(page)).toHaveText('870,00 €');
  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(page.getByRole('row', { name: new RegExp(shop) })).toBeVisible();
});

isolatedTest(
  'Alle Buchungen: filter in the URL, search, bulk edit with undo',
  async ({ page, ledgerToday }, testInfo) => {
    const tag = `${testInfo.project.name}${again(testInfo)}`;
    const giro = `Sammel ${tag}`;
    await createAccount(page, giro, 'Giro', '500');
    const headers = { origin: new URL(page.url()).origin };
    const groupResponse = await page.request.post('/api/categories/groups', {
      headers,
      data: { name: `Bulk ${tag}` },
    });
    expect(groupResponse.ok(), await groupResponse.text()).toBe(true);
    const { group } = (await groupResponse.json()) as { group: { id: string } };
    const categoryResponse = await page.request.post('/api/categories', {
      headers,
      data: { name: 'Essen', groupId: group.id, class: 'need' },
    });
    expect(categoryResponse.ok(), await categoryResponse.text()).toBe(true);
    // Uncategorised bookings cannot be captured any more (a category is required), so they are
    // seeded through the API like an import would.
    const accounts = (await (await page.request.get('/api/accounts')).json()) as {
      accounts: { id: string; name: string }[];
    };
    const accountId = accounts.accounts.find((a) => a.name === giro)?.id ?? '';
    for (const [payee, cents] of [
      [`Bäcker ${tag}`, -400],
      [`Bio-Laden ${tag}`, -800],
      [`Tankstelle ${tag}`, -5000],
    ] as const) {
      const made = await page.request.post('/api/payees', { headers, data: { name: payee } });
      const payeeId = ((await made.json()) as { payee: { id: string } }).payee.id;
      const booked = await page.request.post('/api/bookings', {
        headers,
        data: {
          type: 'booking',
          accountId,
          date: ledgerToday,
          amountCents: cents,
          payeeId,
          splits: [{ categoryId: null, amountCents: cents }],
        },
      });
      expect(booked.ok()).toBe(true);
    }

    // The account filter is a URL parameter and survives a reload.
    await page.goto('/konten/buchungen');
    await openLedgerFilters(page);
    await page.getByLabel('Konto', { exact: true }).selectOption({ label: giro });
    await applyLedgerFilters(page);
    await expect(page).toHaveURL(/konto=/);
    await page.reload();
    await openLedgerFilters(page);
    await expect(page.getByLabel('Konto', { exact: true })).toHaveValue(/.+/);
    await applyLedgerFilters(page);
    await expect(page.getByText('3 Buchungen ·')).toBeVisible();

    // A broken link drops the bad values instead of failing: impossible day, overlong id.
    await page.goto(`/konten/buchungen?von=2026-02-30&konto=${'x'.repeat(80)}`);
    await expect(page.getByText(/\d+ Buchung(en)? ·/)).toBeVisible();
    await expect(page.getByText(/konnte(n)? nicht geladen/)).toHaveCount(0);
    await page.goBack();
    await openLedgerFilters(page);
    await expect(page.getByLabel('Konto', { exact: true })).toHaveValue(/.+/);
    await applyLedgerFilters(page);

    // Search narrows the list and lands in the URL.
    await fillBookingSearch(page, 'Bio-Laden');
    await expect(page).toHaveURL(/q=Bio-Laden/);
    await expect(page.getByText('1 Buchung ·')).toBeVisible();
    await fillBookingSearch(page, '');
    await expect(page.getByText('3 Buchungen ·')).toBeVisible();

    // Select all, set a category for all, undo it.
    await selectAll(page);
    await expect(page.getByText('3 ausgewählt')).toBeVisible();
    await page.getByLabel('Kategorie für die Auswahl setzen').selectOption({ label: 'Essen' });
    await expect(toast(page)).toContainText('3 Buchungen geändert');
    for (const row of await page.getByRole('row', { name: new RegExp(tag) }).all()) {
      await expect(row).toContainText('Essen');
    }
    await page.getByRole('button', { name: 'Rückgängig' }).click();
    await expect(page.getByRole('row', { name: new RegExp(tag) }).first()).toContainText(
      'ohne Kategorie',
    );

    // Bulk delete asks first; cancelling keeps everything, confirming deletes, undo restores.
    await selectAll(page);
    await openBulkMore(page);
    await page.getByRole('button', { name: 'Löschen', exact: true }).click();
    await expect(page.getByText('3 Buchungen löschen?')).toBeVisible();
    await page.getByRole('button', { name: 'Abbrechen', exact: true }).click();
    await expect(page.getByText('3 Buchungen ·')).toBeVisible();
    await openBulkMore(page);
    await page.getByRole('button', { name: 'Löschen', exact: true }).click();
    await page.getByRole('button', { name: 'Ja, löschen', exact: true }).click();
    await expect(page.getByText('Keine Buchungen für diese Filter.')).toBeVisible();
    await page.getByRole('button', { name: 'Rückgängig' }).click();
    await expect(page.getByText('3 Buchungen ·')).toBeVisible();
  },
);

test('Kontostand prüfen: doppelt, Ausgleich, geprüft sperrt, undo', async ({ page }, testInfo) => {
  const tag = `Kontostand ${testInfo.project.name}${again(testInfo)}`;
  const name = `Prüf ${tag}`;
  await createAccount(page, name, 'Giro', '500');
  await openAccount(page, name);
  const book = async (payee: string, amount: string) => {
    await openAccountCapture(page);
    const panel = page.getByRole('dialog', { name: 'Buchung erfassen' });
    await panel.getByLabel('Betrag', { exact: true }).fill(amount);
    await panel.getByLabel('Empfänger').fill(payee);
    await pickCategory(panel, 'Essen');
    // A new booking starts vorgemerkt; only confirmed ones can be checked against the bank.
    await panel.getByRole('button', { name: 'Vorgemerkt', exact: true }).click();
    await captureSaveControl(panel).click();
    await expect(page.getByRole('row', { name: new RegExp(payee) }).first()).toBeVisible();
  };
  await book(`Laden ${tag}`, '20,00');
  await book(`Doppel ${tag}`, '5,00');
  await book(`Doppel ${tag}`, '5,00');
  await expect(balance(page)).toHaveText('470,00 €');

  // The bank knows "Doppel" once: the app is 5,00 too low, and the duplicate explains it.
  await page.getByRole('button', { name: 'Kontostand prüfen' }).click();
  const check = page.getByRole('dialog', { name: `Kontostand prüfen · ${name}` });
  await check.getByLabel('Saldo laut Bank', { exact: true }).fill('475');
  await expect(check.getByText(/^Vielleicht doppelt erfasst: Doppel/)).toBeVisible();
  await check.getByRole('button', { name: /^Doppelte Buchung entfernen/ }).click();
  await expect(check.getByText('0,00 € · stimmt überein')).toBeVisible();
  await expect(balance(page)).toHaveText('475,00 €');
  await check.getByRole('button', { name: 'Abgleichen' }).click();
  await expect(toast(page)).toContainText('Kontostand geprüft');
  await expect(
    page
      .getByRole('row', { name: new RegExp(`Laden ${tag}`) })
      .getByLabel('geprüft', { exact: true }),
  ).toBeVisible();

  // The amount cell delegates checked bookings to the dialog's explicit release. The phone row has
  // no amount cell (#1328): its tap opens the same release question.
  const checkedRow = page.getByRole('row', { name: new RegExp(`Laden ${tag}`) });
  const amountTrigger =
    (await redesignLoaded(page)) && page.viewportSize()!.width < 768
      ? checkedRow.getByRole('button', { name: /bearbeiten/ })
      : checkedRow.getByRole('button', { name: /Betrag ändern/ });
  await amountTrigger.click();
  const edit = page.getByRole('dialog', { name: 'Buchung bearbeiten' });
  if (await redesignLoaded(page)) {
    const release = page.getByRole('alertdialog', {
      name: 'Geprüfte Buchung wirklich bearbeiten?',
    });
    await expect(edit).toBeHidden();
    await expect(page.getByLabel('Betrag', { exact: true })).toHaveCount(0);
    await expect(release).toHaveAccessibleDescription(/am \d{2}\.\d{2}\.\d{4} abgeglichen/);
    await expect(release.getByRole('button', { name: 'Abbrechen' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(release).toBeHidden();
    await expect(edit).toBeHidden();
    await expect(balance(page)).toHaveText('475,00 €');
    const trigger = amountTrigger;
    await expect(trigger).toBeFocused();
    await trigger.press('Enter');
    await expect(release).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(release.getByRole('button', { name: 'Bearbeitung freigeben' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(release.getByRole('button', { name: 'Abbrechen' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Enter');
    await expect(edit).toBeVisible();
    await expect(edit.getByLabel('Trotzdem ändern')).toBeChecked();
    await expect(balance(page)).toHaveText('475,00 €');
    // Revoking the release still exercises the existing locked-save and re-release guards below.
    await edit.getByLabel('Trotzdem ändern').uncheck();
  }
  await edit.getByLabel('Betrag', { exact: true }).fill('21,00');
  if ((await redesignLoaded(page)) && page.viewportSize()!.width < 768) {
    await expect(captureSaveControl(edit)).toBeDisabled();
    await expect(captureSaveControl(edit)).toHaveAccessibleDescription(/geprüft/);
    await edit.getByLabel('Betrag', { exact: true }).press('Control+Enter');
  } else await captureSaveControl(edit).click();
  await expect(edit.getByRole('alert')).toContainText('geprüft');
  await edit.getByLabel('Trotzdem ändern').click();
  if (await redesignLoaded(page)) {
    const release = edit.getByRole('alertdialog', {
      name: 'Geprüfte Buchung wirklich bearbeiten?',
    });
    await expect(release).toContainText('geprüften Kontostand');
    await expect(release.getByRole('button', { name: 'Abbrechen' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(release).toBeHidden();
    await expect(edit).toBeVisible();
    await expect(edit.getByLabel('Trotzdem ändern')).not.toBeChecked();
    await expect(balance(page)).toHaveText('475,00 €');
    await expect(edit.getByLabel('Trotzdem ändern')).toBeFocused();
    await page.keyboard.press('Space');
    await expect(release).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(release.getByRole('button', { name: 'Bearbeitung freigeben' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(release.getByRole('button', { name: 'Abbrechen' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Enter');
    await expect(release).toBeHidden();
    await expect(edit.getByLabel('Trotzdem ändern')).toBeChecked();
    await expect(balance(page)).toHaveText('475,00 €');
  }
  await captureSaveControl(edit).click();
  await expect(balance(page)).toHaveText('474,00 €');

  // The retained statement is not rewritten by the override; its mismatch stays actionable.
  const accountUrl = page.url();
  await page.goto('/konten/pruefen?teil=aufgaben');
  const finding = page
    .getByRole('row')
    .filter({ hasText: `Kontoprüfung stimmt nicht mehr · ${name}` });
  if (!(await finding.isVisible()))
    await page
      .getByRole('button', { name: /(?:Prüfen · Weitere Aufgaben|Weitere Aufgaben öffnen)/ })
      .click();
  await expect(finding).toContainText('bestätigt 475,00 €');
  await expect(finding).toContainText('jetzt gebucht 474,00 €');
  await expect(finding.getByRole('button', { name: 'Als erledigt markieren' })).toHaveCount(0);
  const repair = finding.getByRole('link', { name: 'Kontostand prüfen' });
  await expect(repair).toHaveAttribute('href', /pruefen=reconcile/);
  await repair.click();
  await expect(page.getByRole('dialog', { name: `Kontostand prüfen · ${name}` })).toBeVisible();
  await page.goto(accountUrl);

  // The bank says 470: 4,00 missing; booking it off stamps everything, undo reverts it.
  await page.getByRole('button', { name: 'Kontostand prüfen' }).click();
  const second = page.getByRole('dialog', { name: `Kontostand prüfen · ${name}` });
  await second.getByLabel('Saldo laut Bank', { exact: true }).fill('470');
  await expect(second.getByTestId('reconcile-difference')).toContainText('+4,00 €');
  // Nothing in the list explains it, but the check above no longer agrees: its cause is named.
  await expect(second.getByTestId('reconcile-explanation')).toContainText('Ursache:');
  await second.getByRole('button', { name: 'Differenz ausbuchen …' }).click();
  await second.getByRole('button', { name: 'Ausbuchen und abgleichen' }).click();
  await expect(toast(page)).toContainText('Ausgleich');
  await expect(balance(page)).toHaveText('470,00 €');
  await expect(
    page
      .getByRole('row', { name: /Korrektur Kontoprüfung/ })
      .getByLabel('geprüft', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(balance(page)).toHaveText('474,00 €');
  await expect(page.getByRole('row', { name: /Korrektur Kontoprüfung/ })).toHaveCount(0);
});

test('ledger pages with data: axe clean in both themes, no sideways scrolling', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const tag = `${testInfo.project.name}${again(testInfo)}`;
  const name = `Axe ${tag}`;
  await createAccount(page, name, 'Giro', '250');
  await openAccount(page, name);
  await openAccountCapture(page);
  const panel = page.getByRole('dialog', { name: 'Buchung erfassen' });
  await panel.getByLabel('Betrag', { exact: true }).fill('9,90');
  await panel.getByLabel('Empfänger').fill(`Kontenkiosk ${tag}`);
  await pickCategory(panel, 'Essen');
  await captureSaveControl(panel).click();
  await expect(page.getByRole('row', { name: new RegExp(`Kontenkiosk ${tag}`) })).toBeVisible();
  const accountUrl = page.url();

  const violations = async () =>
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
    ).violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => ({ rule: v.id, targets: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) }));
  const noSidewaysScroll = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    );

  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: scheme });
    for (const url of ['/konten', accountUrl, '/konten/buchungen']) {
      await page.goto(url);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.locator('main .ktx, main .kview').first()).toBeVisible();
      await page.waitForLoadState('networkidle');
      expect(await violations(), `${scheme} ${url}`).toEqual([]);
      expect(await noSidewaysScroll(), `${scheme} ${url} scrolls sideways`).toBe(true);
    }
    // The panels: booking form and Kontostand prüfen.
    await page.goto(accountUrl);
    await openAccountCapture(page);
    await expect(page.getByRole('dialog', { name: 'Buchung erfassen' })).toBeVisible();
    expect(await violations(), `${scheme} booking panel`).toEqual([]);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Kontostand prüfen' }).click();
    const check = page.getByRole('dialog', { name: /Kontostand prüfen/ });
    await check.getByLabel('Saldo laut Bank', { exact: true }).fill('999');
    // The new pending booking is preselected; the second decision shows every remaining control.
    await expect(
      check.getByRole('checkbox', { name: new RegExp(`Kontenkiosk ${tag}`) }),
    ).toBeChecked();
    await check.getByRole('button', { name: 'Differenz ausbuchen …' }).click();
    await expect(check.getByText(/Große Differenz/)).toBeVisible();
    expect(await violations(), `${scheme} reconcile panel`).toEqual([]);
    await page.keyboard.press('Escape');
  }
});
