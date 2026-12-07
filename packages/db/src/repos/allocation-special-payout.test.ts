import { beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type OpenedDatabase } from '../client';
import { INCOME_TYPES, payslip } from '../schema';
import { allocationMonth } from './allocation';
import { createBooking } from './bookings';
import { createExpectedPayment } from './expected';
import { seedBasics, testCtx as ctx } from './test-helpers';

let db: OpenedDatabase['db'];

const salary = (date: string, amountCents: number) =>
  createBooking(
    db,
    {
      accountId: 'giro',
      date,
      amountCents,
      splits: [{ categoryId: null, amountCents, incomeTypeId: INCOME_TYPES.salary.id }],
    },
    ctx,
  );
const slip = (
  id: string,
  month: string,
  bookingId: string,
  grossCents: number,
  netCents: number,
  specialType: 'salary13' | 'salary14' | 'other' | null = null,
) =>
  db
    .insert(payslip)
    .values({
      id,
      month,
      kind: specialType ? 'special' : 'regular',
      specialType,
      grossCents,
      netCents,
      bookingId,
    })
    .run();
const expectSpecial = (dueMonth: number, validFrom = '2026-01-01') =>
  createExpectedPayment(
    db,
    {
      name: 'Special salary',
      kind: 'inflow',
      accountId: 'giro',
      payeeId: 'p1',
      incomeTypeId: INCOME_TYPES.special.id,
      rhythm: 'yearly',
      dueDay: 15,
      dueMonth,
    },
    { validFrom, amountCents: 120_000 },
    ctx,
    '2026-01-01',
  );

beforeEach(() => {
  db = createTestDatabase().db;
  seedBasics(db);
});

describe('50/30/20: a special salary counts once (twelfths), not again in its payout month', () => {
  it('takes the special payslip of the payout out of the regular income', () => {
    expectSpecial(6);
    const payout = salary('2026-06-15', 310_000);
    slip('r6', '2026-06', payout, 300_000, 200_000);
    slip('s6', '2026-06', payout, 300_000, 110_000, 'salary13');

    const june = allocationMonth(db, '2026-06', {});
    expect(june.incomeCents).toBe(200_000);
    expect(june.annualIncomeCents).toBe(120_000);
  });

  it('keeps the whole payout when no twelfths are counted for that month', () => {
    // The plan only starts later in the year: nothing is spread, so nothing may be removed.
    expectSpecial(6, '2026-10-01');
    const payout = salary('2026-06-15', 310_000);
    slip('r6', '2026-06', payout, 300_000, 200_000);
    slip('s6', '2026-06', payout, 300_000, 110_000, 'salary13');

    expect(allocationMonth(db, '2026-06', {}).incomeCents).toBe(310_000);
  });

  it('keeps bonuses (special type "other"): they are not part of the twelfths', () => {
    expectSpecial(6);
    const payout = salary('2026-06-15', 250_000);
    slip('r6', '2026-06', payout, 300_000, 200_000);
    slip('b6', '2026-06', payout, 0, 50_000, 'other');

    expect(allocationMonth(db, '2026-06', {}).incomeCents).toBe(250_000);
  });

  it('estimates the special part of a combined payslip by its share of the gross', () => {
    expectSpecial(11);
    slip('r10', '2026-10', salary('2026-10-15', 200_000), 300_000, 200_000);
    const payout = salary('2026-11-13', 380_000);
    slip('r11', '2026-11', payout, 600_000, 380_000);

    expect(allocationMonth(db, '2026-10', {}).incomeCents).toBe(200_000);
    expect(allocationMonth(db, '2026-11', {}).incomeCents).toBe(190_000);
  });

  it('never removes more than the payout counted as income', () => {
    expectSpecial(6);
    const payout = salary('2026-06-15', 100_000);
    slip('s6', '2026-06', payout, 300_000, 110_000, 'salary13');

    expect(allocationMonth(db, '2026-06', {}).incomeCents).toBe(0);
  });
});
