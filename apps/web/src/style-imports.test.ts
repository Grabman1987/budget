import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { expect, it } from 'vitest';

const src = resolve(import.meta.dirname);

// A lazy second copy sits outside the cascade layers and beats the page's own rules: after a visit to
// Kontakte the capture dialog fell apart until the next reload.
it('loads a style file of styles.css only there', () => {
  const layered = new Set(
    [...readFileSync(join(src, 'styles.css'), 'utf8').matchAll(/@import '(\.\/[^']+)'/g)].map(
      (match) => resolve(src, match[1]!),
    ),
  );
  expect(layered.size).toBeGreaterThan(5);
  const again = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file))
    .flatMap((file) =>
      [...readFileSync(join(src, file), 'utf8').matchAll(/^import '(\.[^']+\.css)';/gm)]
        .map((match) => resolve(src, dirname(file), match[1]!))
        .filter((css) => layered.has(css))
        .map((css) => `${file} -> ${basename(css)}`),
    );
  expect(again).toEqual([]);
});
