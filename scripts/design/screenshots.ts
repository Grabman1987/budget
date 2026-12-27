/**
 * Design screenshots of every route against the seeded sample ledger (synthetic data only).
 * Usage: VITE_BUDGET_REDESIGN=1 VITE_BUDGET_ASTRA=1 npm run build:e2e, then
 *   npx tsx scripts/design/screenshots.ts [outDir=docs/design/before] [port=4520] [routes]
 * `routes` (comma-separated paths) captures only these pages and does not follow links.
 * Writes <route>-1440.png and <route>-390.png plus routes.json. Never point this at a real ledger.
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, request, type Page } from '@playwright/test';
import { bootstrapPasskey } from '../../e2e/bootstrap';
import { E2E_SETUP_TOKEN } from '../../e2e/setup-token';
import { seeds, shape } from './routes';

const root = resolve(import.meta.dirname, '../..');
const outDir = resolve(root, process.argv[2] ?? 'docs/design/before');
const port = Number(process.argv[3] ?? 4520);
const origin = `http://localhost:${port}`;
const database = join(root, 'test-results/design-shots.sqlite');
const storage = join(root, 'test-results/.auth/design-shots.json');
const NOW = '2026-09-17T08:30:00+02:00';
const MAX_PAGES = 160;
const only = process.argv[4]?.split(',').filter(Boolean);

const fileName = (key: string) =>
  (key === '/' ? 'heute' : key.replace(/^\//, ''))
    .replace(/\$/g, 'detail')
    .replace(/[/?&=]+/g, '_')
    .replace(/[^\w.-]/g, '');

async function settle(page: Page) {
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(350);
}

async function main() {
  mkdirSync(join(root, 'test-results/.auth'), { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) rmSync(database + suffix, { force: true });
  execFileSync(
    process.execPath,
    [
      resolve(root, 'node_modules/tsx/dist/cli.mjs'),
      'scripts/db-seed.ts',
      '--file',
      database,
      '--fresh',
    ],
    { cwd: root, stdio: 'inherit' },
  );
  const server = spawn(process.execPath, ['apps/server/dist/index.js'], {
    cwd: root,
    stdio: 'ignore',
    env: {
      ...process.env,
      PORT: String(port),
      ENABLE_BANKING_APP_ID: '',
      DROPBOX_PAYSLIP_ROOT: '',
      BUDGET_BANK_SYNC_DAILY: '0',
      WEB_DIR: 'apps/web/dist',
      DATABASE_PATH: database,
      BUDGET_ORIGIN: origin,
      BUDGET_SETUP_TOKEN: E2E_SETUP_TOKEN,
      BUDGET_TODAY: NOW.slice(0, 10),
    },
  });
  try {
    for (let attempt = 0; ; attempt += 1) {
      const up = await fetch(`${origin}/health`).then(
        (r) => r.ok,
        () => false,
      );
      if (up) break;
      if (attempt > 240) throw new Error('Server did not start');
      await new Promise((done) => setTimeout(done, 500));
    }
    const api = await request.newContext({ baseURL: origin });
    await bootstrapPasskey(api, origin, storage);
    await api.dispose();

    const browser = await chromium.launch();
    const context = (width: number, height: number, mobile: boolean) =>
      browser.newContext({
        baseURL: origin,
        storageState: storage,
        viewport: { width, height },
        isMobile: mobile,
        hasTouch: mobile,
        colorScheme: 'light',
        reducedMotion: 'reduce',
        locale: 'de-AT',
      });
    const desktop = await (await context(1440, 900, false)).newPage();
    const phone = await (await context(390, 844, true)).newPage();
    for (const page of [desktop, phone]) await page.clock.setFixedTime(new Date(NOW));

    mkdirSync(outDir, { recursive: true });
    const queue = [...(only ?? seeds)];
    const seen = new Map<string, { path: string; final: string; title: string; file: string }>();
    while (queue.length && seen.size < MAX_PAGES) {
      const path = queue.shift()!;
      if (seen.has(shape(path))) continue;
      await desktop.goto(path);
      await settle(desktop);
      const final = new URL(desktop.url());
      const finalPath = final.pathname + final.search;
      const key = shape(finalPath);
      if (seen.has(key)) {
        seen.set(shape(path), { ...seen.get(key)!, path });
        continue;
      }
      const file = fileName(key);
      const title = await desktop.title();
      seen.set(key, { path, final: finalPath, title, file });
      if (shape(path) !== key) seen.set(shape(path), { path, final: finalPath, title, file });
      await desktop.screenshot({ path: join(outDir, `${file}-1440.png`), fullPage: true });
      await phone.goto(finalPath);
      await settle(phone);
      await phone.screenshot({ path: join(outDir, `${file}-390.png`), fullPage: true });
      const links = await desktop.evaluate(() =>
        [...document.querySelectorAll<HTMLAnchorElement>('a[href]')]
          .map((a) => new URL(a.href, location.href))
          .filter((url) => url.origin === location.origin)
          .map((url) => url.pathname + url.search),
      );
      for (const link of only ? [] : links)
        if (!seen.has(shape(link)) && !/^\/(login|setup|api)/.test(link)) queue.push(link);
      console.log(`${seen.size}\t${finalPath}\t${title}`);
    }
    writeFileSync(
      join(outDir, 'routes.json'),
      JSON.stringify(
        [...seen].map(([key, value]) => ({ shape: key, ...value })),
        null,
        1,
      ) + '\n',
    );
    await browser.close();
  } finally {
    server.kill();
  }
}

await main();
