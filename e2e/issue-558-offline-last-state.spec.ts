import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { sampleTest as test, expect } from './sample';

test.use({ serviceWorkers: 'allow' });
// Several cold reloads, offline switches and IndexedDB reads: 90 s was tight on a busy runner.
test.setTimeout(150_000);

const viewCount = (page: Page) =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase | null>((resolve) => {
      const open = indexedDB.open('budget-offline-views', 1);
      // Inspection must never create an empty v1 database before the app creates its stores.
      open.onupgradeneeded = () => open.transaction?.abort();
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => resolve(null);
    });
    if (!db || !db.objectStoreNames.contains('views')) return 0;
    try {
      return await new Promise<number>((resolve, reject) => {
        const request = db.transaction('views', 'readonly').objectStore('views').count();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  });

test('four exact successful reads survive offline reload, stay read-only and wipe on sign-out', async ({
  page,
  context,
}, info) => {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.pathname === '/api/auth/logout')
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      const response = await original(input, init);
      if (!response.ok || (init?.method && init.method !== 'GET')) return response;
      const body = await response.clone().json();
      if (url.pathname === '/api/heute') {
        body.lead.freeCents = 12345;
        body.pace.figures.spentCents = 2468;
        body.balance.actual = [
          { ...(body.balance.actual[0] ?? { day: '2026-09-17' }), balanceCents: 23456 },
          ...body.balance.actual.slice(1),
        ];
        body.pinned = [
          {
            id: 'synthetic-pin',
            name: 'Offline Kategorie',
            icon: null,
            class: 'need',
            availableCents: 1357,
            assignedCents: 2000,
            budgetedCents: 2000,
            spentCents: 643,
            paceMarkCents: 600,
            overspentCents: 0,
          },
        ];
        body.financeCheck = {
          counts: { ok: 1, warn: 7, bad: 0, total: 8, notEvaluated: 0 },
          keyRules: [],
          actionRules: [],
        };
        body.attention.inboxCount = 4;
        body.nextSteps.items = [
          {
            kind: 'overspent',
            urgent: true,
            categoryId: 'synthetic-pin',
            categoryName: 'Offline Kategorie',
            cents: 321,
            count: 1,
          },
        ];
      } else if (url.pathname === '/api/accounts' && !url.search) {
        body.accounts[0].balanceCents = 98765;
        body.accounts[0].valueEurCents = null;
        body.accounts[0].missingFxCurrencies = ['USD'];
      } else if (url.pathname === '/api/budget/2026-09') {
        body.summary.toBeAssignedCents = 4321;
        body.summary.carryInCents = 555;
        body.summary.heldCents = 777;
        body.summary.uncoveredCents = 888;
        body.summary.cashOverspentCents = 999;
        body.summary.unclassified = {
          count: 2,
          inflowCents: 123,
          outflowCents: -456,
          netCents: -333,
        };
      } else if (
        url.pathname === '/api/bookings' &&
        !url.searchParams.has('accountId') &&
        body.items.length
      )
        body.items[0] = { ...body.items[0], amountCents: -6789, payeeName: 'Offline Stub' };
      else return response;
      return new Response(JSON.stringify(body), {
        status: response.status,
        headers: { 'content-type': 'application/json' },
      });
    };
  });
  const stored = () =>
    page.evaluate(async () => {
      const db = await new Promise<IDBDatabase | null>((resolve) => {
        const open = indexedDB.open('budget-offline-views', 1);
        open.onupgradeneeded = () => open.transaction?.abort();
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => resolve(null);
      });
      if (!db || !db.objectStoreNames.contains('views')) return {};
      try {
        return await new Promise<Record<string, { key: string; data: unknown }>>(
          (resolve, reject) => {
            const tx = db.transaction('views', 'readonly');
            const get = tx.objectStore('views').getAll();
            get.onsuccess = () =>
              resolve(Object.fromEntries(get.result.map((row) => [row.kind, row])));
            get.onerror = () => reject(get.error);
          },
        );
      } finally {
        db.close();
      }
    });
  for (const [path, kind] of [
    ['/', 'heute'],
    ['/konten', 'accounts'],
    ['/plan/monat', 'plan'],
    ['/konten/buchungen', 'bookings'],
  ] as const) {
    await page.goto(path);
    // A navigation before the primary GET succeeds cancels its snapshot.
    await expect.poll(async () => Object.keys(await stored())).toContain(kind);
  }
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), {
      // Install, activate and claim can take longer than 5 s on a busy runner.
      timeout: 20_000,
    })
    .toBe(true);
  await expect
    .poll(async () => Object.keys(await stored()).sort())
    .toEqual(['accounts', 'bookings', 'heute', 'plan']);
  const before = await stored();
  expect((before.heute!.data as { lead: { freeCents: number } }).lead.freeCents).toBe(12345);
  expect(
    (before.accounts!.data as { accounts: { balanceCents: number }[] }).accounts[0]!.balanceCents,
  ).toBe(98765);
  expect(
    (before.plan!.data as { summary: { toBeAssignedCents: number } }).summary.toBeAssignedCents,
  ).toBe(4321);
  expect(
    (before.bookings!.data as { items: { amountCents: number }[] }).items[0]!.amountCents,
  ).toBe(-6789);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Budget ist offline' })).toBeVisible();
  await expect(page.getByText('Offline Stub')).toBeVisible();
  await page.getByRole('button', { name: 'Heute', exact: true }).click();
  await expect(page.getByText('123,45 €')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Heute' })).toContainText('24,68 €');
  await expect(page.getByRole('region', { name: 'Heute' })).toContainText('234,56 €');
  await expect(page.getByRole('region', { name: 'Heute' })).toContainText('Offline Kategorie');
  await expect(page.getByRole('region', { name: 'Heute' })).toContainText('7 Hinweise');
  await expect(page.getByRole('region', { name: 'Heute' })).toContainText('Posteingang');
  await page.getByRole('button', { name: 'Kontensalden' }).click();
  await expect(page.getByText('987,65 €')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Kontensalden' })).toContainText(
    'EUR-Wert unbekannt',
  );
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await expect(page.getByText('43,21 €')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Plan des laufenden Monats' })).toContainText(
    '5,55 €',
  );
  await expect(page.getByRole('region', { name: 'Plan des laufenden Monats' })).toContainText(
    '7,77 €',
  );
  await expect(page.getByRole('region', { name: 'Plan des laufenden Monats' })).toContainText(
    '8,88 €',
  );
  await expect(page.getByRole('region', { name: 'Plan des laufenden Monats' })).toContainText(
    '9,99 €',
  );
  await expect(page.getByRole('region', { name: 'Plan des laufenden Monats' })).toContainText(
    'Nicht klassifiziert',
  );
  await expect(page.getByText(/Stand vom .+/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Konto anlegen' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Buchung erfassen' })).toBeVisible();
  for (const scheme of ['light', 'dark']) {
    await page.evaluate(
      (value) => document.documentElement.setAttribute('data-theme', value),
      scheme,
    );
    for (const [name, label] of [
      ['heute', 'Heute'],
      ['accounts', 'Kontensalden'],
      ['plan', 'Plan'],
      ['bookings', 'Letzte Buchungen'],
    ] as const) {
      await page.getByRole('button', { name: label, exact: true }).click();
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      for (const button of await page.locator('.offline-nav button').all())
        // 44 px on touch, 36 px for the mouse.
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(
          info.project.name === 'desktop' ? 36 : 44,
        );
      await page.screenshot({
        path: `test-results/offline-558-${info.project.name}-${name}-${scheme}.png`,
        fullPage: true,
        // Keep the complete long read-only view within WebKit's device-pixel image limit.
        scale: 'css',
      });
    }
  }

  await context.setOffline(false);
  await page.goto('/einstellungen/sicherheit');
  await page.getByRole('button', { name: 'Abmelden' }).click();
  await expect.poll(async () => Object.keys(await stored())).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('budget-offline-read-epoch'))).toBeNull();
});

