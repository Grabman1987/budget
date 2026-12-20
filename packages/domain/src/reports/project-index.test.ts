import { projectCellSources } from './payroll-projects';
import { describe, expect, it } from 'vitest';
import { projectIndex, type ProjectAccount } from './project-index';
const deposit = { bookingId: 'in', date: '2026-01-05', amountCents: 100_000 };
const cost = { bookingId: 'server', date: '2026-01-06', kind: 'cost' as const, amountCents: -5000 };
const quotes = new Map([
  [deposit.date, 100_000_000],
  ['2026-01-07', 105_000_000],
]);
const account: ProjectAccount = {
  flows: [deposit],
  internal: [],
  bookings: [deposit],
  unassigned: [],
  bookedEarnings: [],
  fees: [],
  valueCents: 90000,
  openCents: 'manual',
  basisKnown: true,
};
describe('project vs index #1472', () => {
  it('reconciles the reference investment and side costs', () => {
    const report = projectIndex([account], [cost], quotes, 110_000_000);
    expect(report).toMatchObject({
      paid: { cents: 100000 },
      current: { cents: 90000 },
      expenses: { cents: 5000 },
      result: { cents: -15000 },
      index: { cents: 10000 },
      difference: { cents: -25000 },
    });
  });
  it('withdraws capital on the sale day and separates realized and open gains', () => {
    const sale = { bookingId: 'out', date: '2026-01-07', amountCents: -52500 };
    expect(
      projectIndex(
        [
          {
            ...account,
            flows: [deposit, sale],
            bookings: [deposit, sale],
            valueCents: 45000,
            openCents: -5000,
          },
        ],
        [],
        quotes,
        110000000,
      ),
    ).toMatchObject({
      withdrawn: { cents: 52500 },
      realized: { cents: 2500 },
      open: { cents: -5000 },
      result: { cents: -2500 },
      index: { cents: 7500 },
      difference: { cents: -10000 },
    });
  });
  it('shows a fee already in the basis without subtracting it twice', () => {
    const fee = { ...cost, amountCents: 5000 };
    expect(
      projectIndex(
        [
          {
            ...account,
            bookings: [deposit, fee],
            fees: [fee],
            valueCents: 85000,
            openCents: -15000,
          },
        ],
        [],
        quotes,
        110000000,
      ),
    ).toMatchObject({
      expenses: { cents: 5000 },
      open: { cents: -15000 },
      result: { cents: -15000 },
      index: { cents: 10000 },
    });
  });
  it('requires a documented basis, current value and exact flow quotes', () => {
    for (const report of [
      projectIndex([{ ...account, basisKnown: false }], [], quotes, 110000000),
      projectIndex([{ ...account, valueCents: null }], [], quotes, 110000000),
      projectIndex([account], [], new Map(), 110000000),
      projectIndex([{ ...account, unassigned: [cost] }], [], quotes, 110000000),
    ]) {
      expect(report.difference).toBeNull();
      expect(report.gaps.length).toBeGreaterThan(0);
    }
  });
});

it('reconciles rounded contributions without rounding each ETF purchase', () => {
  const flows = [
    { ...deposit, amountCents: 1 },
    { ...deposit, bookingId: 'second', amountCents: 1 },
  ];
  const result = projectIndex(
    [{ ...account, flows, bookings: flows, valueCents: 2 }],
    [],
    new Map([[deposit.date, 3000000]]),
    4000000,
  );
  expect(result.index?.cents).toBe(1);
  expect(result.difference?.cents).toBe(-1);
  for (const metric of [
    result.paid,
    result.current,
    result.result,
    result.index,
    result.difference,
  ]) {
    expect(metric?.parts.reduce((sum, p) => sum + p.cents, 0)).toBe(metric?.cents);
  }
});
it('uses classified splits and reverses only costs or prior terms in period drill-downs', () => {
  const row = {
    ...cost,
    month: '2026-01',
    assigned: true,
    projectId: 'a',
    side: false,
    prior: false,
    accountName: 'Test',
    payee: null,
    memo: null,
    bookingCents: 2000,
  };
  const facts = [
    row,
    { ...row, kind: 'income' as const, amountCents: 7000 },
    { ...row, prior: true, amountCents: -1000 },
    { ...row, projectId: 'b' },
  ];
  expect(projectCellSources(facts, { kind: 'cost', projectId: 'a' }).map((s) => s.cents)).toEqual([
    5000,
  ]);
  expect(projectCellSources(facts, { kind: 'change', projectId: 'a' }).map((s) => s.cents)).toEqual(
    [-5000, 7000, 1000],
  );
});
