import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import { test } from './isolated-ledger';

test.use({ ledgerToday: '2026-09-30' });

test('preselects pending bookings, compares at once and locks the selection with one undo', async ({
  page,
  isolatedLedger,
}, info) => {
  // Contrast is checked right after a theme change, never inside a colour transition.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  if (info.project.name !== 'desktop') await page.setViewportSize({ width: 375, height: 812 });
  const origin = isolatedLedger.origin;
  const post = async (path: string, data: unknown) => {
    const response = await page.request.post(`${origin}/api${path}`, { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const account = async (name: string) =>
    (
      await post('/accounts', {
        name,
        type: 'checking',
        role: 'budget',
        onBudget: true,
        openingDate: '2026-09-01',
        openingBalanceCents: 100000,
      })
    ).account;
  const giro = await account('Synthetic checking');
  const savings = await account('Synthetic savings');
  const payee = async (name: string) => (await post('/payees', { name })).payee.id;
  const shop = await payee('Synthetic shop with a rather long name for one line');
  const insurance = await payee('Synthetic insurance');
  const booking = (amountCents: number, over: Record<string, unknown> = {}) =>
    post('/bookings', {
      type: 'booking',
      accountId: giro.id,
      date: '2026-09-30',
      amountCents,
      status: 'pending',
      ...over,
    });
  await booking(-3000, { payeeId: shop });
  await booking(-1234, { payeeId: insurance, date: '2026-09-28' });
  await booking(-900, { payeeId: insurance, date: '2026-10-05' }); // after the cut-off date
  await post('/bookings', {
    type: 'transfer',
    fromAccountId: giro.id,
    toAccountId: savings.id,
    date: '2026-09-29',
    amountCents: 5000,
    status: 'pending',
  });
  for (let i = 0; i < 2; i++)
    await booking(-777, { payeeId: shop, status: 'confirmed', date: '2026-09-27' });
  const read = async () =>
    (await (await page.request.get(`${origin}/api/bookings?accountId=${giro.id}&limit=200`)).json())
      .items as { id: string; status: string; amountCents: number }[];
  const before = await read();
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && request.url().includes('/api/'))
      requests.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  await page.goto(`/konten/${giro.id}?pruefen=reconcile`);
  const check = page.getByRole('dialog', { name: /Kontostand prüfen/ });
  const bank = check.getByLabel('Saldo laut Bank', { exact: true });
  await expect(bank).toHaveValue('');
  const boxes = check.locator('tbody').getByRole('checkbox');
  await expect(boxes).toHaveCount(3);
  for (const box of await boxes.all()) await expect(box).toBeChecked();
  await expect(
    check.getByRole('cell', { name: 'Umbuchung auf Synthetic savings', exact: true }),
  ).toBeVisible();
  await expect(check.getByText('Ohne Empfänger')).toHaveCount(0);

  // 1000 − 2 × 7,77 = 984,46 confirmed; selected −30 −12,34 −50; the bank knows all but the shop.
  await bank.fill('922,12');
  const difference = check.getByTestId('reconcile-difference');
  await expect(difference).toContainText('−30,00 €');
  await expect(difference).toContainText('App bestätigt 984,46 € · ausgewählt −92,34 €');
  const explanation = check.getByTestId('reconcile-explanation');
  await expect(explanation).toContainText('Synthetic shop with a rather long name');
  const submit = check.getByRole('button', { name: 'Abgleichen' });
  await expect(submit).toBeDisabled();
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset['theme'] = value;
    }, theme);
    expect((await new AxeBuilder({ page }).include('dialog[open]').analyze()).violations).toEqual(
      [],
    );
    expect(
      await check.evaluate((node) =>
        [node, ...node.querySelectorAll('.panel-body')].every(
          (el) => el.scrollWidth <= el.clientWidth + 1,
        ),
      ),
    ).toBe(true);
    if (process.env['F22_SHOTS'])
      await page.screenshot({
        path: `${process.env['F22_SHOTS']}/dialog-${info.project.name}-${theme}.png`,
        animations: 'disabled',
      });
  }
  if (info.project.name !== 'desktop')
    for (const control of await check.locator('.reconcile-rows :is(label, button)').all()) {
      const size = (await control.boundingBox())!;
      expect(size.width).toBeGreaterThanOrEqual(44);
      expect(size.height).toBeGreaterThanOrEqual(44);
    }

  await check.getByRole('checkbox', { name: /^Synthetic shop/ }).uncheck();
  await expect(difference).toContainText('0,00 € · stimmt überein');
  await expect(explanation).toHaveCount(0);
  expect(requests).toEqual([`POST /api/accounts/${giro.id}/reconciliation/preview`]);
  await submit.click();
  await expect(check).toBeHidden();
  const statusOf = (rows: typeof before) =>
    Object.fromEntries(rows.map((row) => [row.amountCents, row.status]));
  expect(statusOf(await read())).toMatchObject({
    '-3000': 'pending',
    '-1234': 'reconciled',
    '-900': 'pending',
    '-5000': 'reconciled',
    '-777': 'reconciled',
  });
  await page.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect.poll(read).toEqual(before);
});

