import { describe, expect, it } from 'vitest';
import {
  allocateContactReceiptWithPrepayment,
  contactStatement,
  type ContactMovement,
  type OpenContactOutlay,
} from './index';
import { LEGACY_MOVEMENTS, LEGACY_SETTLEMENTS } from './prepayment-fixture';

/** Output of the replay before prepayments existed (generated from the previous implementation). */
const LEGACY_JSON =
  '{"balanceCents":-3000,"creditCents":3000,"credits":[{"receiptSplitId":"r2","remainingCents":1000,"categoryId":null},{"receiptSplitId":"r3","remainingCents":2000,"categoryId":null}],"creditUses":[{"receiptSplitId":"r2","outlaySplitId":"o4","amountCents":1000},{"receiptSplitId":"r2","outlaySplitId":"o5","amountCents":500}],"outlays":[{"splitId":"o1","bookingId":"b-o1","date":"2026-09-01","amountCents":-3000,"memo":null,"remainingCents":0},{"splitId":"o2","bookingId":"b-o2","date":"2026-10-01","amountCents":-2000,"memo":null,"remainingCents":0},{"splitId":"o3","bookingId":"b-o3","date":"2026-11-01","amountCents":-1500,"memo":null,"remainingCents":0},{"splitId":"o4","bookingId":"b-o4","date":"2026-12-02","amountCents":-1000,"memo":null,"remainingCents":0},{"splitId":"o5","bookingId":"b-o5","date":"2026-12-15","amountCents":-500,"memo":null,"remainingCents":0}],"receipts":[{"receiptSplitId":"r1","allocations":[{"outlaySplitId":"o1","amountCents":3000},{"outlaySplitId":"o2","amountCents":1000}],"creditCents":0,"recorded":false},{"receiptSplitId":"r2","allocations":[{"outlaySplitId":"o2","amountCents":1000},{"outlaySplitId":"o3","amountCents":1500}],"creditCents":2500,"recorded":false},{"receiptSplitId":"r3","allocations":[],"creditCents":2000,"recorded":true}],"movements":[{"splitId":"o1","bookingId":"b-o1","date":"2026-09-01","amountCents":-3000,"memo":null,"contactDeltaCents":3000,"balanceCents":3000},{"splitId":"o2","bookingId":"b-o2","date":"2026-10-01","amountCents":-2000,"memo":null,"contactDeltaCents":2000,"balanceCents":5000},{"splitId":"r1","bookingId":"b-r1","date":"2026-10-05","amountCents":4000,"memo":null,"contactDeltaCents":-4000,"balanceCents":1000},{"splitId":"o3","bookingId":"b-o3","date":"2026-11-01","amountCents":-1500,"memo":null,"contactDeltaCents":1500,"balanceCents":2500},{"splitId":"r2","bookingId":"b-r2","date":"2026-11-10","amountCents":5000,"memo":null,"contactDeltaCents":-5000,"balanceCents":-2500},{"splitId":"o4","bookingId":"b-o4","date":"2026-12-02","amountCents":-1000,"memo":null,"contactDeltaCents":1000,"balanceCents":-1500},{"splitId":"r3","bookingId":"b-r3","date":"2026-12-10","amountCents":2000,"memo":null,"contactDeltaCents":-2000,"balanceCents":-3500},{"splitId":"o5","bookingId":"b-o5","date":"2026-12-15","amountCents":-500,"memo":null,"contactDeltaCents":500,"balanceCents":-3000}],"closedThroughSplitId":null}';

const m = (
  splitId: string,
  date: string,
  amountCents: number,
  extra: Partial<ContactMovement> = {},
): ContactMovement => ({
  splitId,
  bookingId: `b-${splitId}`,
  date,
  amountCents,
  memo: null,
  ...extra,
});
const balanceOf = (movements: ContactMovement[]) =>
  movements.reduce((sum, x) => sum - x.amountCents, 0);