test('a successful read held across another tab’s sign-out cannot repopulate the cleared store', async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      const response = await original(input, init);
      if (url.pathname === '/api/heute' && response.ok) {
        await new Promise<void>((resolve) => {
          (
            window as Window & { releaseHeldRead?: () => void; heldRead?: boolean }
          ).releaseHeldRead = resolve;
          (window as Window & { heldRead?: boolean }).heldRead = true;
        });
      }
      return response;
    };
  });
  await page.goto('/');
  await expect
    .poll(() => page.evaluate(() => (window as Window & { heldRead?: boolean }).heldRead))
    .toBe(true);
  const other = await context.newPage();
  await other.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      return url.pathname === '/api/auth/logout'
        ? Promise.resolve(
            new Response('{"ok":true}', {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          )
        : original(input, init);
    };
  });
  await other.goto('/einstellungen/sicherheit');
  await other.getByRole('button', { name: 'Abmelden' }).click();
  await expect
    .poll(() => other.evaluate(() => localStorage.getItem('budget-offline-read-epoch')))
    .toBeNull();
  await page.evaluate(() =>
    (window as Window & { releaseHeldRead?: () => void }).releaseHeldRead?.(),
  );
  await expect.poll(() => viewCount(other)).toBe(0);
  await other.close();
});

