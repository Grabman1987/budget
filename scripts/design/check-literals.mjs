/**
 * Ratchet against hard-coded design values (docs/design/BLUEPRINT.md §2).
 *
 * Counts colour, font-size, font-weight, spacing, radius and shadow literals per stylesheet and
 * compares them with scripts/design/literal-baseline.json. A file may never hold more literals
 * than its baseline; a new stylesheet starts at zero. Use a token instead, or run
 * `node scripts/design/tokenize.mjs <file>` for the exact matches.
 *
 * Usage: node scripts/design/check-literals.mjs            check
 *        node scripts/design/check-literals.mjs --update   lower the baseline after a clean-up
 *        … --update --init                                 rebuild it after merging main (review the diff)
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const baselineFile = join(root, 'scripts/design/literal-baseline.json');
const ROOTS = ['apps/web/src', 'packages/ui/src'];
// Token sources define the values; everything else must reference them.
const TOKEN_FILE = /tokens\.css$/;

const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\(/i;
const LENGTH = /(?<![\w.-])\d*\.?\d+(?:px|rem|em)\b/;
const SPACING =
  /^(padding|margin)(-(top|right|bottom|left|inline|block)(-(start|end))?)?$|^(row-|column-)?gap$/;

/** Kinds of literal a declaration holds; values inside var() fallbacks and calc() are ignored. */
export function literalKinds(property, value) {
  if (property.startsWith('--')) return [];
  const bare = value.replace(/var\([^()]*(?:\([^()]*\)[^()]*)*\)/g, '').replace(/url\([^)]*\)/g, '');
  const kinds = [];
  if (COLOUR.test(bare)) kinds.push('colour');
  if (/calc\(/.test(bare)) return kinds;
  if (property === 'font-size' && LENGTH.test(bare)) kinds.push('font-size');
  if (property === 'font-weight' && /\b\d{3}\b/.test(bare)) kinds.push('font-weight');
  // 0 and 1px hairline offsets carry no scale decision.
  if (SPACING.test(property) && /(?<![\w.-])(?:[2-9]|\d{2,})px\b/.test(bare)) kinds.push('spacing');
  if (property === 'border-radius' && /\d(?:px|%)/.test(bare)) kinds.push('radius');
  if (property === 'box-shadow' && LENGTH.test(bare)) kinds.push('shadow');
  return kinds;
}

export function countLiterals(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let count = 0;
  for (const m of clean.matchAll(/(?:^|[;{])\s*([a-z-]+)\s*:\s*([^;{}]+)/g))
    count += literalKinds(m[1], m[2]).length;
  return count;
}

function stylesheets(dir) {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return stylesheets(path);
    return entry.name.endsWith('.css') && !TOKEN_FILE.test(entry.name) ? [path] : [];
  });
}

if (process.argv[1] && relative(process.argv[1], fileURLToPath(import.meta.url)) === '') {
  const counts = Object.fromEntries(
    ROOTS.flatMap(stylesheets)
      .sort()
      .map((file) => [file, countLiterals(readFileSync(join(root, file), 'utf8'))])
      .filter(([, count]) => count > 0),
  );
  if (process.argv.includes('--update')) {
    const old = JSON.parse(readFileSync(baselineFile, 'utf8'));
    const raised = Object.entries(counts).filter(([file, count]) => count > (old[file] ?? 0));
    if (raised.length > 0 && !process.argv.includes('--init')) {
      console.error(`Refusing to raise the baseline: ${raised.map(([file]) => file).join(', ')}`);
      process.exit(1);
    }
    writeFileSync(baselineFile, `${JSON.stringify(counts, null, 2)}\n`);
    console.log(`Baseline written: ${Object.keys(counts).length} files.`);
  } else {
    const baseline = JSON.parse(readFileSync(baselineFile, 'utf8'));
    const worse = Object.entries(counts).filter(([file, count]) => count > (baseline[file] ?? 0));
    for (const [file, count] of worse)
      console.error(`${file}: ${count} hard-coded design values, baseline ${baseline[file] ?? 0}`);
    if (worse.length > 0) {
      console.error(
        'Use tokens (docs/design/BLUEPRINT.md §2) or scripts/design/tokenize.mjs. Never raise the baseline.',
      );
      process.exit(1);
    }
    const better = Object.keys(baseline).filter((file) => (counts[file] ?? 0) < baseline[file]);
    console.log(
      better.length > 0
        ? `No new hard-coded design values. ${better.length} files are below their baseline: run with --update.`
        : 'No new hard-coded design values.',
    );
  }
}
