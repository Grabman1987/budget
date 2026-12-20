import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { budgetLiquidityForecast } from '@budget/domain';
import { createTestDatabase, type OpenedDatabase } from '../client';
import { booking, categoryTarget, expectedOccurrence } from '../schema';
import { accountPreview } from './account-preview';
import { createBooking } from './bookings';
import { accounts, categories, createEntity } from './entities';
import {
  createExpectedPayment,
  linkOccurrence,
  matchOccurrences,
  unlinkOccurrence,
  upcoming,
  updateExpectedPayment,
} from './expected';
import { heute } from './heute';
import { liquidityReportView } from './liquidity-report';
import { forecastInputs, loadFacts } from './rule-inputs';
import { netWorthAsOf } from './portfolio';
import { seedBasics, testCtx } from './test-helpers';

// #1456: every payment counts once. Invented figures: 1.000,00 € on one account.
const TODAY = '2026-10-10';
let opened: OpenedDatabase;
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
});
afterEach(() => opened.close());

function payment(
  id: string,
  day: string,
  cents: number,
  extra: {
    categoryId?: string;
    payeeId?: string;
    kind?: 'inflow' | 'outflow';
    start?: string;
    intervalMonths?: number;
  } = {},
) {
  const monthly = extra.start !== undefined;
  createExpectedPayment(
    opened.db,
    {
      id,
      name: id,
      accountId: 'giro',
      ...(extra.kind === 'inflow' ? {} : { categoryId: extra.categoryId ?? 'miete' }),
      ...(extra.payeeId ? { payeeId: extra.payeeId } : {}),
      kind: extra.kind ?? 'outflow',
      rhythm: 'monthly',
      startDate: extra.start ?? day,
      intervalMonths: extra.intervalMonths ?? null,
      ...(monthly ? {} : { endDate: day }),
      dueDay: Number(day.slice(8)),
      dateWindowDays: 3,
    },
    { validFrom: extra.start ?? day, amountCents: cents },
    testCtx,
    TODAY,
  );
}
const book = (date: string, cents: number, categoryId?: string) =>
  createBooking(
    opened.db,
    {
      accountId: 'giro',
      date,
      amountCents: cents,
      splits: [{ amountCents: cents, ...(categoryId ? { categoryId } : {}) }],
    },
    testCtx,
  );
const inputs = () =>
  forecastInputs(loadFacts(opened.db, TODAY), TODAY, netWorthAsOf(opened.db, TODAY));
const start = () => inputs().startCents;

describe('a payment whose booking is already in the cash', () => {
  it('is not deducted again while the booking waits for its details', () => {
    payment('Rate', TODAY, 30_000);
    expect(start()).toBe(70_000); // due, not booked: 1.000,00 − 300,00
    book(TODAY, -30_000);
    expect(start()).toBe(70_000); // booked: the balance holds it, the plan does not repeat it
    expect(inputs().openOutflows).toEqual([]);
    const report = liquidityReportView(opened.db, TODAY, { horizon: '35d', levers: [] });
    expect(report.report!.startCents).toBe(70_000);
    const preview = accountPreview(opened.db, 'giro', 'EUR', TODAY, 35);
    expect(preview.points!.at(-1)!.balanceCents).toBe(70_000);
    expect(upcoming(opened.db, TODAY, TODAY)[0]).toMatchObject({ bookedUnlinked: true });
    expect(heute(opened.db, { today: TODAY }).accountLiquidity).toEqual(report.accountLiquidity);
  });

  it('stays deducted for another amount, another purpose or an ambiguous booking', () => {
    payment('Rate', TODAY, 30_000);
    book(TODAY, -29_999);
    expect(start()).toBe(100_000 - 29_999 - 30_000);
    book(TODAY, -30_000, 'essen');
    expect(start()).toBe(100_000 - 29_999 - 30_000 - 30_000);
    book(TODAY, -30_000);
    book('2026-10-09', -30_000);
    // Two equally fitting rows: nothing is decided here.
    expect(start()).toBe(100_000 - 29_999 - 4 * 30_000);
  });

  it('agrees with the account preview for a payment booked before its date', () => {
    payment('Rate', '2026-10-12', 30_000);
    book('2026-10-09', -30_000);
    expect(inputs().items).toEqual([]);
    const preview = accountPreview(opened.db, 'giro', 'EUR', TODAY, 35);
    expect(preview.points!.at(-1)!.balanceCents).toBe(70_000);
  });

  it('counts a future-dated raw booking once, on its own day', () => {
    payment('Rate', '2026-10-14', 30_000);
    book('2026-10-13', -30_000);
    const items = inputs().accountItems.filter((i) => i.cents < 0);
    expect(items.map((i) => [i.day, i.cents])).toEqual([['2026-10-13', -30_000]]);
  });

  it('does not receive an income twice', () => {
    payment('Gehalt', '2026-10-12', 200_000, { kind: 'inflow' });
    book('2026-10-09', 200_000);
    expect(inputs().items.filter((i) => i.cents > 0)).toEqual([]);
  });
});