test('failed server logout still physically wipes snapshots and keeps its error visible', async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      return url.pathname === '/api/auth/logout'
        ? Promise.resolve(
            new Response('{"error":"synthetic_failure"}', {
              status: 500,
              headers: { 'content-type': 'application/json' },
            }),
          )
        : original(input, init);
    };
  });
  await page.goto('/');
  await expect.poll(() => viewCount(page)).toBeGreaterThan(0);
  await page.goto('/einstellungen/sicherheit');
  await page.getByRole('button', { name: 'Abmelden' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect.poll(() => viewCount(page)).toBe(0);
  expect(await page.evaluate(() => localStorage.getItem('budget-offline-read-epoch'))).toBeNull();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), {
      // Install, activate and claim can take longer than 5 s on a busy runner.
      timeout: 20_000,
    })
    .toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText('Für diese Seite brauchst du eine Verbindung.')).toBeVisible();
  expect(await viewCount(page)).toBe(0);
});

test('a native database open released after logout cannot restore an old read', async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    type RaceWindow = Window & {
      holdNextOpen?: boolean;
      heldOpen?: boolean;
      releaseHeldOpen?: () => void;
    };
    const state = window as RaceWindow;
    const nativeOpen = indexedDB.open.bind(indexedDB);
    indexedDB.open = ((name: string, version?: number) => {
      const request = nativeOpen(name, version);
      if (name === 'budget-offline-views' && state.holdNextOpen) {
        state.holdNextOpen = false;
        let handler: ((event: Event) => void) | null = null;
        Object.defineProperty(request, 'onsuccess', {
          configurable: true,
          get: () => handler,
          set: (next: (event: Event) => void) => {
            handler = next;
          },
        });
        request.addEventListener(
          'success',
          (event) => {
            state.heldOpen = true;
            state.releaseHeldOpen = () => handler?.(event);
          },
          { once: true },
        );
      }
      return request;
    }) as typeof indexedDB.open;
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      const response = await original(input, init);
      if (url.pathname === '/api/heute' && response.ok) state.holdNextOpen = true;
      return response;
    };
  });
  await page.goto('/');
  await expect
    .poll(() => page.evaluate(() => (window as Window & { heldOpen?: boolean }).heldOpen))
    .toBe(true);
  const other = await context.newPage();
  await other.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      return url.pathname === '/api/auth/logout'
        ? Promise.resolve(
            new Response('{"ok":true}', {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          )
        : original(input, init);
    };
  });
  await other.goto('/einstellungen/sicherheit');
  await other.getByRole('button', { name: 'Abmelden' }).click();
  await expect
    .poll(() => other.evaluate(() => localStorage.getItem('budget-offline-read-epoch')))
    .toBeNull();
  await page.evaluate(() =>
    (window as Window & { releaseHeldOpen?: () => void }).releaseHeldOpen?.(),
  );
  await expect.poll(() => viewCount(other)).toBe(0);
  await other.close();
});

