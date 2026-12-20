import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import { test } from './isolated-ledger';

// Invented names and amounts. After the switch day a payment settles the newest outlay first.
test.use({ ledgerToday: '2027-01-20', reducedMotion: 'reduce' });

test('contact report: assign a payment, see what is missing, gift the rest', async ({
  page,
  isolatedLedger,
}, info) => {
  const origin = isolatedLedger.origin;
  const post = async (path: string, data: unknown) => {
    const r = await page.request.post(`${origin}/api${path}`, { headers: { origin }, data });
    expect(r.ok(), await r.text()).toBe(true);
    return r.json();
  };
  const group = (await post('/categories/groups', { name: 'Beispielgruppe' })).group;
  const adv = (
    await post('/categories', { name: 'Auslagen', groupId: group.id, class: null, kind: 'advance' })
  ).category;
  await post('/categories', { name: 'Geschenke', groupId: group.id, class: 'want' });
  const acc = (
    await post('/accounts', {
      name: 'Beispielkonto',
      type: 'checking',
      onBudget: true,
      openingDate: '2026-12-01',
      openingBalanceCents: 100000,
    })
  ).account;
  const c = (await post('/contacts', { name: 'Beispielkontakt' })).contact;
  for (const [d, a, who] of [
    ['2027-01-03', 1000, 'Laden A'],
    ['2027-01-08', 2000, 'Laden B'],
    ['2027-01-12', 4000, 'Laden C'],
  ] as const)
    await post('/bookings', {
      type: 'booking',
      accountId: acc.id,
      date: d,
      amountCents: -a,
      payeeName: who,
      memo: 'Einkauf',
      splits: [{ categoryId: adv.id, contactId: c.id, amountCents: -a }],
    });
  // The contact's transfer arrives as a plain, uncategorised receipt (as from the bank).
  await post('/bookings', {
    type: 'booking',
    accountId: acc.id,
    date: '2027-01-15',
    amountCents: 5500,
    payeeName: 'Beispielkontakt',
    splits: [{ categoryId: null, amountCents: 5500 }],
  });
  await page.goto(`/konten/kontakte/${c.id}`);
  const card = page.getByTestId('contact-settle');
  await expect(card.getByText('Offene Auslagen von Beispielkontakt: 70,00 €.')).toBeVisible({
    timeout: 30_000,
  });
  await card.getByRole('button', { name: 'Als Rückzahlung von Beispielkontakt zuordnen' }).click();
  // Newest first: the two newest are paid, of the second 5,00 and the oldest stay open.
  await expect(card.getByText('Nach der Zahlung vom 15.01.2027 fehlen 15,00 €.')).toBeVisible();
  await expect(card.getByRole('row')).toHaveCount(4);
  await expect(card.getByRole('row', { name: /Laden B/ })).toContainText('5,00');
  await expect(card.getByRole('row', { name: /Laden A/ })).toContainText('10,00');
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const axe = await new AxeBuilder({ page }).include('[data-testid="contact-settle"]').analyze();
    expect(axe.violations, scheme).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: info.outputPath('settle-short.png'), fullPage: true });
  // Gift only the small rest; the oldest outlay stays open.
  await card.getByRole('checkbox', { name: /Laden B/ }).check();
  await card.getByRole('button', { name: /^Auswahl schenken · 5,00/ }).click();
  await expect(card.getByText('Nach der Zahlung vom 15.01.2027 fehlen 10,00 €.')).toBeVisible();
  // Forgive the rest: everything is settled.
  await card.getByRole('button', { name: 'Alle auswählen' }).click();
  await card.getByRole('button', { name: /^Alles erlassen · 10,00/ }).click();
  await expect(card.getByText('Alles ausgeglichen seit der Zahlung vom 15.01.2027.')).toBeVisible();
  await page.screenshot({ path: info.outputPath('settle-done.png'), fullPage: true });
});