test('a duplicate and a pending booking are changed from the dialog, which stays open', async ({
  page,
  isolatedLedger,
}) => {
  const origin = isolatedLedger.origin;
  const post = async (path: string, data: unknown) => {
    const response = await page.request.post(`${origin}/api${path}`, { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { account } = await post('/accounts', {
    name: 'Synthetic duplicates',
    type: 'checking',
    role: 'budget',
    onBudget: true,
    openingDate: '2026-09-01',
    openingBalanceCents: 100000,
  });
  const book = (amountCents: number, status: string, memo: string) =>
    post('/bookings', {
      type: 'booking',
      accountId: account.id,
      date: '2026-09-30',
      amountCents,
      status,
      memo,
    });
  for (let i = 0; i < 2; i++) await book(-1234, 'confirmed', 'Synthetic twin');
  await book(-500, 'pending', 'Synthetic pending');
  const read = async () =>
    (
      await (
        await page.request.get(`${origin}/api/bookings?accountId=${account.id}&limit=200`)
      ).json()
    ).items as { status: string; amountCents: number }[];
  const before = await read();
  await page.goto(`/konten/${account.id}?pruefen=reconcile`);
  const check = page.getByRole('dialog', { name: /Kontostand prüfen/ });
  await check.getByLabel('Saldo laut Bank', { exact: true }).fill('982,66');
  await expect(check.getByTestId('reconcile-explanation')).toContainText(
    'Vielleicht doppelt erfasst',
  );
  // Editing opens the ordinary booking form on top; Escape closes only that one.
  const edit = check.getByRole('button', { name: 'Bearbeiten: Synthetic pending' });
  await edit.click();
  const editor = page.getByRole('dialog', { name: 'Buchung bearbeiten' });
  await expect(editor).toBeVisible();
  await expect(editor.getByLabel('Betrag', { exact: true })).toHaveValue('5,00');
  await page.keyboard.press('Escape');
  await expect(editor).toBeHidden();
  await expect(check).toBeVisible();
  await expect(edit).toBeFocused();
  expect(await read()).toEqual(before);

  await check.getByRole('button', { name: /^Doppelte Buchung entfernen/ }).click();
  await expect(check.getByText('0,00 € · stimmt überein')).toBeVisible();
  await expect(check.getByLabel('Saldo laut Bank', { exact: true })).toHaveValue('982,66');
  await check.getByRole('button', { name: 'Abgleichen' }).click();
  await expect(check).toBeHidden();
  expect((await read()).map((row) => [row.amountCents, row.status]).sort()).toEqual([
    [-1234, 'reconciled'],
    [-500, 'reconciled'],
  ]);
  await page.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect
    .poll(async () => (await read()).map((row) => [row.amountCents, row.status]).sort())
    .toEqual([
      [-1234, 'confirmed'],
      [-500, 'pending'],
    ]);
});

test('canonical uncategorised correction ignores old preferences and retains exact adjustment Undo', async ({
  page,
  isolatedLedger,
}, info) => {
  // Contrast is checked right after a theme change, never inside a colour transition.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const origin = isolatedLedger.origin;
  const request = async (method: 'POST' | 'PATCH', path: string, data: unknown) => {
    const response = await page.request.fetch(`${origin}/api${path}`, {
      method,
      headers: { origin },
      data,
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const group = (
    await request('POST', '/categories/groups', { name: 'Synthetic correction group' })
  ).group;
  const category = (
    await request('POST', '/categories', {
      name: 'Synthetic correction choice',
      class: 'need',
      groupId: group.id,
    })
  ).category;
  const create = async (name: string, onBudget = true, type = 'checking') =>
    (
      await request('POST', '/accounts', {
        name,
        type,
        role: onBudget ? 'budget' : 'reserve',
        onBudget,
        openingDate: '2026-09-01',
        openingBalanceCents: 100000,
      })
    ).account;
  const first = await create('Synthetic correction A'),
    second = await create('Synthetic correction B'),
    tracking = await create('Synthetic tracking', false);
  const check = page.getByRole('dialog', { name: /Kontostand prüfen/ });
  const correctionNote = check.getByTestId('reconcile-adjustment');
  const open = async (id: string) => {
    await page.goto(`/konten/${id}?pruefen=reconcile`);
    await expect(check.getByLabel('Stichtag', { exact: true })).toHaveCount(0);
    await check.getByLabel('Saldo laut Bank', { exact: true }).fill('987,66');
    await check.getByRole('button', { name: 'Differenz ausbuchen …' }).click();
    await expect(correctionNote).toBeVisible();
    await expect(check.getByLabel('Kategorie für den Ausgleich')).toBeVisible();
    await expect(correctionNote).toContainText('−12,34 €');
  };
  await open(first.id);
  await expect(correctionNote).toContainText('Zu verteilen');
  await page.evaluate(
    ({ id, categoryId }) => localStorage.setItem(`budget-reconcile-category:${id}`, categoryId),
    { id: first.id, categoryId: category.id },
  );
  await check.getByRole('button', { name: 'Schließen', exact: true }).click();
  await open(second.id);
  await expect(correctionNote).toContainText('Zu verteilen');
  await open(tracking.id);
  await expect(correctionNote).toContainText('Ohne Kategorie');
  await open(first.id);
  await expect(correctionNote).toContainText('Zu verteilen');
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset['theme'] = value;
    }, theme);
    expect((await new AxeBuilder({ page }).include('dialog[open]').analyze()).violations).toEqual(
      [],
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );
    if (info.project.name !== 'desktop') {
      await check
        .getByRole('button', { name: 'Ausbuchen und abgleichen', exact: true })
        .evaluate((element) => element.scrollIntoView({ block: 'center' }));
      const r = await check
        .getByRole('button', { name: 'Ausbuchen und abgleichen', exact: true })
        .boundingBox();
      expect(r!.height).toBeGreaterThanOrEqual(44);
      expect(r!.width).toBeGreaterThanOrEqual(44);
      expect(r!.x).toBeGreaterThanOrEqual(0);
      expect(r!.x + r!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      expect(
        await check
          .getByRole('button', { name: 'Ausbuchen und abgleichen', exact: true })
          .evaluate((element) => {
            const r = element.getBoundingClientRect();
            return element.contains(
              document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
            );
          }),
      ).toBe(true);
    }
  }
  await check.getByRole('button', { name: 'Ausbuchen und abgleichen' }).click();
  await expect(check).not.toBeVisible();
  const read = async () =>
    (
      await (
        await page.request.get(`${origin}/api/bookings?accountId=${first.id}&limit=200`)
      ).json()
    ).items;
  const rows = await read();
  expect(
    rows.map(
      (row: {
        amountCents: number;
        status: string;
        splits: { categoryId: string | null; amountCents: number }[];
      }) => [
        row.amountCents,
        row.status,
        row.splits.map((split) => [split.categoryId, split.amountCents]),
      ],
    ),
  ).toEqual([[-1234, 'reconciled', [[null, -1234]]]]);
  await page.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect.poll(read).toEqual([]);
  await request('PATCH', `/categories/${category.id}`, { hidden: true });
  await open(first.id);
  await expect(correctionNote).toContainText('Zu verteilen');
});
