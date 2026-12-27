/**
 * Rendered-state design audit of every route against the seeded sample ledger (synthetic data).
 * Measures what the stylesheet inventory cannot: primary buttons per page, colour of negative
 * amounts, position numbers, link arrows, pills, target sizes, overflow at 390/320 px and axe
 * (WCAG 2.2 A/AA) results. Usage after `VITE_BUDGET_REDESIGN=1 VITE_BUDGET_ASTRA=1 npm run build:e2e`:
 *   npx tsx scripts/design/audit-dom.ts [out=docs/design/inventory/dom-audit.json] [port=4530]
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { AxeBuilder } from '@axe-core/playwright';
import { chromium, request, type Page } from '@playwright/test';
import { bootstrapPasskey } from '../../e2e/bootstrap';
import { E2E_SETUP_TOKEN } from '../../e2e/setup-token';
import { seeds, shape } from './routes';

const root = resolve(import.meta.dirname, '../..');
const outFile = resolve(root, process.argv[2] ?? 'docs/design/inventory/dom-audit.json');
const port = Number(process.argv[3] ?? 4530);
const origin = `http://localhost:${port}`;
const database = join(root, 'test-results/design-audit.sqlite');
const storage = join(root, 'test-results/.auth/design-audit.json');
const NOW = '2026-09-17T08:30:00+02:00';
const MAX_PAGES = 160;

async function settle(page: Page) {
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
}

/** Runs in the page. Everything is read from computed styles of visible elements. */
function measure(touch: boolean) {
  const root = getComputedStyle(document.documentElement);
  const probe = document.createElement('span');
  document.body.append(probe);
  const token = (name: string) => {
    probe.style.color = root.getPropertyValue(name).trim() || 'transparent';
    return getComputedStyle(probe).color;
  };
  const colours = Object.fromEntries(
    ['--primary', '--red', '--minus-ink', '--plus-ink', '--ink', '--ink-2', '--ink-3', '--good', '--warning'].map(
      (name) => [name, token(name)],
    ),
  );
  probe.remove();
  const name = (colour: string) =>
    Object.entries(colours).find(([, value]) => value === colour)?.[0] ?? colour;
  const visible = (el: Element) => {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return (
      box.width > 0 &&
      box.height > 0 &&
      style.visibility !== 'hidden' &&
      style.display !== 'none' &&
      Number(style.opacity) > 0.05
    );
  };
  const text = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  const count = (map: Record<string, number>, key: string) => (map[key] = (map[key] ?? 0) + 1);
  const scope = document.querySelector('main') ?? document.body;
  const all = [...document.body.querySelectorAll<HTMLElement>('*')].filter(visible);

  const interactive = [
    ...document.querySelectorAll<HTMLElement>(
      'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=tab], summary',
    ),
  ].filter(visible);
  const filled = interactive.filter(
    (el) => getComputedStyle(el).backgroundColor === colours['--primary'] && text(el).length > 0,
  );
  const booking = interactive.find((el) => /^\+?\s*Buchung$/.test(text(el)));

  // Leaf text elements: one entry per element that owns a text node.
  const leaves = all.filter((el) =>
    [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? '').trim().length > 0),
  );
  const fontSizes: Record<string, number> = {};
  const fontWeights: Record<string, number> = {};
  const textColours: Record<string, number> = {};
  const negative = { total: 0, byColour: {} as Record<string, number>, hyphenMinus: 0 };
  const redText: string[] = [];
  for (const el of leaves) {
    const style = getComputedStyle(el);
    count(fontSizes, style.fontSize);
    count(fontWeights, style.fontWeight);
    const colour = name(style.color);
    count(textColours, colour);
    const own = text(el);
    if (/^[−–-]\s?\d[\d.,\s]*(€|%)?/.test(own) && /\d/.test(own)) {
      negative.total += 1;
      count(negative.byColour, colour);
      if (own.startsWith('-')) negative.hyphenMinus += 1;
    }
    if ((colour === '--red' || colour === '--minus-ink') && redText.length < 12)
      redText.push(own.slice(0, 40));
  }

  const radii: Record<string, number> = {};
  const shadows: Record<string, number> = {};
  const pills: Record<string, number> = {};
  const balloons: string[] = [];
  for (const el of all) {
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    if (style.borderTopLeftRadius !== '0px' && (style.borderTopWidth !== '0px' || style.backgroundColor !== 'rgba(0, 0, 0, 0)'))
      count(radii, style.borderTopLeftRadius);
    if (style.boxShadow !== 'none') count(shadows, style.boxShadow);
    const round = parseFloat(style.borderTopLeftRadius) >= Math.min(box.width, box.height) / 2 - 0.5;
    const own = text(el);
    if (round && /^\d{1,2}$/.test(own) && box.width <= 32 && Math.abs(box.width - box.height) < 2)
      balloons.push(own);
    else if (round && box.height <= 32 && box.width > box.height * 1.3 && own.length > 0 && own.length < 40 && !el.matches('input, select'))
      count(pills, `${name(style.color)} on ${style.backgroundColor} border ${style.borderTopWidth}`);
  }

  const floor = touch ? 44 : 32;
  const small = { below24: 0, belowRule: 0, examples: [] as string[] };
  for (const el of interactive) {
    const box = el.getBoundingClientRect();
    if (el.matches('a') && getComputedStyle(el).display === 'inline') continue;
    if (box.width < 24 || box.height < 24) small.below24 += 1;
    if (box.width < floor || box.height < floor) {
      small.belowRule += 1;
      if (small.examples.length < 8)
        small.examples.push(
          `${el.tagName.toLowerCase()}.${el.className.toString().split(' ')[0]} ${Math.round(box.width)}x${Math.round(box.height)} "${(el.getAttribute('aria-label') ?? text(el)).slice(0, 24)}"`,
        );
    }
  }

  const links = [...scope.querySelectorAll<HTMLAnchorElement>('a[href]')].filter(visible);
  const arrows = { right: 0, chevron: 0, plain: 0, plainExamples: [] as string[] };
  for (const link of links) {
    const own = text(link);
    if (own.endsWith('→')) arrows.right += 1;
    else if (own.endsWith('›')) arrows.chevron += 1;
    else if (getComputedStyle(link).textDecorationLine.includes('underline')) {
      arrows.plain += 1;
      if (arrows.plainExamples.length < 6) arrows.plainExamples.push(own.slice(0, 30));
    }
  }

  const cards = [...scope.querySelectorAll<HTMLElement>('section, article, .card, table')]
    .filter(visible)
    .map((el) => Math.round(el.getBoundingClientRect().width));
  return {
    h1: [...document.querySelectorAll('h1')].filter(visible).map(text),
    headings: [...document.querySelectorAll('h1,h2,h3,h4')].filter(visible).length,
    primary: filled.map((el) => text(el).slice(0, 30)),
    bookingFilled: booking ? getComputedStyle(booking).backgroundColor === colours['--primary'] : null,
    negative,
    redText,
    textColours,
    fontSizes,
    fontWeights,
    radii,
    shadows: Object.keys(shadows).length,
    shadowValues: shadows,
    pills,
    balloons,
    targets: small,
    arrows,
    details: [...document.querySelectorAll('details')].filter(visible).length,
    tables: [...document.querySelectorAll('table')].filter(visible).length,
    upperHeaders: [...document.querySelectorAll('th')].filter(visible).filter((th) => getComputedStyle(th).textTransform === 'uppercase').length,
    plainHeaders: [...document.querySelectorAll('th')].filter(visible).filter((th) => getComputedStyle(th).textTransform !== 'uppercase' && text(th).length > 0).length,
    mainWidth: Math.round(scope.getBoundingClientRect().width),
    widestBlock: cards.length ? Math.max(...cards) : 0,
    overflowX: document.documentElement.scrollWidth - window.innerWidth,
  };
}

