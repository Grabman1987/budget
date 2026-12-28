import { expect, it } from 'vitest';
import { distributionRhythmLabel, expectedDistribution } from './expected-distribution';

const QUARTERLY = ['2026-01-15', '2026-04-14', '2026-07-16'];
const ask = (today: string, over: Partial<Parameters<typeof expectedDistribution>[0]> = {}) =>
  expectedDistribution(
    {
      securityKind: 'etf',
      unitsE8: () => 100_000_000,
      dividendDays: QUARTERLY,
      arrivedDays: over.dividendDays ?? QUARTERLY,
      incomeDays: [],
      ...over,
    },
    today,
  );

it.each([
  [['2026-06-30', '2026-07-31', '2026-08-31'], '2026-09-30', 1, 'monatlich'],
  [QUARTERLY, '2026-10-16', 3, 'vierteljährlich'],
  [['2025-04-10', '2025-10-25', '2026-04-12'], '2026-10-12', 6, 'halbjährlich'],
  [['2023-10-01', '2024-10-15', '2025-10-02'], '2026-10-02', 12, 'jährlich'],
] as const)(
  'expects the next payment after %j on %s',
  (dividendDays, expectedDay, months, label) => {
    // Not yet on the day itself.
    expect(ask(expectedDay, { dividendDays: [...dividendDays] })).toBeNull();
    expect(ask('2026-10-31', { dividendDays: [...dividendDays] })).toEqual({
      lastDay: dividendDays.at(-1),
      expectedDay,
      months,
    });
    expect(distributionRhythmLabel(months)).toBe(label);
  },
);

it('shows from the fifth to the 45th day after the expected one', () => {
  expect(ask('2026-10-20')).toBeNull();
  expect(ask('2026-10-21')).not.toBeNull();
  expect(ask('2026-11-30')).not.toBeNull();
  expect(ask('2026-12-01')).toBeNull();
});

it('asks for three payments at one interval', () => {
  expect(ask('2026-10-25', { dividendDays: QUARTERLY.slice(1) })).toBeNull();
  expect(
    ask('2026-10-25', { dividendDays: ['2026-04-14', '2026-07-16', '2026-07-16'] }),
  ).toBeNull();
  expect(
    ask('2026-10-25', { dividendDays: ['2026-01-15', '2026-05-20', '2026-07-16'] }),
  ).toBeNull();
  // Three months, but eleven days off.
  expect(
    ask('2026-10-25', { dividendDays: ['2026-01-15', '2026-04-26', '2026-07-26'] }),
  ).toBeNull();
  // Only the latest four payments count, so an old yearly rhythm does not disturb.
  expect(
    ask('2026-10-25', { dividendDays: ['2023-05-01', '2024-05-02', '2025-10-16', ...QUARTERLY] }),
  ).not.toBeNull();
});

it('stays silent for crypto and for a sold security', () => {
  expect(ask('2026-10-25', { securityKind: 'crypto' })).toBeNull();
  expect(ask('2026-10-25', { unitsE8: () => 0 })).toBeNull();
});

it('disappears when the payment or other capital income arrived near the expected day', () => {
  // Recorded in another depot, up to ten days early.
  expect(ask('2026-10-25', { arrivedDays: [...QUARTERLY, '2026-10-06'] })).toBeNull();
  expect(ask('2026-10-25', { arrivedDays: [...QUARTERLY, '2026-10-05'] })).not.toBeNull();
  expect(ask('2026-10-25', { incomeDays: ['2026-10-26'] })).toBeNull();
  expect(ask('2026-10-29', { incomeDays: ['2026-10-05', '2026-10-27'] })).not.toBeNull();
});
