import { describe, expect, it } from 'vitest';
import { payoutYearSeries, rollingYearSeries } from './payroll-year-charts';

const row = (a: number | null, b: number | null) => ({
  years: [
    { year: '2025', netCents: a },
    { year: '2026', netCents: b },
  ],
});

describe('payroll year charts', () => {
  it('turns the month-by-year table into one series per year', () => {
    const rows = Array.from({ length: 12 }, (_, i) =>
      row(i === 11 ? 100 : null, i < 2 ? 200 : null),
    );
    expect(payoutYearSeries(rows)).toEqual([
      { year: '2025', values: [...Array(11).fill(null), 100] },
      { year: '2026', values: [200, 200, ...Array(10).fill(null)] },
    ]);
  });

  it('averages the last six calendar months across the year boundary and skips gaps', () => {
    const series = [
      { year: '2025', values: [...Array(10).fill(null), 100, 300] },
      { year: '2026', values: [200, null, ...Array(10).fill(null)] },
    ];
    const [y25, y26] = rollingYearSeries(series);
    expect(y25!.values.slice(10)).toEqual([100, 200]);
    expect(y26!.values.slice(0, 2)).toEqual([200, null]);
  });
});
