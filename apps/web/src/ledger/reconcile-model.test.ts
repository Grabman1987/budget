import { describe, expect, it } from 'vitest';
import { explainDifference, reconcileDifference, reconcileRowName } from './reconcile-model';
import type { DuplicateCandidate, ReconcileRow } from './types';

const row = (id: string, amountCents: number, over: Partial<ReconcileRow> = {}): ReconcileRow => ({
  id,
  date: '2026-09-20',
  payeeName: `Synthetic ${id}`,
  transferId: null,
  transferAccountName: null,
  memo: null,
  amountCents,
  ...over,
});
const twin: DuplicateCandidate = {
  removeId: 'twin',
  keepId: 'first',
  date: '2026-09-20',
  payeeName: 'Synthetic twin',
  amountCents: -500,
  explainsDifference: true,
};
const explain = (over: Partial<Parameters<typeof explainDifference>[0]>) =>
  explainDifference({
    differenceCents: 100,
    selected: [],
    left: [],
    confirmed: [],
    duplicates: [],
    lastCheck: null,
    ...over,
  });

describe('reconcileDifference', () => {
  it('is the app balance with the selected bookings minus the bank, positive when the app has more', () => {
    const selected = [row('a', -1000), row('b', 200)];
    expect(reconcileDifference(10_000, selected, 9_000)).toEqual({
      selectedCents: -800,
      differenceCents: 200,
    });
    expect(reconcileDifference(10_000, selected, 9_300).differenceCents).toBe(-100);
    expect(reconcileDifference(10_000, selected, 9_200).differenceCents).toBe(0);
  });
  it('has no difference before a bank balance is entered, never a zero', () => {
    expect(reconcileDifference(10_000, [], null).differenceCents).toBeNull();
  });
});

describe('explainDifference, first match wins', () => {
  it('says nothing without a difference', () => {
    expect(explain({ differenceCents: 0, lastCheck: 'x' })).toBeNull();
  });
  it('names a selected booking of exactly this amount before everything else', () => {
    const selected = [row('a', -500)];
    expect(
      explain({ differenceCents: -500, selected, duplicates: [twin], lastCheck: 'x' }),
    ).toEqual({ kind: 'selected', rows: selected });
  });
  it('names a left out booking whose amount closes the difference', () => {
    const left = [row('a', -500), row('b', 500)];
    expect(explain({ differenceCents: 500, left })).toEqual({ kind: 'left', rows: [left[0]] });
  });
  it('returns every match, so an ambiguous one is never resolved', () => {
    const selected = [row('a', -500), row('b', -500)];
    expect(explain({ differenceCents: -500, selected })).toEqual({
      kind: 'selected',
      rows: selected,
    });
  });
  it('names a duplicate before the same confirmed booking', () => {
    expect(
      explain({ differenceCents: -500, duplicates: [twin], confirmed: [row('twin', -500)] }),
    ).toEqual({ kind: 'duplicate', rows: [twin] });
  });
  it('names a confirmed booking of exactly this amount', () => {
    const confirmed = [row('a', -500)];
    expect(explain({ differenceCents: -500, confirmed })).toEqual({
      kind: 'confirmed',
      rows: confirmed,
    });
  });
  it('recognises a swapped sign: the difference is twice the booking', () => {
    // The app books −10, the bank +10: the app has 20 less.
    const [selected, confirmed] = [[row('a', -1000)], [row('b', -1000)]];
    expect(explain({ differenceCents: -2000, selected, confirmed })).toEqual({
      kind: 'sign',
      rows: [...selected, ...confirmed],
    });
    expect(explain({ differenceCents: -2001, selected })).toEqual({ kind: 'none' });
  });
  it('then the last check that no longer agrees, else nothing', () => {
    expect(explain({ lastCheck: 'Ursache: Startsaldo.' })).toEqual({
      kind: 'last-check',
      text: 'Ursache: Startsaldo.',
    });
    expect(explain({})).toEqual({ kind: 'none' });
  });
});

it.each([
  [{ payeeName: null, transferId: 't', transferAccountName: 'Sparen' }, 'Umbuchung auf Sparen'],
  [
    { payeeName: 'Importname', transferId: 't', transferAccountName: 'Sparen' },
    'Umbuchung auf Sparen',
  ],
  [{ payeeName: null, transferId: 't' }, 'Umbuchung'],
  [{ payeeName: 'Synthetic shop' }, 'Synthetic shop'],
  [{ payeeName: null, memo: 'Synthetic memo' }, 'Synthetic memo'],
  [{ payeeName: null }, 'Ohne Empfänger'],
])('names %j as %s', (over, name) => {
  expect(reconcileRowName(row('a', -100, over))).toBe(name);
});
it('names an incoming transfer by its source', () => {
  expect(
    reconcileRowName(
      row('a', 100, { payeeName: null, transferId: 't', transferAccountName: 'Sparen' }),
    ),
  ).toBe('Umbuchung von Sparen');
});
