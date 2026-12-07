import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays } from '../date';
import { checkProperty } from '../testing/property';
import {
  matchCandidates,
  PLAN_TOLERANCE_PCT,
  PLAN_WINDOW_DAYS,
  TRANSFER_WINDOW_DAYS,
  type MatchingCandidate,
  type MatchOptions,
} from './index';

const target = { accountId: 'Konto A', amountCents: -2000, date: '2040-03-01', currency: 'EUR' };
const same: MatchOptions = {
  mode: 'same',
  amountToleranceCents: 0,
  amountTolerancePct: 0,
  dateWindowDays: PLAN_WINDOW_DAYS,
};
const mirror: MatchOptions = { ...same, mode: 'mirror', dateWindowDays: TRANSFER_WINDOW_DAYS };

function row(id: string, overrides: Partial<MatchingCandidate> = {}): MatchingCandidate {
  return { ...target, ...overrides, id };
}

function leg(id: string, overrides: Partial<MatchingCandidate> = {}): MatchingCandidate {
  return row(id, { accountId: 'Konto B', amountCents: 2000, ...overrides });
}

describe('matchCandidates', () => {
  it('exports the transfer and plan defaults', () => {
    expect([TRANSFER_WINDOW_DAYS, PLAN_WINDOW_DAYS, PLAN_TOLERANCE_PCT]).toEqual([7, 7, 5]);
  });

  it.each([-8, -7, 0, 7, 8])('applies the inclusive date window at %i days', (offset) => {
    const candidates = [row('a', { date: addDays(target.date, offset) })];
    expect(matchCandidates(target, candidates, same)).toEqual({
      candidates:
        Math.abs(offset) <= 7
          ? [{ id: 'a', dayDistance: Math.abs(offset), amountDiff: 0, exact: true }]
          : [],
      ambiguous: false,
    });
  });

  it.each([
    { cents: 125, pct: 5, maxDiff: 125 },
    { cents: 90, pct: 5, maxDiff: 100 },
    { cents: 0, pct: 0, maxDiff: 0 },
  ])('uses the larger amount tolerance, with an inclusive boundary', ({ cents, pct, maxDiff }) => {
    const candidates = [
      row('inside', { amountCents: target.amountCents - maxDiff }),
      row('outside', { amountCents: target.amountCents + maxDiff + 1 }),
    ];
    expect(
      matchCandidates(target, candidates, {
        ...same,
        amountToleranceCents: cents,
        amountTolerancePct: pct,
      }).candidates,
    ).toEqual([{ id: 'inside', dayDistance: 0, amountDiff: maxDiff, exact: maxDiff === 0 }]);
  });

  it('includes the exact boundary for a fractional percentage', () => {
    const largerTarget = { ...target, amountCents: -10_000 };
    const candidates = [
      row('boundary', { amountCents: -10_057 }),
      row('outside', { amountCents: -10_058 }),
    ];
    expect(
      matchCandidates(largerTarget, candidates, { ...same, amountTolerancePct: 0.57 }).candidates,
    ).toEqual([{ id: 'boundary', dayDistance: 0, amountDiff: 57, exact: false }]);
  });

  it('requires the same account, sign and currency in same mode', () => {
    const candidates = [
      row('same'),
      row('other', { accountId: 'Konto B' }),
      row('opposite', { amountCents: 2000 }),
      row('currency', { currency: 'USD' }),
      row('zero', { amountCents: 0 }),
    ];
    expect(
      matchCandidates(target, candidates, { ...same, amountTolerancePct: 100 }).candidates.map(
        ({ id }) => id,
      ),
    ).toEqual(['same']);
  });

  it('requires another account, opposite sign and the same currency in mirror mode', () => {
    const candidates = [
      leg('good'),
      leg('same-account', { accountId: target.accountId }),
      leg('same-sign', { amountCents: -2000 }),
      leg('zero', { amountCents: 0 }),
      leg('currency', { currency: 'USD' }),
    ];
    expect(
      matchCandidates(target, candidates, { ...mirror, allowFeeCents: 2000 }).candidates,
    ).toEqual([{ id: 'good', dayDistance: 0, amountDiff: 0, exact: true }]);
  });

  it('honors known counterpart accounts in either direction in mirror mode', () => {
    const candidates = [
      leg('known', { counterAccountId: 'Konto A' }),
      leg('unspecified'),
      leg('wrong-account', { accountId: 'Konto C' }),
      leg('wrong-counterpart', { counterAccountId: 'Konto C' }),
    ];
    const result = matchCandidates({ ...target, counterAccountId: 'Konto B' }, candidates, mirror);
    expect(result.candidates.map(({ id }) => id)).toEqual(['known', 'unspecified']);
    expect(matchCandidates(target, candidates, mirror).candidates.map(({ id }) => id)).toEqual([
      'known',
      'unspecified',
      'wrong-account',
    ]);
  });

  it('allows an inclusive fee difference in mirror mode only', () => {
    const candidates = [
      leg('at-fee', { amountCents: 1975 }),
      leg('over-fee', { amountCents: 2026 }),
      leg('at-fee-inverse', { amountCents: 2025 }),
    ];
    expect(matchCandidates(target, candidates, mirror).candidates).toEqual([]);
    const result = matchCandidates(target, candidates, { ...mirror, allowFeeCents: 25 });
    expect(result.candidates).toEqual([
      { id: 'at-fee', dayDistance: 0, amountDiff: 25, exact: false },
      { id: 'at-fee-inverse', dayDistance: 0, amountDiff: 25, exact: false },
    ]);
    expect(
      matchCandidates(target, [row('at-fee', { amountCents: -1975 })], {
        ...same,
        allowFeeCents: 25,
      }).candidates,
    ).toEqual([]);
  });

  it('uses a wider amount tolerance when it already covers the mirror difference', () => {
    const candidates = [
      leg('within', { amountCents: 2040 }),
      leg('outside', { amountCents: 2041 }),
    ];
    expect(
      matchCandidates(target, candidates, {
        ...mirror,
        amountTolerancePct: 2,
        allowFeeCents: 25,
      }).candidates,
    ).toEqual([{ id: 'within', dayDistance: 0, amountDiff: 40, exact: false }]);
  });

  it('ranks by exactness, distance, difference and then id, with ambiguity only at the top', () => {
    const candidates = [
      row('later', { date: addDays(target.date, 1), amountCents: -1999 }),
      row('larger', { amountCents: -1980 }),
      row('z', { amountCents: -1990 }),
      row('a', { amountCents: -2010 }),
      row('exact', { date: addDays(target.date, 7) }),
    ];
    const options = { ...same, amountToleranceCents: 20 };
    const result = matchCandidates(target, candidates, options);
    expect(result.candidates.map(({ id }) => id)).toEqual(['exact', 'a', 'z', 'larger', 'later']);
    expect(result.ambiguous).toBe(false);
    expect(matchCandidates(target, candidates.slice(0, -1), options).ambiguous).toBe(true);
  });

  it('preserves ranking and eligibility under candidate permutations', () =>
    checkProperty(
      'preserves ranking and eligibility under candidate permutations',
      fc.property(
        fc.array(
          fc.record({
            offset: fc.integer({ min: -10, max: 10 }),
            diff: fc.integer({ min: -10, max: 10 }),
            order: fc.integer(),
          }),
        ),
        (entries) => {
          const candidates = entries.map(({ offset, diff }, i) =>
            Object.freeze(
              row(String(i), {
                date: addDays(target.date, offset),
                amountCents: target.amountCents + diff,
              }),
            ),
          );
          const permutation = candidates
            .map((candidate, i) => ({ candidate, order: entries[i]!.order }))
            .sort((a, b) => a.order - b.order)
            .map(({ candidate }) => candidate);
          const options = { ...same, amountToleranceCents: 6 };
          const result = matchCandidates(target, Object.freeze(candidates), options);
          expect(matchCandidates(target, permutation, options)).toEqual(result);
          const eligible = entries.flatMap(({ offset, diff }, i) =>
            Math.abs(offset) <= 7 && Math.abs(diff) <= 6 ? [String(i)] : [],
          );
          expect(result.candidates.map(({ id }) => id).sort()).toEqual(eligible.sort());
        },
      ),
      200,
    ));

  it('preserves matches when both mirror legs reverse signs', () =>
    checkProperty(
      'preserves matches when both mirror legs reverse signs',
      fc.property(
        fc.integer({ min: 1, max: 3000 }),
        fc.integer({ min: 1, max: 3000 }),
        fc.integer({ min: 0, max: 3000 }),
        (amount, counterpart, fee) => {
          const options = { ...mirror, allowFeeCents: fee };
          const outbound = matchCandidates(
            { ...target, amountCents: -amount },
            [leg('a', { amountCents: counterpart })],
            options,
          );
          const inbound = matchCandidates(
            { ...target, amountCents: amount },
            [leg('a', { amountCents: -counterpart })],
            options,
          );
          expect(inbound).toEqual(outbound);
          const amountDiff = Math.abs(amount - counterpart);
          expect(outbound.candidates).toEqual(
            amountDiff <= fee
              ? [{ id: 'a', dayDistance: 0, amountDiff, exact: amountDiff === 0 }]
              : [],
          );
        },
      ),
      200,
    ));
});