async function main() {
  mkdirSync(join(root, 'test-results/.auth'), { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) rmSync(database + suffix, { force: true });
  execFileSync(
    process.execPath,
    [resolve(root, 'node_modules/tsx/dist/cli.mjs'), 'scripts/db-seed.ts', '--file', database, '--fresh'],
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
      if (await fetch(`${origin}/health`).then((r) => r.ok, () => false)) break;
      if (attempt > 240) throw new Error('Server did not start');
      await new Promise((done) => setTimeout(done, 500));
    }
    const api = await request.newContext({ baseURL: origin });
    await bootstrapPasskey(api, origin, storage);
    await api.dispose();
    const browser = await chromium.launch();
    const open = async (width: number, height: number, mobile: boolean) => {
      const context = await browser.newContext({
        baseURL: origin,
        storageState: storage,
        viewport: { width, height },
        isMobile: mobile,
        hasTouch: mobile,
        colorScheme: 'light',
        reducedMotion: 'reduce',
        locale: 'de-AT',
      });
      // tsx (esbuild keepNames) wraps inner functions of `measure` in `__name`, unknown in the page.
      await context.addInitScript('globalThis.__name = (fn) => fn');
      const page = await context.newPage();
      await page.clock.setFixedTime(new Date(NOW));
      return page;
    };
    const desktop = await open(1440, 900, false);
    const phone = await open(390, 844, true);
    const narrow = await open(320, 640, true);
    const axe = async (page: Page) => {
      const result = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze();
      return result.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.length,
        sample: v.nodes.slice(0, 3).map((n) => ({
          target: n.target.join(' '),
          summary: (n.failureSummary ?? '').replace(/\s+/g, ' ').slice(0, 220),
        })),
      }));
    };

    const queue = [...seeds];
    const seen = new Set<string>();
    const pages: unknown[] = [];
    while (queue.length && pages.length < MAX_PAGES) {
      const path = queue.shift()!;
      if (seen.has(shape(path))) continue;
      seen.add(shape(path));
      await desktop.goto(path);
      await settle(desktop);
      const final = new URL(desktop.url());
      const finalPath = final.pathname + final.search;
      const key = shape(finalPath);
      if (key !== shape(path) && seen.has(key)) {
        pages.push({ path, redirectsTo: finalPath });
        continue;
      }
      seen.add(key);
      const entry: Record<string, unknown> = { shape: key, path, final: finalPath, title: await desktop.title() };
      entry['desktop'] = await desktop.evaluate(measure, false);
      entry['axeDesktop'] = await axe(desktop);
      await phone.goto(finalPath);
      await settle(phone);
      entry['phone'] = await phone.evaluate(measure, true);
      entry['axePhone'] = await axe(phone);
      await narrow.goto(finalPath);
      await settle(narrow);
      entry['overflow320'] = await narrow.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      pages.push(entry);
      const links = await desktop.evaluate(() =>
        [...document.querySelectorAll<HTMLAnchorElement>('a[href]')]
          .map((a) => new URL(a.href, location.href))
          .filter((url) => url.origin === location.origin)
          .map((url) => url.pathname + url.search),
      );
      for (const link of links)
        if (!seen.has(shape(link)) && !/^\/(login|setup|api)/.test(link)) queue.push(link);
      console.log(`${pages.length}\t${finalPath}`);
      mkdirSync(dirname(outFile), { recursive: true });
      writeFileSync(outFile, JSON.stringify(pages, null, 1) + '\n');
    }
    await browser.close();
  } finally {
    server.kill();
  }
}

await main();
