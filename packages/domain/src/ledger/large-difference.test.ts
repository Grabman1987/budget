import { expect, it } from 'vitest';
import { isLargeDifference } from './large-difference';

it.each([
  [0, 0, false],
  [999, 0, false],
  [1_000, 0, true],
  [1_000, 10_000, false],
  [-1_001, 10_000, true],
  [-1_001, -10_000, true],
  [9_999, 1_000_000, false],
  [10_000, 1_000_000, true],
  [-10_000, 1_000_000, true],
])('a difference of %s against a bank balance of %s is large: %s', (difference, bank, large) =>
  expect(isLargeDifference(difference, bank)).toBe(large),
);
