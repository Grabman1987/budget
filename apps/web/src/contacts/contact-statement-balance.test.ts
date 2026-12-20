import { describe, expect, it } from 'vitest';
import { contactStatement, type ContactMovement, type ContactSettlement } from '@budget/domain';
import { GIFT_MEMO, settledSplitIds, statementRows } from './contact-statement-rows';

const move = (
  splitId: string,
  date: string,
  amountCents: number,
  extra: Partial<ContactMovement> = {},
) =>
  ({
    splitId,
    bookingId: `b-${splitId}`,
    date,
    amountCents,
    memo: null,
    bookingAmountCents: amountCents,
    ...extra,
  }) as ContactMovement;
const settle = (
  receiptSplitId: string,
  allocations: [string, number][],
  creditCents = 0,
): ContactSettlement => ({
  receiptSplitId,
  allocations: allocations.map(([outlaySplitId, amountCents]) => ({ outlaySplitId, amountCents })),
  creditCents,
});

// Invented fixture: "Kontakt A" paid back, gifts in both directions, an earmark, a prepayment.
const movements = [
  // Earlier history, fully settled: closes the previous settlement on 2026-05-10.
  move('o0', '2026-05-02', -1000, { payeeName: 'Händler X' }),
  move('r0', '2026-05-10', 1000, { memo: 'Abschluss altes Guthaben' }),
  // Partial payment, a gift taken over on the same day, a gift decided later (in flight).
  move('o1', '2026-06-03', -3000),
  move('r1', '2026-06-10', 1200),
  move('o2', '2026-06-20', -800),
  move('g1', '2026-06-20', 800, { memo: GIFT_MEMO, bookingAmountCents: 0 }),
  // Repayment with surplus; part of the surplus is kept as a gift later (in flight).
  move('r2', '2026-07-01', 3000),
  move('o3', '2026-07-02', -500, { creditAllocations: [] }),

  move('g2', '2026-07-15', 500, { memo: GIFT_MEMO, bookingAmountCents: 0 }),
  move('k1', '2026-07-20', -400, {
    memo: 'Geschenk erhalten',
    creditSourceSplitId: 'r2',
    bookingAmountCents: 0,
  }),
  // Earmark pair: debit half uses the lot, credit half is bound to a category.
  move('e1', '2026-07-25', -300, {
    bookingId: 'b-earmark',
    creditSourceSplitId: 'r2',
    bookingAmountCents: 0,
  }),
  move('e2', '2026-07-25', 300, {
    bookingId: 'b-earmark',
    creditOnly: true,
    creditCategoryId: 'cat-1',
    categoryName: 'Vorgemerkt: Urlaub',
    bookingAmountCents: 0,
  }),
  // Prepayment (#1404): stays credit, counts as Zurück.
  move('r3', '2026-08-01', 1000, { prepaymentFrom: '2026-09', prepaymentCents: 1000 }),
  move('o4', '2026-08-15', -600, { creditAllocations: [] }),
  move('r4', '2026-09-02', 600),
];
const settlements = [
  settle('r0', [['o0', 1000]]),
  settle('r1', [['o1', 1200]]),
  settle('g1', [['o2', 800]]),
  settle('r2', [['o1', 1800]], 1200),
  settle('g2', [['o3', 500]]),
  settle('r3', [], 1000),
  settle('r4', [['o4', 600]]),
];
const statement = contactStatement(movements, settlements);
const model = statementRows(statement);
const dates = [
  ...new Set([
    ...movements.map((m) => m.date),
    '2026-05-31',
    '2026-06-30',
    '2026-07-31',
    '2026-08-31',
    '2026-09-30',
  ]),
].sort();

/** Last balance of a series at the end of the given day (0 before the first row). */
const at = (day: string, balances: { date: string; balanceCents: number }[]) =>
  [...balances].reverse().find((b) => b.date <= day)?.balanceCents ?? 0;
const shown = statement.movements.map((m, i) => ({
  date: m.date,
  balanceCents: model.rows[i]!.balanceCents,
}));
const domain = statement.movements.map((m) => ({ date: m.date, balanceCents: m.balanceCents }));
/** Gift decisions made after the row they belong to: the table already shows them on that row. */
const inFlight = (day: string) =>
  (day >= '2026-07-02' && day < '2026-07-15' ? -500 : 0) + // o3 gifted on 15.07.
  (day >= '2026-07-01' && day < '2026-07-20' ? 400 : 0); // surplus of r2 kept on 20.07.