describe('prepayment', () => {
  it('leaves a statement without the field byte-identical to the previous behaviour', () => {
    expect(JSON.stringify(contactStatement(LEGACY_MOVEMENTS, LEGACY_SETTLEMENTS))).toBe(
      LEGACY_JSON,
    );
  });

  it('keeps the balance equal to the sum of movements, with or without prepayment', () => {
    const movements = [
      m('o1', '2026-11-05', -2000),
      m('r1', '2026-11-20', 3000, { prepaymentFrom: '2026-12', prepaymentCents: 1500 }),
      m('o2', '2026-12-03', -1000),
    ];
    expect(contactStatement(movements).balanceCents).toBe(balanceOf(movements));
    const plain = contactStatement(
      movements.map(({ splitId, bookingId, date, amountCents, memo }) => ({
        splitId,
        bookingId,
        date,
        amountCents,
        memo,
      })),
    );
    expect(plain.balanceCents).toBe(balanceOf(movements));
  });

  it('never settles an older outlay with the prepaid part and settles the first outlay of its month', () => {
    const movements = [
      m('old', '2026-11-05', -2000),
      m('r1', '2026-11-20', 2500, { prepaymentFrom: '2026-12', prepaymentCents: 2000 }),
      m('nov', '2026-11-25', -300),
      m('dec1', '2026-12-03', -1200),
      m('dec2', '2026-12-04', -900),
    ];
    const s = contactStatement(movements);
    const remaining = Object.fromEntries(s.outlays.map((o) => [o.splitId, o.remainingCents]));
    // 500 not prepaid settles the oldest outlay only; the November purchase stays open.
    expect(remaining['old']).toBe(1500);
    expect(remaining['nov']).toBe(300);
    // The prepayment (2000) covers the first December outlay fully and part of the next.
    expect(remaining['dec1']).toBe(0);
    expect(remaining['dec2']).toBe(100);
    expect(s.creditUses.map((u) => [u.outlaySplitId, u.amountCents])).toEqual([
      ['dec1', 1200],
      ['dec2', 800],
    ]);
    expect(s.balanceCents).toBe(balanceOf(movements));
    expect(s.creditCents).toBe(0);
  });

  it('holds the prepaid credit while only older outlays exist and reports it on the lot', () => {
    const s = contactStatement([
      m('r1', '2026-11-20', 2000, { prepaymentFrom: '2026-12', prepaymentCents: 2000 }),
      m('nov', '2026-11-25', -500),
    ]);
    expect(s.outlays[0]!.remainingCents).toBe(500);
    expect(s.credits).toEqual([
      {
        receiptSplitId: 'r1',
        remainingCents: 2000,
        categoryId: null,
        prepaidCents: 2000,
        notBefore: '2026-12-01',
      },
    ]);
    expect(s.balanceCents).toBe(-1500);
  });

  it('applies to a saved settlement too: the prepaid lot is held back', () => {
    const s = contactStatement(
      [
        m('r1', '2026-11-20', 2000, { prepaymentFrom: '2026-12', prepaymentCents: 1500 }),
        m('nov', '2026-11-25', -1000),
      ],
      [{ receiptSplitId: 'r1', allocations: [], creditCents: 2000 }],
    );
    // 500 free credit covers part of the November outlay; the 1500 prepaid stays.
    expect(s.outlays[0]!.remainingCents).toBe(500);
    expect(s.credits[0]).toMatchObject({ remainingCents: 1500, prepaidCents: 1500 });
  });

  it('validates the prepayment input and the older-outlay rule for chosen allocations', () => {
    const outlays = [
      { ...m('old', '2026-11-05', -2000), remainingCents: 2000 },
      { ...m('dec', '2026-12-05', -1000), remainingCents: 1000 },
    ] as OpenContactOutlay[];
    const pre = { fromMonth: '2026-12', amountCents: 1000 };
    expect(() =>
      allocateContactReceiptWithPrepayment(outlays, 3000, { ...pre, amountCents: 3500 }),
    ).toThrow();
    expect(() =>
      allocateContactReceiptWithPrepayment(outlays, 3000, { ...pre, fromMonth: '2026-13' }),
    ).toThrow();
    expect(() =>
      allocateContactReceiptWithPrepayment(outlays, 3000, pre, [
        { outlaySplitId: 'old', amountCents: 2500 },
      ]),
    ).toThrow();
    expect(
      allocateContactReceiptWithPrepayment(outlays, 3000, pre, [
        { outlaySplitId: 'old', amountCents: 2000 },
      ]),
    ).toEqual({ allocations: [{ outlaySplitId: 'old', amountCents: 2000 }], creditCents: 1000 });
    expect(allocateContactReceiptWithPrepayment(outlays, 3000, pre)).toEqual({
      allocations: [
        { outlaySplitId: 'old', amountCents: 2000 },
        { outlaySplitId: 'dec', amountCents: 1000 },
      ],
      creditCents: 0,
    });
  });
});