test('failed clear leaves old raw rows unreadable after sign-out and cold reload', async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      return url.pathname === '/api/auth/logout'
        ? Promise.resolve(
            new Response('{"ok":true}', {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          )
        : original(input, init);
    };
  });
  await page.goto('/');
  await expect.poll(() => viewCount(page)).toBeGreaterThan(0);
  expect(await page.evaluate(() => localStorage.getItem('budget-offline-read-epoch'))).toBeTruthy();
  await page.goto('/einstellungen/sicherheit');
  await page.evaluate(() => {
    const nativeClear = IDBObjectStore.prototype.clear;
    IDBObjectStore.prototype.clear = function () {
      if (this.name === 'views') {
        (window as Window & { blockedSnapshotClear?: boolean }).blockedSnapshotClear = true;
        throw new DOMException('synthetic blocked clear', 'UnknownError');
      }
      return nativeClear.call(this);
    };
  });
  await page.getByRole('button', { name: 'Abmelden' }).click();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('budget-offline-read-epoch')))
    .toBeNull();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as Window & { blockedSnapshotClear?: boolean }).blockedSnapshotClear,
      ),
    )
    .toBe(true);
  expect(await viewCount(page)).toBeGreaterThan(0);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), {
      // Install, activate and claim can take longer than 5 s on a busy runner.
      timeout: 20_000,
    })
    .toBe(true);
  await context.setOffline(true);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Budget ist offline' })).toBeVisible();
  await expect(page.getByText('Kein gespeicherter Abruf vorhanden.')).toBeVisible();
  expect(await viewCount(page)).toBeGreaterThan(0);
  expect(await page.evaluate(() => localStorage.getItem('budget-offline-read-epoch'))).toBeNull();
});

test('quota failure during authenticated grant leaves no offline read permission', async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    const nativeSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === 'budget-offline-read-epoch') {
        (window as Window & { failedReadGrant?: boolean }).failedReadGrant = true;
        throw new DOMException('synthetic quota', 'QuotaExceededError');
      }
      return nativeSetItem.call(this, key, value);
    };
  });
  await page.goto('/');
  await expect
    .poll(() =>
      page.evaluate(() => (window as Window & { failedReadGrant?: boolean }).failedReadGrant),
    )
    .toBe(true);
  expect(await page.evaluate(() => localStorage.getItem('budget-offline-read-epoch'))).toBeNull();
  expect(await viewCount(page)).toBe(0);
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), {
      // Install, activate and claim can take longer than 5 s on a busy runner.
      timeout: 20_000,
    })
    .toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Budget ist offline' })).toBeVisible();
  await expect(page.getByText('Kein gespeicherter Abruf vorhanden.')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('budget-offline-read-epoch'))).toBeNull();
});

