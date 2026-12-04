import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import { test } from './isolated-ledger';

test('1407 contact Stichtag keeps focus while the statement reloads and withholds stale sums', async ({
  page,
  isolatedLedger,
}) => {
  const origin = isolatedLedger.origin;
  const post = async (path: string, data: unknown) => {
    const r = await page.request.post(`${origin}/api${path}`, { headers: { origin }, data });
    expect(r.ok(), await r.text()).toBe(true);
    return r.json();
  };
  const group = (await post('/categories/groups', { name: 'Auslagen T' })).group;
  const adv = (
    await post('/categories', { name: 'Auslagen', groupId: group.id, class: null, kind: 'advance' })
  ).category;
  const acc = (
    await post('/accounts', {
      name: 'Giro T',
      type: 'checking',
      openingDate: '2026-09-01',
      openingBalanceCents: 100000,
    })
  ).account;
  const c = (await post('/contacts', { name: 'Kontakt T' })).contact;
  for (const [d, a] of [
    ['2026-09-05', 4500],
    ['2026-09-10', 1000],
  ] as const)
    await post('/bookings', {
      type: 'booking',
      accountId: acc.id,
      date: d,
      amountCents: -a,
      payeeName: 'Händler X',
      memo: 'Notiz',
      splits: [{ categoryId: adv.id, contactId: c.id, amountCents: -a }],
    });
  await page.goto(`/konten/kontakte/${c.id}`);
  const input = page.getByLabel('Stand am');
  await expect(page.getByRole('region', { name: 'Summen' })).toContainText('55,00');
  await input.fill('2026-09-07');
  await expect(input).toBeFocused();
  await expect(page.getByRole('region', { name: 'Summen' })).toContainText('45,00');
  await expect(page.getByRole('region', { name: 'Summen' })).not.toContainText('55,00');
  await expect(input).toHaveValue('2026-09-07');
  await page.getByRole('button', { name: 'Nach Händler' }).click();
  await expect(page.getByText('Händler X').first()).toBeVisible();
  const axe = await new AxeBuilder({ page }).include('main').analyze();
  expect(axe.violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});