describe('statement rows add up to the balance', () => {
  it('opening + Σ Ausgelegt − Σ Zurück equals the shown balance on every date', () => {
    for (const day of dates) {
      const sum = model.rows.reduce(
        (acc, row, i) =>
          statement.movements[i]!.date <= day ? acc + row.ausgelegtCents - row.zurueckCents : acc,
        0,
      );
      expect(at(day, shown), day).toBe(sum);
    }
  });

  it('matches the domain replay except while a gift decision is still to come', () => {
    for (const day of dates) expect(at(day, shown) - at(day, domain), day).toBe(inFlight(day));
    expect(model.rows.at(-1)!.balanceCents).toBe(statement.balanceCents);
  });

  it('adds up from the opening row of the current settlement', () => {
    const closing = statement.movements.findIndex(
      (m) => m.splitId === statement.closedThroughSplitId,
    );
    expect(statement.closedThroughSplitId).toBe('r0');
    const opening = model.rows[closing]!.balanceCents;
    expect(opening).toBe(0);
    for (const day of dates.filter((d) => d >= '2026-05-10')) {
      const sum = model.rows
        .slice(closing + 1)
        .reduce(
          (acc, row, i) =>
            statement.movements[closing + 1 + i]!.date <= day
              ? acc + row.ausgelegtCents - row.zurueckCents
              : acc,
          opening,
        );
      expect(at(day, shown), day).toBe(sum);
    }
  });

  it('shows each gift once, in its own column, never in the balance columns', () => {
    const row = (id: string) => model.bySplit.get(id)!;
    expect(row('o2')).toMatchObject({
      ausgelegtCents: 0,
      geschenkCents: 800,
      geschenkKind: 'given',
    });
    expect(row('g1').merged).toBe(true);
    expect(row('o3')).toMatchObject({ ausgelegtCents: 0, geschenkCents: 500 });
    expect(row('k1')).toMatchObject({
      ausgelegtCents: 0,
      zurueckCents: 0,
      geschenkCents: 400,
      geschenkKind: 'received',
    });
    expect(row('r2').zurueckCents).toBe(2600);
    expect(row('o1')).toMatchObject({ ausgelegtCents: 3000, geschenkCents: 0 });
    // Earmark: one row without money columns.
    expect(row('e1').merged).toBe(true);
    expect(row('e2')).toMatchObject({ ausgelegtCents: 0, zurueckCents: 0 });
    expect(row('r3').zurueckCents).toBe(1000);
  });

  it('month carry: balance before each month is the end of the previous month', () => {
    expect(model.balanceBeforeMonth('2026-05')).toBe(0);
    expect(model.balanceBeforeMonth('2026-07')).toBe(model.monthEnd.get('2026-06'));
    expect(model.balanceBeforeMonth('2026-09')).toBe(model.monthEnd.get('2026-08'));
    expect(model.balanceBeforeMonth('2026-10')).toBe(statement.balanceCents);
  });

  it('hidden settled rows net to exactly zero, so visible rows add up with „Erledigte“ off', () => {
    const hidden = settledSplitIds(statement);
    const col = (row: (typeof model.rows)[number]) => row.ausgelegtCents - row.zurueckCents;
    // Plain pairs are hidden; o1 stays visible because r2 (surplus credit) is not hideable.
    expect(['o0', 'r0', 'o4', 'r4'].every((id) => hidden.has(id))).toBe(true);
    expect(['o1', 'r1', 'r2'].some((id) => hidden.has(id))).toBe(false);
    expect(model.rows.filter((r) => hidden.has(r.splitId)).reduce((a, r) => a + col(r), 0)).toBe(0);
    // Hidden rows only differ from the shown Stand while a hidden pair is still open (between
    // its outlay and its repayment); everywhere else the visible rows add up exactly.
    const inPair = (day: string) =>
      (day >= '2026-05-02' && day < '2026-05-10') || (day >= '2026-08-15' && day < '2026-09-02');
    for (const day of dates) {
      const visible = model.rows.reduce(
        (acc, row, i) =>
          statement.movements[i]!.date <= day && !hidden.has(row.splitId) ? acc + col(row) : acc,
        0,
      );
      if (!inPair(day)) expect(at(day, shown), day).toBe(visible);
    }
    expect(model.rows.at(-1)!.balanceCents).toBe(
      model.rows.filter((r) => !hidden.has(r.splitId)).reduce((a, r) => a + col(r), 0),
    );
  });
});

it('takes a kept surplus that was earmarked first out of the repayment behind it (#1477)', () => {
  const pair = (n: number, source: string) => [
    move(`d${n}`, '2026-03-05', -300, {
      bookingId: `b-earmark-${n}`,
      creditSourceSplitId: source,
      bookingAmountCents: 0,
    }),
    move(`c${n}`, '2026-03-05', 300, {
      bookingId: `b-earmark-${n}`,
      creditOnly: true,
      creditCategoryId: 'cat-1',
      categoryName: 'Vorgemerkt: Urlaub',
      bookingAmountCents: 0,
    }),
  ];
  const rows = [
    move('r', '2026-03-01', 1000),
    // Earmarked, re-earmarked, then kept as a gift out of the second earmark.
    ...pair(1, 'r'),
    ...pair(2, 'c1'),
    move('k', '2026-03-09', -300, {
      memo: 'Geschenk erhalten',
      creditSourceSplitId: 'c2',
      bookingAmountCents: 0,
    }),
  ];
  const earmarked = statementRows({ movements: rows, receipts: [] });
  expect(earmarked.bySplit.get('r')!.zurueckCents).toBe(700);
  expect(earmarked.bySplit.get('k')).toMatchObject({ geschenkCents: 300, zurueckCents: 0 });
  // The table ends where the plain sum of the movements ends.
  expect(earmarked.rows.at(-1)!.balanceCents).toBe(rows.reduce((sum, m) => sum - m.amountCents, 0));
});