describe('an open link proposal', () => {
  it('is paid for the forecast when the amount is exact, and shown for confirmation', () => {
    payment('Garage', TODAY, 10_000, { payeeId: 'p1' });
    book(TODAY, -10_000, 'miete');
    expect(start()).toBe(80_000); // no proposal yet, category alone proves nothing
    matchOccurrences(opened.db, TODAY);
    expect(start()).toBe(90_000);
    matchOccurrences(opened.db, '2026-10-20');
    const [row] = upcoming(opened.db, TODAY, TODAY);
    expect(row).toMatchObject({ status: 'missed', bookingId: null });
    expect(row!.proposalId).toMatch(/^expected-link:/);
  });

  it('counts as a separate payment again once the owner rejects it', () => {
    payment('Garage', TODAY, 10_000, { payeeId: 'p1' });
    book(TODAY, -10_000);
    expect(start()).toBe(90_000);
    const occurrence = opened.db.select().from(expectedOccurrence).get()!;
    const bookingId = opened.db.select().from(booking).get()!.id;
    linkOccurrence(opened.db, occurrence.id, bookingId, testCtx);
    unlinkOccurrence(opened.db, occurrence.id, testCtx, TODAY);
    expect(start()).toBe(80_000);
  });

  it('is absent for a date that simply was not paid', () => {
    payment('Garage', TODAY, 10_000, { payeeId: 'p1' });
    matchOccurrences(opened.db, '2026-10-20');
    expect(upcoming(opened.db, TODAY, TODAY)[0]).toMatchObject({
      status: 'missed',
      proposalId: null,
    });
  });
});

describe('variable spending next to dated payments', () => {
  beforeEach(() => {
    accounts.update(opened.db, 'giro', { openingBalanceCents: 1_000_000 }, testCtx);
    categories.update(opened.db, 'essen', { kind: 'variable' }, testCtx);
    categories.update(opened.db, 'miete', { kind: 'fixed' }, testCtx);
    categories.update(opened.db, 'reise', { kind: 'fixed' }, testCtx);
  });
  const months = ['2026-07', '2026-08', '2026-09'];
  const club = () =>
    payment('Verein', '2026-07-20', 10_000, { categoryId: 'essen', start: '2026-07-01' });
  const link = (month: string, bookingId: string) => {
    const row = opened.db
      .select()
      .from(expectedOccurrence)
      .where(eq(expectedOccurrence.dueDate, `${month}-20`))
      .get();
    if (row) linkOccurrence(opened.db, row.id, bookingId, testCtx);
  };
  const target = (cents: number) =>
    createEntity(
      opened.db,
      categoryTarget,
      { id: 't', categoryId: 'essen', kind: 'monthly', amountCents: cents, validFrom: '2026-10' },
      testCtx,
    );

  it('leaves the dated payment out of the three-month average', () => {
    for (const m of months) book(`${m}-05`, -30_000, 'essen');
    expect(inputs().variableMonthlyCents).toBe(30_000);
    club();
    for (const m of months) link(m, book(`${m}-20`, -10_000, 'essen'));
    // 400,00 € average, 100,00 € of it deducted by date.
    expect(inputs().variableMonthlyCents).toBe(30_000);
    expect(inputs().variableBasis['2026-10']).toBe('average');
  });

  it('leaves it out of a monthly target and never turns negative', () => {
    club();
    target(40_000);
    expect(inputs().variableMonthlyCents).toBe(30_000);
    expect(inputs().variableBasis['2026-10']).toBe('targets');
    opened.db.update(categoryTarget).set({ amountCents: 5_000 }).run();
    expect(inputs().variableMonthlyCents).toBe(0);
  });

  it('counts a monthly payment due today twelve times a year, not thirteen', () => {
    payment('Kurs', TODAY, 10_000, { categoryId: 'essen', start: '2026-10-01' });
    target(40_000);
    expect(inputs().variableMonthlyCents).toBe(30_000);
  });

  it('does not lower the average for dates without a booking', () => {
    for (const m of months) book(`${m}-05`, -30_000, 'essen');
    club();
    expect(inputs().variableMonthlyCents).toBe(30_000);
  });

  it('does not reduce the average by a payment that was never made', () => {
    for (const m of months) book(`${m}-05`, -30_000, 'essen');
    club();
    opened.db.update(expectedOccurrence).set({ status: 'missed' }).run();
    expect(inputs().variableMonthlyCents).toBe(30_000);
  });
});

