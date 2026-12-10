import { expect, test } from 'vitest';
import { countLiterals, literalKinds } from './check-literals.mjs';

test('tokens, hairlines and calc() are not literals', () => {
  expect(literalKinds('padding', 'var(--space-sm) var(--space-lg)')).toEqual([]);
  expect(literalKinds('color', 'var(--ink, #000)')).toEqual([]);
  expect(literalKinds('margin', '0 1px')).toEqual([]);
  expect(literalKinds('gap', 'calc(var(--space-sm) + 3px)')).toEqual([]);
  expect(literalKinds('--local', '12px')).toEqual([]);
});

test('each kind of hard-coded design value is counted', () => {
  expect(literalKinds('color', '#1a2b3c')).toEqual(['colour']);
  expect(literalKinds('background', 'rgba(0, 0, 0, 0.1)')).toEqual(['colour']);
  expect(literalKinds('font-size', '13px')).toEqual(['font-size']);
  expect(literalKinds('font-weight', '620')).toEqual(['font-weight']);
  expect(literalKinds('padding', '8px var(--space-lg)')).toEqual(['spacing']);
  expect(literalKinds('border-radius', '6px')).toEqual(['radius']);
  expect(literalKinds('box-shadow', '0 1px 2px #0003')).toEqual(['colour', 'shadow']);
  expect(countLiterals('.a { color: #fff; /* gap: 8px; */ gap: 8px }\n.b { gap: var(--space-sm); }')).toBe(2);
});
