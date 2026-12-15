import { describe, expect, it } from 'vitest';
import type { CapturedPayslip } from './payroll-projects';
import { bonusSalaryYears } from './payroll-bonus';

const slip = (
  month: string,
  gross: number,
  lines: CapturedPayslip['lines'] = [],
): CapturedPayslip =>
  ({
    id: month + gross,
    month,
    kind: 'regular',
    specialType: null,
    grossCents: gross,
    svCents: 0,
    taxCents: 0,
    netCents: gross / 2,
    bookingId: null,
    receiptId: null,
    lines,
  }) as CapturedPayslip;
const year = (y: string, gross: number, extra: Record<string, CapturedPayslip['lines']> = {}) =>
  Array.from({ length: 12 }, (_, i) => {
    const m = `${y}-${String(i + 1).padStart(2, '0')}`;
    return slip(m, gross, extra[m] ?? []);
  });
const bonus = (label: string, cents: number) => [
  { section: 'earning' as const, label, amountCents: cents },
];

describe('salaryYears', () => {
  it('attributes a bonus to the year named in its label and compares complete years', () => {
    const rows = bonusSalaryYears([
      ...year('2024', 1_000),
      ...year('2025', 1_100, { '2025-04': bonus('Mitarbeiterbonus 2024', 600) }),
      ...year('2026', 1_200, { '2026-04': bonus('Bonus 2025', 900) }),
    ]);
    expect(
      rows.map((r) => [
        r.year,
        r.withoutBonusCents,
        r.bonusPaidCents,
        r.bonusForYearCents,
        r.withBonusCents,
      ]),
    ).toEqual([
      ['2024', 12_000, 0, 600, 12_600],
      ['2025', 13_200, 600, 900, 14_100],
      ['2026', 14_400, 900, null, null],
    ]);
    expect(rows[1]!.withoutBonusChange).toEqual({ cents: 1_200, ratio: 0.1 });
    expect(rows[1]!.withBonusChange!.cents).toBe(1_500);
    expect(rows[2]!.withBonusChange).toBeNull();
  });

  it('a month between two jobs does not block the comparison, a missing year end does', () => {
    const gap = year('2021', 1_000).filter((p) => p.month !== '2021-08');
    const rows = bonusSalaryYears([...gap, ...year('2022', 1_100)]);
    expect(rows[0]!.months).toBe(11);
    expect(rows[1]!.withoutBonusChange!.cents).toBe(13_200 - 11_000);
    const open = year('2022', 1_100).filter((p) => p.month !== '2022-12');
    expect(bonusSalaryYears([...gap, ...open])[1]!.withoutBonusChange).toBeNull();
  });

  it('a bonus without a year counts for the year before payment; partial years are not compared', () => {
    const rows = bonusSalaryYears([
      slip('2023-12', 1_000),
      ...year('2024', 1_000, { '2024-06': bonus('Bonus SZ', 300) }),
    ]);
    expect(rows[0]!.bonusForYearCents).toBe(300);
    expect(rows[1]!.withoutBonusChange).toBeNull();
    expect(rows[1]!.averageNetMonthCents).toBe(500);
  });
});