describe('targets by month', () => {
  beforeEach(() => {
    accounts.update(opened.db, 'giro', { openingBalanceCents: 10_000_000 }, testCtx);
    categories.update(opened.db, 'essen', { kind: 'variable' }, testCtx);
    categories.update(opened.db, 'miete', { kind: 'fixed' }, testCtx);
    categories.update(opened.db, 'reise', { kind: 'variable' }, testCtx);
  });
  const target = (
    categoryId: string,
    validFrom: string,
    amountCents: number,
    cycle: { everyMonths?: number; targetDate?: string } = {},
  ) =>
    createEntity(
      opened.db,
      categoryTarget,
      {
        id: `${categoryId}-${validFrom}`,
        categoryId,
        kind: 'monthly',
        amountCents,
        validFrom,
        ...cycle,
      },
      testCtx,
    );
  /** Variable spending of the complete months after the current one. */
  const months = () =>
    Object.fromEntries(
      budgetLiquidityForecast(inputs(), 365)
        .months.slice(1, -1)
        .map((m) => [m.month, -m.variableCents]),
    );

  it('uses a target from the month it starts, and the average before', () => {
    for (const m of ['2026-07', '2026-08', '2026-09']) book(`${m}-05`, -30_000, 'essen');
    target('essen', '2026-12', 50_000);
    target('essen', '2027-02', 60_000);
    expect(months()).toMatchObject({
      '2026-11': 30_000,
      '2026-12': 50_000,
      '2027-01': 50_000,
      '2027-02': 60_000,
      '2027-09': 60_000,
    });
  });

  it('deducts four full payments from a yearly target without rounding each month', () => {
    payment('Kurs', '2026-11-15', 4_000, {
      categoryId: 'reise',
      start: '2026-11-15',
      intervalMonths: 3,
    });
    target('reise', '2026-10', 20_000, { everyMonths: 12, targetDate: '2027-03-15' });
    expect(months()['2027-03']).toBe(4_000);
  });

  it('counts a yearly target once, in its due month', () => {
    target('essen', '2026-10', 20_000);
    target('reise', '2026-10', 120_000, { everyMonths: 12, targetDate: '2027-03-15' });
    const rows = months();
    expect(rows['2027-03']).toBe(140_000);
    expect(Object.values(rows).filter((cents) => cents !== 20_000)).toEqual([140_000]);
  });

  it('repeats a quarterly target and spreads one without a date', () => {
    target('reise', '2026-10', 30_000, { everyMonths: 3, targetDate: '2026-11-01' });
    expect(Object.entries(months()).flatMap(([m, cents]) => (cents ? [m] : []))).toEqual([
      '2026-11',
      '2027-02',
      '2027-05',
      '2027-08',
    ]);
    opened.db.update(categoryTarget).set({ targetDate: null }).run();
    expect(new Set(Object.values(months()))).toEqual(new Set([10_000]));
  });

  it('does not count a yearly target next to its planned payment', () => {
    payment('Kurs', '2027-03-15', 120_000, { categoryId: 'reise' });
    target('reise', '2026-10', 120_000, { everyMonths: 12, targetDate: '2027-03-15' });
    expect(new Set(Object.values(months()))).toEqual(new Set([0]));
  });

  const spentOn = (until: string) =>
    budgetLiquidityForecast(inputs(), 365)
      .days.filter((d) => d.day <= until)
      .reduce((sum, d) => sum + d.variableCents, 0);

  it('deducts a yearly target whole on its day, also this month, and not once the day passed', () => {
    target('reise', '2026-10', 120_000, { everyMonths: 12, targetDate: '2026-10-20' });
    expect([spentOn('2026-10-19'), spentOn('2026-10-20'), spentOn('2027-10-09')]).toEqual([
      0, 120_000, 120_000,
    ]);
    opened.db.update(categoryTarget).set({ targetDate: '2026-10-05' }).run();
    expect([spentOn('2027-10-04'), spentOn('2027-10-05')]).toEqual([0, 120_000]);
    opened.db.update(categoryTarget).set({ targetDate: '2026-03-31', everyMonths: 11 }).run();
    expect([spentOn('2027-02-27'), spentOn('2027-02-28')]).toEqual([0, 120_000]);
  });

  it('is not lowered by a payment that ends before the target starts', () => {
    payment('Kurs', '2026-10-20', 12_000, { categoryId: 'essen', start: '2026-10-01' });
    updateExpectedPayment(opened.db, 'Kurs', { endDate: '2027-01-31' }, testCtx, TODAY);
    target('essen', '2026-12', 50_000);
    expect(months()).toMatchObject({
      '2026-12': 38_000,
      '2027-01': 38_000,
      '2027-02': 50_000,
      '2027-09': 50_000,
    });
  });

  it('spreads a quarterly payment and nets a single one only inside its cycle', () => {
    createExpectedPayment(
      opened.db,
      {
        id: 'q',
        name: 'q',
        accountId: 'giro',
        categoryId: 'essen',
        kind: 'outflow',
        rhythm: 'quarterly',
        dueDay: 15,
        dueMonth: 11,
        startDate: '2026-10-01',
      },
      { validFrom: '2026-10-01', amountCents: 30_000 },
      testCtx,
      TODAY,
    );
    target('essen', '2026-10', 40_000);
    expect(new Set(Object.values(months()))).toEqual(new Set([30_000]));
    payment('Kurs', '2027-02-15', 50_000, { categoryId: 'reise' });
    target('reise', '2026-10', 120_000, { everyMonths: 12, targetDate: '2027-03-15' });
    expect(months()).toMatchObject({ '2027-02': 30_000, '2027-03': 100_000 });
  });

  it('shows the same balances on Heute, in the report and per account', () => {
    book('2026-09-05', -30_000, 'essen');
    target('essen', '2026-11', 50_000);
    const report = liquidityReportView(opened.db, TODAY, { horizon: '12m', levers: [] });
    expect(report.variable).toMatchObject({
      basis: 'average',
      monthlyCents: 10_000,
      next: { month: '2026-11', basis: 'targets', monthlyCents: 50_000, varies: false },
    });
    const view = heute(opened.db, { today: TODAY });
    expect(view.accountLiquidity).toEqual(report.accountLiquidity);
    const days = budgetLiquidityForecast(inputs(), 35).days;
    const last = days.at(-1)!;
    expect(report.report!.points.find((p) => p.day === last.day)!.balanceCents).toBe(
      last.balanceCents,
    );
    const household = report.accountLiquidity!.withExpectedInflows.household.days;
    expect(household.find((d) => d.day === last.day)!.balanceCents).toBe(last.balanceCents);
  });
});
