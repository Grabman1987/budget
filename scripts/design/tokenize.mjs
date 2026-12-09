/**
 * Replaces literals that have an exact token with that token (docs/design/BLUEPRINT.md §2).
 * Usage: node scripts/design/tokenize.mjs <file.css> [...]
 * Spacing and radius replacements are render-neutral. Font weights without a token fold to the
 * nearest of the four weights (450 -> 400; 520 -> 500; 550, 560, 580 -> 600; 620, 650, 700 -> 640).
 * Off-scale spacing, negative values and anything inside calc() or var() stay for a manual pass.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const SPACE = {
  2: '2', 4: 'xs', 6: '6', 8: 'sm', 10: '10', 12: 'md', 16: 'lg', 20: '20', 24: 'xl', 32: 'gutter',
  44: 'section',
};
const RADIUS = { '4px': 'xs', '8px': 'sm', '12px': 'sheet', '999px': 'pill', '50%': 'round' };
const WEIGHT = {
  400: 'regular', 450: 'regular', 500: 'medium', 520: 'medium', 550: 'semibold', 560: 'semibold',
  580: 'semibold', 600: 'semibold', 620: 'strong', 640: 'strong', 650: 'strong', 700: 'strong',
};
const SPACING_PROPERTY =
  /^(padding|margin)(-(top|right|bottom|left|inline|block)(-(start|end))?)?$|^(row-|column-)?gap$/;

let total = 0;
for (const file of process.argv.slice(2)) {
  let count = 0;
  const css = readFileSync(file, 'utf8').replace(
    /^(\s*)([a-z-]+):\s*([^;{}]+);/gm,
    (line, indent, property, value) => {
      if (/calc\(|var\(/.test(value)) return line;
      let next = value;
      if (SPACING_PROPERTY.test(property))
        next = value
          .split(/\s+/)
          .map((part) => {
            const px = /^(\d+)px$/.exec(part)?.[1];
            return px && SPACE[px] ? `var(--space-${SPACE[px]})` : part;
          })
          .join(' ');
      else if (property === 'border-radius' && RADIUS[value.trim()])
        next = `var(--radius-${RADIUS[value.trim()]})`;
      else if (property === 'font-weight' && WEIGHT[value.trim()])
        next = `var(--fw-${WEIGHT[value.trim()]})`;
      if (next === value) return line;
      count += 1;
      return `${indent}${property}: ${next};`;
    },
  );
  writeFileSync(file, css);
  total += count;
  console.log(`${count}\t${file}`);
}
console.log(`${total}\ttotal`);
