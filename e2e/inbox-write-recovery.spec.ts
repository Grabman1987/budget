import { expect } from '@playwright/test';
import { createBooking, openDatabase } from '@budget/db';
import { test } from './isolated-ledger';
import { redesignLoaded } from './ledger-helpers';

test('a stalled bank edit times out without locking another row', async ({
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
    name: 'Konto A',
    type: 'checking',
    openingDate: '2026-09-01',
  });
  const { group } = await post('/categories/groups', { name: 'Gruppe A' });
  await post('/categories', { name: 'Kategorie A', class: 'need', groupId: group.id });
  const { db, close } = openDatabase(databasePath);
  let bookingId: string;
  try {
    const ids = ['Händler X', 'Händler Y'].map((memo) =>
      createBooking(
        db,
        {
          accountId: account.id,
          date: '2026-10-02',
          amountCents: -1234,
          memo,
          source: 'bank',
          status: 'pending',
          splits: [{ amountCents: -1234 }],
        },
        { actor: 'test' },
      ),
    );
    bookingId = ids[0]!;
  } finally {
    close();
  }
  await page.clock.install();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const path = '**/api/bookings/' + bookingId;
  await page.route(path, async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    await held;
    await route.abort().catch(() => undefined);
  });

  try {
    await page.goto('/konten/pruefen');
    test.skip(!(await redesignLoaded(page)), 'Inline category selection requires the redesign.');
    const first = page.getByTestId('inbox-row').filter({ hasText: 'Händler X' });
    const second = page.getByTestId('inbox-row').filter({ hasText: 'Händler Y' });
    await first.getByRole('button', { name: /Kategorie wählen/ }).click();
    await page.getByRole('option', { name: 'Kategorie A', exact: true }).click();
    const confirm = first.getByRole('button', { name: /^Vorschlag bestätigen/ });
    const patch = page.waitForRequest(
      (req) => req.method() === 'PATCH' && req.url().endsWith('/api/bookings/' + bookingId),
    );
    await first.getByRole('button', { name: 'Übernehmen', exact: true }).click();
    const initialRequest = await patch;
    await expect(confirm).toBeDisabled();
    await expect(second.getByRole('button', { name: /Kategorie wählen/ })).toBeEnabled();

    await page.clock.fastForward(20_001);
    await expect(
      page.locator('.toast.is-open').getByText(/Zeitlimit für die Anfrage/),
    ).toBeVisible();
    await expect(first.getByText('Wartet auf Verbindung')).toBeVisible();
    await expect(confirm).toBeEnabled();

    release();
    await page.unroute(path);
    const retried = page.waitForResponse(
      (res) =>
        res.request().method() === 'PATCH' && res.url().endsWith('/api/bookings/' + bookingId),
    );
    await page.evaluate(() => {
      // The foreground retry must work even when the browser still reports offline.
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const retry = await retried;
    expect(retry.ok()).toBe(true);
    const key = initialRequest.headers()['idempotency-key'];
    expect(key).toBeTruthy();
    expect(retry.request().headers()['idempotency-key']).toBe(key);
    await expect(first).toHaveCount(0);
  } finally {
    release();
  }
});
