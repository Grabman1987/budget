import { expect, it } from 'vitest';
import { allocateContactReceipt } from './index';
import { suggestContactAllocation } from './suggest-allocation';

const outlay = (
  splitId: string,
  date: string,
  remainingCents: number,
  memo: string | null = null,
) => ({
  splitId,
  date,
  remainingCents,
  memo,
});
const pairs = (r: ReturnType<typeof suggestContactAllocation>) =>
  r.allocations.map((a) => [a.outlaySplitId, a.amountCents, a.reason.kind]);

it('prefers an exact amount over everything else', () => {
  const r = suggestContactAllocation(
    [outlay('a', '2026-10-01', 5000, 'Miete'), outlay('b', '2026-10-20', 1200)],
    { date: '2026-11-05', amountCents: 1200, note: 'Miete' },
  );
  expect(pairs(r)).toEqual([['b', 1200, 'amount']]);
  expect(r.creditCents).toBe(0);
});

it('matches note keywords (case-insensitive, 4+ letters) before date and age', () => {
  const r = suggestContactAllocation(
    [
      outlay('a', '2026-09-01', 3000),
      outlay('b', '2026-10-01', 4000, 'Abo BookBeat Oktober'),
      outlay('c', '2026-11-03', 2000),
    ],
    { date: '2026-11-04', amountCents: 2500, note: 'bookbeat' },
  );
  expect(r.allocations[0]).toMatchObject({ outlaySplitId: 'b', amountCents: 2500 });
  expect(r.allocations[0]!.reason).toEqual({ kind: 'keyword', keyword: 'bookbeat' });
});

it('ignores short and generic words', () => {
  const r = suggestContactAllocation([outlay('a', '2026-09-01', 3000, 'Kauf Ski')], {
    date: '2026-11-04',
    amountCents: 1000,
    note: 'Rückzahlung Ski',
  });
  expect(r.allocations[0]!.reason.kind).not.toBe('keyword');
});

it('uses the nearest date within a week, else the oldest open outlay', () => {
  const near = suggestContactAllocation(
    [outlay('a', '2026-09-01', 3000), outlay('b', '2026-11-02', 3000)],
    { date: '2026-11-04', amountCents: 1000 },
  );
  expect(pairs(near)).toEqual([['b', 1000, 'date']]);
  const old = suggestContactAllocation(
    [outlay('b', '2026-10-05', 3000), outlay('a', '2026-09-01', 3000)],
    { date: '2026-11-20', amountCents: 1000 },
  );
  expect(pairs(old)).toEqual([['a', 1000, 'oldest']]);
});

it('spills over to the next outlay, leaves excess as credit and handles several lines', () => {
  const outlays = [
    outlay('a', '2026-09-01', 1000),
    outlay('b', '2026-09-02', 1000),
    outlay('m', '2026-09-03', 9000, 'Miete'),
  ];
  const spill = suggestContactAllocation(outlays, { date: '2026-12-01', amountCents: 15000 });
  expect(pairs(spill)).toEqual([
    ['a', 1000, 'oldest'],
    ['b', 1000, 'oldest'],
    ['m', 9000, 'oldest'],
  ]);
  expect(spill.creditCents).toBe(4000);
  const lines = suggestContactAllocation(outlays, { date: '2026-12-01', amountCents: 4000 }, [
    { amountCents: 3000, note: 'Miete' },
    { amountCents: 1000, note: null },
  ]);
  expect(lines.allocations.find((a) => a.outlaySplitId === 'm')).toMatchObject({
    amountCents: 3000,
  });
  expect(lines.creditCents).toBe(0);
});

it('always yields an allocation the existing validation accepts', () => {
  const outlays = [outlay('a', '2026-09-01', 700), outlay('b', '2026-09-02', 900)].map((o) => ({
    ...o,
    amountCents: -o.remainingCents,
    bookingId: o.splitId,
  }));
  for (const amountCents of [100, 700, 1000, 1600, 5000]) {
    const s = suggestContactAllocation(outlays, { date: '2026-10-01', amountCents });
    expect(() =>
      allocateContactReceipt(
        outlays,
        amountCents,
        s.allocations.map(({ outlaySplitId, amountCents: c }) => ({
          outlaySplitId,
          amountCents: c,
        })),
        { retainCredit: true },
      ),
    ).not.toThrow();
  }
});
