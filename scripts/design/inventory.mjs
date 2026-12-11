// Design inventory (Phase 1 of docs/design/PROGRESS.md). Read-only: lists every hard-coded
// colour, font size, spacing, radius and shadow outside the token files, with file and line.
// Usage: node scripts/design/inventory.mjs  -> docs/design/inventory/*.tsv + summary.json
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const out = join(root, 'docs/design/inventory');
const roots = ['apps/web/src', 'packages/ui/src'];
const tokenFiles = new Set([
  'packages/ui/src/styles/tokens.css',
  'packages/ui/src/styles/scale-tokens.css',
  'packages/ui/src/styles/redesign-tokens.css',
  'packages/ui/src/styles/tailwind-theme.css',
]);

function walk(dir, files = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, files);
    else if (/\.(css|tsx|ts)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) files.push(path);
  }
  return files;
}

const tokenCss = [...tokenFiles].map((f) => readFileSync(join(root, f), 'utf8')).join('\n');
// Light-mode token values only (first definition wins).
const tokens = new Map();
for (const m of tokenCss.matchAll(/(--[\w-]+):\s*([^;]+);/g))
  if (!tokens.has(m[1])) tokens.set(m[1], m[2].trim());

const named = { white: '#ffffff', black: '#000000' };
function toRgb(value) {
  let v = value.toLowerCase();
  if (named[v]) v = named[v];
  let m = /^#([0-9a-f]{3,8})$/.exec(v);
  if (m) {
    let h = m[1];
    if (h.length <= 4) h = [...h].map((c) => c + c).join('');
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
const colourTokens = [...tokens]
  .map(([name, value]) => ({ name, value, rgb: toRgb(value) }))
  .filter((t) => t.rgb);
function nearestColour(value) {
  const rgb = toRgb(value);
  if (!rgb) return ['', ''];
  let best = null;
  for (const t of colourTokens) {
    const d = Math.round(Math.hypot(...rgb.map((c, i) => c - t.rgb[i])));
    if (!best || d < best.d) best = { d, name: t.name };
  }
  return [best.name, String(best.d)];
}
const pxTokens = (prefix) =>
  [...tokens]
    .filter(([n, v]) => n.startsWith(prefix) && /^[\d.]+px$/.test(v))
    .map(([name, v]) => ({ name, px: parseFloat(v) }));
function nearestPx(list, px) {
  let best = null;
  for (const t of list) {
    const d = Math.abs(t.px - px);
    if (!best || d < best.d) best = { d, name: t.name };
  }
  return best ? [best.name, String(best.d)] : ['', ''];
}
const fsTokens = pxTokens('--fs-');
const spaceTokens = pxTokens('--space-');
const radiusTokens = pxTokens('--radius-');

const rows = { color: [], 'font-size': [], spacing: [], radius: [], shadow: [], 'font-weight': [] };
const add = (kind, file, line, property, value, extra = ['', '']) =>
  rows[kind].push([value, file, line, property, ...extra]);

const colourRe = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)|\b(?:white|black)\b/g;
const spacingProps =
  /^(?:padding|margin|gap|row-gap|column-gap|inset|top|right|bottom|left)(?:-[\w-]+)?$/;
const colourProps =
  /^(?:color|background|background-color|border|border-[\w-]*|outline|outline-color|fill|stroke|box-shadow|text-decoration-color|caret-color|accent-color|--[\w-]+)$/;

function scanCss(file, css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  const lineAt = (i) => clean.slice(0, i).split('\n').length;
  for (const m of clean.matchAll(/(?<=^|[;{\s])(--[\w-]+|[a-z-]+)\s*:\s*([^;{}]+)(?=[;}])/gm)) {
    const [, property, raw] = m;
    const value = raw.trim().replace(/\s+/g, ' ');
    const line = lineAt(m.index);
    const literal = value.replace(/var\([^()]*(?:\([^()]*\)[^()]*)*\)/g, ' ');
    if (colourProps.test(property))
      for (const c of literal.match(colourRe) ?? [])
        add('color', file, line, property, c.toLowerCase(), nearestColour(c));
    if (property === 'font-size' || property === 'font')
      for (const s of literal.match(/[\d.]+(?:px|rem|em)\b/g) ?? []) {
        if (property === 'font' && /\/\s*$/.test(literal.slice(0, literal.indexOf(s)))) continue;
        add('font-size', file, line, property, s, nearestPx(fsTokens, parseFloat(s)));
      }
    if (property === 'font-weight' && /^\d+$/.test(literal.trim()))
      add('font-weight', file, line, property, literal.trim());
    if (spacingProps.test(property))
      for (const s of literal.match(/-?[\d.]+(?:px|rem|em)\b/g) ?? []) {
        if (parseFloat(s) === 0) continue;
        add('spacing', file, line, property, s, nearestPx(spaceTokens, Math.abs(parseFloat(s))));
      }
    if (/radius$/.test(property))
      for (const s of literal.match(/[\d.]+(?:px|rem|em|%)/g) ?? []) {
        if (parseFloat(s) === 0) continue;
        add('radius', file, line, property, s, nearestPx(radiusTokens, parseFloat(s)));
      }
    if (property === 'box-shadow' || property === 'filter' || property === 'text-shadow') {
      if (property === 'filter' && !/drop-shadow/.test(value)) continue;
      if (/^(none|inherit|unset)$/.test(value) || /^var\(--[\w-]+\)$/.test(value)) continue;
      add('shadow', file, line, property, value);
    }
    if (/gradient\(/.test(value)) add('shadow', file, line, `${property} (gradient)`, value);
  }
}

function scanTs(file, src) {
  const lines = src.split('\n');
  lines.forEach((text, i) => {
    if (/^\s*(\/\/|\*|import )/.test(text)) return;
    for (const c of text.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b(?![\w-])|rgba?\([\d\s.,%/]+\)/g) ??
      [])
      if (/['"`]/.test(text)) add('color', file, i + 1, 'ts/tsx literal', c.toLowerCase(), nearestColour(c));
    for (const m of text.matchAll(
      /\b(fontSize|padding\w*|margin\w*|gap|borderRadius|boxShadow)\s*[:=]\s*\{?\s*['"]?(-?[\d.]+(?:px|rem|em)?)\b/g,
    )) {
      const kind =
        m[1] === 'fontSize'
          ? 'font-size'
          : m[1] === 'borderRadius'
            ? 'radius'
            : m[1] === 'boxShadow'
              ? 'shadow'
              : 'spacing';
      add(kind, file, i + 1, `${m[1]} (inline)`, m[2]);
    }
  });
}

for (const dir of roots)
  for (const path of walk(join(root, dir))) {
    const file = relative(root, path).replaceAll('\\', '/');
    if (tokenFiles.has(file)) continue;
    const src = readFileSync(path, 'utf8');
    if (file.endsWith('.css')) scanCss(file, src);
    else scanTs(file, src);
  }

mkdirSync(out, { recursive: true });
const summary = {};
for (const [kind, list] of Object.entries(rows)) {
  list.sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true }) || a[1].localeCompare(b[1]) || a[2] - b[2]);
  writeFileSync(
    join(out, `${kind}.tsv`),
    ['value\tfile\tline\tproperty\tnearest_token\tdistance', ...list.map((r) => r.join('\t'))].join('\n') + '\n',
  );
  const clusters = new Map();
  for (const [value, file, , , token, distance] of list) {
    const c = clusters.get(value) ?? { value, count: 0, files: new Set(), token, distance };
    c.count += 1;
    c.files.add(file);
    clusters.set(value, c);
  }
  const byFile = new Map();
  for (const r of list) byFile.set(r[1], (byFile.get(r[1]) ?? 0) + 1);
  summary[kind] = {
    total: list.length,
    distinct: clusters.size,
    values: [...clusters.values()]
      .sort((a, b) => b.count - a.count)
      .map((c) => ({ value: c.value, count: c.count, files: c.files.size, token: c.token, distance: c.distance })),
    files: [...byFile].sort((a, b) => b[1] - a[1]).slice(0, 15),
  };
}
summary.tokenUse = {};
const all = roots
  .flatMap((d) => walk(join(root, d)))
  .filter((p) => p.endsWith('.css'))
  .map((p) => readFileSync(p, 'utf8'))
  .join('\n');
for (const name of tokens.keys()) summary.tokenUse[name] = all.split(`var(${name}`).length - 1;
writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 1) + '\n');
for (const [kind, s] of Object.entries(summary))
  if (s.total !== undefined) console.log(kind.padEnd(12), String(s.total).padStart(6), 'literals,', s.distinct, 'distinct');