test('401 on a mounted financial view revokes snapshots before offline reload', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await expect.poll(() => viewCount(page)).toBeGreaterThan(0);
  await page.evaluate(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.pathname === '/api/heute') {
        (window as Window & { sawMounted401?: boolean }).sawMounted401 = true;
        return Promise.resolve(
          new Response('{"error":"unauthorized"}', {
            status: 401,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return original(input, init);
    };
  });
  const month = page
    .getByRole('group', { name: 'Zeitraum' })
    .getByRole('button', { name: 'Monat' });
  const payday = page
    .getByRole('group', { name: 'Zeitraum' })
    .getByRole('button', { name: 'Bis Gehalt' });
  if ((await month.getAttribute('aria-pressed')) === 'true') await payday.click();
  else await month.click();
  await expect
    .poll(() => page.evaluate(() => (window as Window & { sawMounted401?: boolean }).sawMounted401))
    .toBe(true);
  try {
    await expect(page.getByRole('heading', { name: 'Sitzung beendet' })).toBeVisible();
  } catch (error) {
    console.log(
      'Mounted-401 diagnostic',
      await page.evaluate(() => ({
        path: location.pathname,
        headings: [...document.querySelectorAll('h1,h2')].map((node) => node.textContent),
        permissionPresent: localStorage.getItem('budget-offline-read-epoch') !== null,
        liveHidden: document.querySelector('.pwa-live')?.hasAttribute('hidden'),
      })),
    );
    throw error;
  }
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('budget-offline-read-epoch')))
    .toBeNull();
  await expect.poll(() => viewCount(page)).toBe(0);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), {
      // Install, activate and claim can take longer than 5 s on a busy runner.
      timeout: 20_000,
    })
    .toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText('Kein gespeicherter Abruf vorhanden.')).toBeVisible();
});

test('known signed-out status on the login page clears the prior offline view', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await expect.poll(() => viewCount(page)).toBeGreaterThan(0);
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.pathname === '/api/auth/status') {
        (window as Window & { sawFalseAuthStatus?: boolean }).sawFalseAuthStatus = true;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              setupRequired: false,
              authenticated: false,
              stepUpValidUntil: null,
              viaRecovery: false,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      return original(input, init);
    };
  });
  await page.goto('/login');
  await expect
    .poll(() =>
      page.evaluate(() => (window as Window & { sawFalseAuthStatus?: boolean }).sawFalseAuthStatus),
    )
    .toBe(true);
  try {
    await expect(page.getByRole('heading', { name: 'Anmelden' })).toBeVisible();
  } catch (error) {
    console.log(
      'Known-false login diagnostic',
      await page.evaluate(() => ({
        path: location.pathname,
        headings: [...document.querySelectorAll('h1,h2')].map((node) => node.textContent),
        permissionPresent: localStorage.getItem('budget-offline-read-epoch') !== null,
        liveHidden: document.querySelector('.pwa-live')?.hasAttribute('hidden'),
      })),
    );
    throw error;
  }
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('budget-offline-read-epoch')))
    .toBeNull();
  await expect.poll(() => viewCount(page)).toBe(0);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), {
      // Install, activate and claim can take longer than 5 s on a busy runner.
      timeout: 20_000,
    })
    .toBe(true);
  await context.setOffline(true);
  await page.goto('/');
  await expect(page.getByText('Kein gespeicherter Abruf vorhanden.')).toBeVisible();
});

test('another tab signing out removes an already visible offline view immediately', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await expect.poll(() => viewCount(page)).toBeGreaterThan(0);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    window.dispatchEvent(new Event('offline'));
  });
  const view = page.getByRole('region', { name: 'Heute' });
  await expect(view.getByText(/Stand vom/)).toBeVisible();
  const other = await context.newPage();
  await other.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      return url.pathname === '/api/auth/logout'
        ? Promise.resolve(
            new Response('{"ok":true}', {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          )
        : original(input, init);
    };
  });
  await other.goto('/einstellungen/sicherheit');
  await other.getByRole('button', { name: 'Abmelden' }).click();
  await expect(view.getByText('Kein gespeicherter Abruf vorhanden.')).toBeVisible();
  await expect(view.getByText(/Stand vom/)).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('budget-offline-read-epoch')))
    .toBeNull();
  await expect.poll(() => viewCount(page)).toBe(0);
  await other.close();
});
