import { compactControls, minimumControlHeight } from './control-geometry';
import AxeBuilder from '@axe-core/playwright';
import { openDatabase, schema } from '@budget/db';
import { eq } from 'drizzle-orm';
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { test } from './isolated-ledger';

test.use({ ledgerToday: '2026-10-15' });
interface Seed {
  accountId: string;
  donorId: string;
  recipientId: string;
  missingId: string;
}
interface Budget {
  summary: { envelopes: Array<{ categoryId: string; availableCents: number }> };
  budgetMoney: { coverCapCents: number };
}

async function seed(request: APIRequestContext, origin: string): Promise<Seed> {
  async function write<T>(path: string, data: unknown, method = 'POST'): Promise<T> {
    const response = await request.fetch(`${origin}/api${path}`, {
      method,
      data,
      headers: { origin },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json() as Promise<T>;
  }
  const { account } = await write<{ account: { id: string } }>('/accounts', {
    name: 'Synthetic filter account',
    type: 'checking',
    openingDate: '2026-10-01',
    openingBalanceCents: 100000,
  });
  const { group } = await write<{ group: { id: string } }>('/categories/groups', {
    name: 'Synthetic filters',
  });
  async function category(name: string) {
    const response = await write<{ category: { id: string } }>('/categories', {
      name,
      groupId: group.id,
      class: 'need',
      stage: 2,
    });
    return response.category.id;
  }
  const donorId = await category('Synthetic Donor');
  const recipientId = await category('Synthetic Recipient');
  await category('Synthetic Empty');
  await write(
    `/categories/${recipientId}/target`,
    { validFrom: '2026-10', target: { kind: 'monthly', amountCents: 8000 } },
    'PUT',
  );
  await write(
    '/budget/2026-10/assigned',
    { items: [{ categoryId: donorId, assignedCents: 10000 }] },
    'PUT',
  );
  await write('/bookings', {
    type: 'booking',
    accountId: account.id,
    date: '2026-10-10',
    amountCents: -3000,
    categoryId: recipientId,
    status: 'pending',
  });
  const { id: missingId } = await write<{ id: string }>('/bookings', {
    type: 'booking',
    accountId: account.id,
    date: '2026-10-11',
    amountCents: -150,
    status: 'pending',
    memo: 'Synthetic missing classification',
  });
  return { accountId: account.id, donorId, recipientId, missingId };
}

async function hit(target: Locator, minimum: number) {
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeVisible();
  const bounds = await target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const owner = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
      owned: owner === element || (owner !== null && element.contains(owner)),
    };
  });
  // Count-free chips are narrower for the mouse; touch keeps the full target.
  expect(bounds.width).toBeGreaterThanOrEqual(
    (await compactControls(target.page())) ? 36 : minimum,
  );
  expect(bounds.height).toBeGreaterThanOrEqual(await minimumControlHeight(target, minimum));
  expect(bounds.left).toBeGreaterThanOrEqual(0);
  expect(bounds.right).toBeLessThanOrEqual(bounds.viewportWidth);
  expect(bounds.top).toBeGreaterThanOrEqual(0);
  expect(bounds.bottom).toBeLessThanOrEqual(bounds.viewportHeight);
  expect(bounds.owned).toBe(true);
}
async function budget(page: Page): Promise<Budget> {
  const response = await page.request.get('/api/budget/2026-10');
  expect(response.status()).toBe(200);
  return response.json() as Promise<Budget>;
}
async function balance(page: Page, accountId: string) {
  const response = await page.request.get('/api/accounts');
  expect(response.status()).toBe(200);
  const data = (await response.json()) as { accounts: Array<{ id: string; balanceCents: number }> };
  return data.accounts.find((row) => row.id === accountId)?.balanceCents;
}

