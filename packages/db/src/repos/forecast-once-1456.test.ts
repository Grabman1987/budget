import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
    expect(inputs().variableBasis).toBe('average');
  });

  it('leaves it out of a monthly target and never turns negative', () => {
    club();
    target(40_000);
    expect(inputs().variableMonthlyCents).toBe(30_000);
    expect(inputs().variableBasis).toBe('targets');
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