async function scene(
  page: Page,
  ids: Seed,
  databasePath: string,
  profile: 'desktop' | 'configured',
  theme: 'light' | 'dark',
  info: TestInfo,
  part: 'controls' | 'workflow',
) {
  const clickPlanControl = async (target: Locator) => {
    // Keep mobile controls above the fixed tabbar before normal pointer actionability checks.
    if (profile === 'configured')
      await target.evaluate((element) =>
        element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }),
      );
    await target.click();
  };
  const writes: Array<{ path: string; body: unknown }> = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/api/'))
      writes.push({ path: new URL(request.url()).pathname, body: request.postDataJSON() });
  });
  await page.goto('/plan/monat?monat=2026-10');
  await page.evaluate((value) => {
    document.documentElement.dataset['theme'] = value;
  }, theme);
  const filterMenu = page.locator('.plan-menu-optionen');
  const on = (await page.locator('.app').getAttribute('data-budget-redesign')) === '1';
  // #1007: on the phone the chip row is gone; the "Ansicht" menu holds the filters.
  const phoneMenu = on && (page.viewportSize()?.width ?? 1440) < 768;
  const openFilters = async () => {
    if (phoneMenu) {
      if (!(await filterMenu.evaluate((el) => (el as HTMLDetailsElement).open)))
        await filterMenu.locator('summary').click();
      await expect(page.getByRole('group', { name: 'Weitere Filter', exact: true })).toBeVisible();
      return;
    }
    await expect(page.getByRole('group', { name: 'Kategoriefilter', exact: true })).toBeVisible();
  };
  const closeFilters = async () => {
    if (on) {
      // Close the disclosure before activating controls outside it; its reflow can move a WebKit pointer target.
      await filterMenu.locator('summary').focus();
      await page.keyboard.press('Escape');
      await expect(filterMenu).not.toHaveAttribute('open');
    }
  };
  const filters = on
    ? page.locator('.plan-filter-chips, .plan-menu-optionen')
    : page.getByRole('group', { name: 'Kategoriefilter', exact: true });
  if (part === 'controls') {
    await openFilters();
    await expect(filters.getByRole('button', { name: 'Alle (3)', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(
      filters.getByRole('button', { name: 'Unterfinanziert (1)', exact: true }),
    ).toBeVisible();
    await expect(filters.getByRole('button', { name: 'Überzogen (1)', exact: true })).toBeVisible();
    await expect(filters.getByRole('button', { name: 'Verfügbar (1)', exact: true })).toBeVisible();
    if (on && !phoneMenu) await filterMenu.locator('summary').click();
    await expect(
      filters.getByRole('button', { name: 'Ohne Kategorie (1)', exact: true }),
    ).toBeVisible();
    await closeFilters();
    const phoneReadUtilities =
      (await page.locator('.app').getAttribute('data-budget-redesign')) === '1';
    const readOptions = page.locator('.plan-menu-optionen > summary');
    if (phoneReadUtilities) await clickPlanControl(readOptions);
    const combined = phoneReadUtilities
      ? page
          .getByRole('group', { name: 'Monatsdetails', exact: true })
          .getByText('2 vorgemerkt / ohne Kategorie', { exact: true })
      : page.locator('summary[aria-controls="plan-chip-panel-2"]');
    await expect(combined).toHaveText('2 vorgemerkt / ohne Kategorie');
    await expect(combined).toHaveAttribute(
      'title',
      'Buchungen mit vorgemerktem Status oder mindestens einem Anteil ohne Kategorie. Jede Buchung wird einmal gezählt.',
    );
    if (phoneReadUtilities) await clickPlanControl(readOptions);
    await clickPlanControl(page.locator(`.pname[data-category-id="${ids.recipientId}"]`));
    // #1007: on a phone the category opens "Zuweisen"; its Details button opens the inspector.
    if (
      page.viewportSize()!.width < 768 &&
      (await page.locator('.app').getAttribute('data-budget-redesign')) === '1'
    )
      await page
        .getByRole('dialog', { name: /^Zuweisen für / })
        .getByRole('button', { name: 'Details', exact: true })
        .click();
    await expect(
      page.getByRole('heading', { name: 'Synthetic Recipient', exact: true }),
    ).toBeVisible();
    if (on && (await filterMenu.evaluate((el) => (el as HTMLDetailsElement).open)))
      await filterMenu.locator('summary').click();
    const initial = await page.locator('.plan-filterbar').evaluate((element) => ({
      viewport: { width: innerWidth, height: innerHeight },
      pointerCoarse: matchMedia('(pointer: coarse)').matches,
      scrollWidth: document.documentElement.scrollWidth,
      beforeGrid:
        element.closest('.plan')!.querySelector('.ptable')!.getBoundingClientRect().top -
        element.closest('.plan')!.getBoundingClientRect().top,
      controls: [
        ...element.querySelectorAll(
          'input, .plan-filter-segments button, .plan-filter-chips button, summary',
        ),
      ]
        .filter((control) => {
          const closed = control.closest('details:not([open])');
          return (
            (!closed || closed.querySelector('summary') === control) &&
            control.getBoundingClientRect().height > 0
          );
        })
        .map((control) => {
          const rect = control.getBoundingClientRect();
          return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
        }),
    }));
    expect(initial.controls).toHaveLength(phoneMenu ? 2 : on ? 8 : 7);
    expect(initial.scrollWidth).toBeLessThanOrEqual(initial.viewport.width);
    if (profile === 'desktop') {
      expect(initial.viewport).toEqual({ width: 1440, height: 900 });
      expect(initial.pointerCoarse).toBe(false);
      if ((await page.locator('.app').getAttribute('data-budget-redesign')) === '1') {
        // The ON lead exposes the class band above the filters; keep the first
        // working row on screen. OFF retains its original compact 120px contract.
        const first = await page.locator('.ptable .prow:has(.pname)').first().boundingBox();
        expect(first!.y + first!.height).toBeLessThanOrEqual(900);
      } else expect(initial.beforeGrid).toBeLessThanOrEqual(120);
      expect(Math.max(...initial.controls.map((rect) => rect.top))).toBeLessThan(
        Math.min(...initial.controls.map((rect) => rect.bottom)),
      );
      await expect(page.getByRole('complementary', { name: 'Plan-Inspektor' })).toBeVisible();
    } else expect(initial.viewport.width).toBe(390);
    for (const target of await page
      .locator(
        '.plan-filterbar input:visible, .plan-filter-segments button:visible, .plan-filter-chips button:visible, .plan-filterbar summary:visible',
      )
      .all())
      await hit(target, profile === 'configured' ? 44 : 24);
    if (on) {
      await openFilters();
      for (const control of await filters.getByRole('button').filter({ visible: true }).all())
        await hit(control, 44);
      await filterMenu.locator('summary').press('Escape');
    }
    const options = page.locator('.plan-menu-optionen > summary');
    await options.focus();
    await options.press('Enter');
    await expect(page.getByRole('group', { name: 'Ansicht', exact: true })).toBeVisible();
    await options.press('Escape');
    await expect(options).toBeFocused();
    const axe = await new AxeBuilder({ page })
      .include('.plan')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(axe.violations).toEqual([]);
    await page.locator('.plan-filterbar').scrollIntoViewIfNeeded();
    const image = info.outputPath(`plan-filters-${profile}-${theme}.png`);
    await page.screenshot({ path: image, fullPage: true, animations: 'disabled' });
    await info.attach('Plan filter controls', { path: image, contentType: 'image/png' });

    expect(writes).toEqual([]);
    const geometry = info.outputPath(`plan-filters-${profile}-${theme}-geometry.json`);
    await writeFile(geometry, JSON.stringify({ ...initial, profile, theme }, null, 2));
    await info.attach('Plan filter geometry', { path: geometry, contentType: 'application/json' });
    return;
  }

  const options = page.locator('.plan-menu-optionen > summary');
  await page.goto('/plan/monat?monat=2026-10&ansicht=triage');
  await page.evaluate((value) => {
    document.documentElement.dataset['theme'] = value;
  }, theme);
  await expect(page.locator('tr.pgroup .grp-title')).toHaveText('Überzogen');
  await expect(page.locator('.ptable .pname')).toHaveCount(1);
  await clickPlanControl(options);
  const views = page.getByRole('group', { name: 'Ansicht', exact: true });
  await expect(views.locator('[aria-pressed="true"]')).toHaveCount(0);
  await clickPlanControl(views.getByRole('button', { name: 'Gruppen', exact: true }));
  await expect(page.locator('.ptable .pname')).toHaveCount(3);
  expect(new URL(page.url()).searchParams.has('ansicht')).toBe(false);
  await page.goto('/plan/monat?monat=2026-10&ansicht=triage');
  await page.evaluate((value) => {
    document.documentElement.dataset['theme'] = value;
  }, theme);
  await expect(page.locator('tr.pgroup .grp-title')).toHaveText('Überzogen');
  await clickPlanControl(options);
  await clickPlanControl(views.getByRole('button', { name: 'Zeit', exact: true }));
  await expect(page.locator('.ptable .pname')).toHaveCount(3);
  expect(new URL(page.url()).searchParams.has('ansicht')).toBe(false);
  await clickPlanControl(options);
  await clickPlanControl(views.getByRole('button', { name: 'Gruppen', exact: true }));

  const search = page.getByRole('searchbox', { name: 'Kategorie suchen' });
  await search.fill('Recipient');
  await openFilters();
  await expect(filters.getByRole('button', { name: 'Alle (1)', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(new URL(page.url()).searchParams.get('q')).toBe('Recipient');
  await filters.getByRole('button', { name: 'Überzogen (1)', exact: true }).click();
  expect(new URL(page.url()).searchParams.get('filter')).toBe('overspent');
  await expect(page.locator('.plan-filter-cover')).toBeVisible();
  await page.goBack();
  await openFilters();
  await expect(filters.getByRole('button', { name: 'Alle (1)', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.goForward();
  await openFilters();
  await expect(filters.getByRole('button', { name: 'Überzogen (1)', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.reload();
  await page.evaluate((value) => {
    document.documentElement.dataset['theme'] = value;
  }, theme);
  await expect(search).toHaveValue('Recipient');
  await openFilters();
  await expect(filters.getByRole('button', { name: 'Überzogen (1)', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  if (on && !phoneMenu) await filterMenu.locator('summary').click();
  await filters.getByRole('button', { name: 'Ohne Kategorie (1)', exact: true }).click();
  await closeFilters();
  const missing = page.getByRole('region', { name: 'Buchungen ohne Kategorie' });
  await expect(
    missing.getByRole('link', { name: 'Synthetic missing classification', exact: true }),
  ).toBeVisible();
  await expect(missing).toContainText('−1,50 €');
  await expect(search).toBeDisabled();
  await page.keyboard.press('Control+Shift+H');
  await expect(missing).toContainText('•••');
  await expect(missing).not.toContainText('1,50');
  await page.keyboard.press('Control+Shift+H');
  await clickPlanControl(
    missing.getByRole('link', { name: 'Synthetic missing classification', exact: true }),
  );
  await expect.poll(() => new URL(page.url()).pathname).toBe('/konten/buchungen');
  expect(new URL(page.url()).searchParams.get('buchung')).toBe(ids.missingId);
  await page.goBack();
  await expect(missing).toBeVisible();
  expect(writes).toEqual([]);

  await openFilters();
  await filters.getByRole('button', { name: 'Alle (1)', exact: true }).click();
  await search.fill('');
  await openFilters();
  await filters.getByRole('button', { name: 'Überzogen (1)', exact: true }).click();
  await closeFilters();
  const before = await budget(page);
  expect(
    before.summary.envelopes.find((row) => row.categoryId === ids.donorId)?.availableCents,
  ).toBe(10000);
  expect(
    before.summary.envelopes.find((row) => row.categoryId === ids.recipientId)?.availableCents,
  ).toBe(-3000);
  expect(before.budgetMoney.coverCapCents).toBeGreaterThanOrEqual(3000);
  expect(await balance(page, ids.accountId)).toBe(96850);
  await page.getByLabel('Quelle für alle Überziehungen', { exact: true }).selectOption(ids.donorId);
  const [covered] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/budget/2026-10/move',
    ),
    page.getByRole('button', { name: 'Alle aus Synthetic Donor decken', exact: true }).click(),
  ]);
  expect(covered.status()).toBe(200);
  const result = (await covered.json()) as { groupId: string };
  const after = await budget(page);
  expect(
    after.summary.envelopes.find((row) => row.categoryId === ids.donorId)?.availableCents,
  ).toBe(7000);
  expect(
    after.summary.envelopes.find((row) => row.categoryId === ids.recipientId)?.availableCents,
  ).toBe(0);
  expect(await balance(page, ids.accountId)).toBe(96850);
  expect(writes).toEqual([
    { path: '/api/budget/2026-10/move', body: { coverAll: true, fromId: ids.donorId } },
  ]);
  const opened = openDatabase(databasePath);
  try {
    expect(
      opened.db
        .select()
        .from(schema.auditLog)
        .where(eq(schema.auditLog.groupId, result.groupId))
        .all().length,
    ).toBeGreaterThan(0);
  } finally {
    opened.close();
  }
  await page
    .locator('.toast.is-open')
    .getByRole('button', { name: 'Rückgängig', exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await budget(page)).summary.envelopes.find((row) => row.categoryId === ids.recipientId)
          ?.availableCents,
    )
    .toBe(-3000);
  const restored = await budget(page);
  expect(
    restored.summary.envelopes.find((row) => row.categoryId === ids.donorId)?.availableCents,
  ).toBe(10000);
  expect(await balance(page, ids.accountId)).toBe(96850);
  expect(writes.map((write) => write.path)).toEqual(['/api/budget/2026-10/move', '/api/undo']);
  const evidence = info.outputPath(`plan-filters-${profile}-${theme}.json`);
  await writeFile(
    evidence,
    JSON.stringify(
      {
        viewport: page.viewportSize(),
        profile,
        theme,
        engine: page.context().browser()!.browserType().name(),
        project: info.project.name,
        cover: {
          before: [10000, -3000],
          after: [7000, 0],
          restored: [10000, -3000],
          accountBalanceCents: 96850,
          groupId: result.groupId,
        },
      },
      null,
      2,
    ),
  );
  await info.attach('Plan filter real cover and Undo', {
    path: evidence,
    contentType: 'application/json',
  });
}

for (const profile of ['desktop', 'configured'] as const)
  for (const theme of ['light', 'dark'] as const)
    for (const part of ['controls', 'workflow'] as const) {
      test(
        part === 'controls'
          ? `Plan filters ${profile} ${theme} retain controls, geometry, keyboard and accessibility`
          : `Plan filters ${profile} ${theme} retain search/history, source links and actual cover Undo`,
        async ({ page, request, browser, isolatedLedger, ledgerToday }, info) => {
          const ids = await seed(request, isolatedLedger.origin);
          if (profile === 'configured') {
            const inherited = page.viewportSize();
            expect(inherited).not.toBeNull();
            await page.setViewportSize({ width: 390, height: inherited!.height });
            await scene(page, ids, isolatedLedger.databasePath, profile, theme, info, part);
            return;
          }
          const context = await browser.newContext({
            baseURL: isolatedLedger.origin,
            storageState: isolatedLedger.storageState,
            viewport: { width: 1440, height: 900 },
            isMobile: false,
            hasTouch: false,
            deviceScaleFactor: 1,
            serviceWorkers: 'block',
          });
          try {
            const desktop = await context.newPage();
            await desktop.clock.setFixedTime(new Date(`${ledgerToday}T12:00:00+02:00`));
            await scene(desktop, ids, isolatedLedger.databasePath, profile, theme, info, part);
          } finally {
            await context.close();
          }
        },
      );
    }
