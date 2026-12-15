import { ChartSvg, privateAmount, useAmountPrivacy } from '@budget/ui';
import { scaleBand, scaleLinear } from 'd3-scale';
import { line } from 'd3-shape';
import { chartPoints } from '../charts/tooltip-data';
import { useElementWidth } from '../charts/use-element-width';
import { eur } from '../ledger/format';

const MONTHS = ['Jän', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
const axis = (cents: number) =>
  privateAmount(new Intl.NumberFormat('de-AT', { maximumFractionDigits: 0 }).format(cents / 100));

export type YearSeries = { year: string; values: (number | null)[] };

/** Recorded net payouts as one calendar-year series each (Jän–Dez), oldest first. */
export function payoutYearSeries(
  rows: ReadonlyArray<{ years: ReadonlyArray<{ year: string; netCents: number | null }> }>,
): YearSeries[] {
  const years = rows[0]?.years.map((y) => y.year) ?? [];
  return years.map((year, i) => ({ year, values: rows.map((r) => r.years[i]?.netCents ?? null) }));
}

/**
 * Six-month rolling mean of the recorded payouts, over the calendar months in order (like the
 * owner's workbook: missing months are skipped, a month with no recorded payout in its window stays
 * empty). Display only: the figures stay integer cents, rounded half up.
 */
export function rollingYearSeries(series: readonly YearSeries[], window = 6): YearSeries[] {
  const flat = series.flatMap((s) => s.values);
  return series.map((s, yi) => ({
    year: s.year,
    values: s.values.map((_v, mi) => {
      const end = yi * 12 + mi;
      const seen = flat
        .slice(Math.max(0, end - window + 1), end + 1)
        .filter((v): v is number => v !== null);
      return s.values[mi] === null || !seen.length
        ? null
        : Math.round(seen.reduce((a, b) => a + b, 0) / seen.length);
    }),
  }));
}

/** One ink line per calendar year over Jän–Dez; the newest year is the strongest stroke. */
export function PayrollYearLines({
  series,
  label,
  height = 240,
}: {
  series: readonly YearSeries[];
  label: string;
  height?: number;
}) {
  useAmountPrivacy();
  const [ref, measured] = useElementWidth<HTMLDivElement>();
  const width = Math.max(260, measured);
  const left = 64,
    right = 52,
    bottom = height - 28;
  const known = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  // Zoomed to the recorded range (years differ by a few percent; from zero they would coincide).
  const low = known.length ? Math.min(...known) : 0,
    high = known.length ? Math.max(...known) : 1;
  const pad = Math.max(high - low, 1) * 0.08;
  const y = scaleLinear()
    .domain([Math.max(0, low - pad), high + pad])
    .nice()
    .range([bottom, 12]);
  const x = scaleLinear()
    .domain([0, 11])
    .range([left, width - right]);
  const path = line<number | null>()
    .defined((v) => v !== null)
    .x((_v, i) => x(i))
    .y((v) => y(v ?? 0));
  const rank = (i: number) => Math.min(3, series.length - 1 - i);
  // Year labels at each line's last point, pushed apart so equal end values stay readable.
  const ends = series
    .map((s, i) => {
      const last = s.values.reduce<number>((at, v, mi) => (v === null ? at : mi), -1);
      return { i, last, at: last >= 0 ? y(s.values[last]!) : 0 };
    })
    .filter((e) => e.last >= 0)
    .sort((a, b) => a.at - b.at);
  ends.forEach((e, k) => {
    if (k > 0) e.at = Math.max(e.at, ends[k - 1]!.at + 12);
  });
  const labelAt = new Map(ends.map((e) => [e.i, e]));
  return (
    <div ref={ref}>
      <ChartSvg
        className="pp-chart pp-years"
        width={width}
        height={height}
        label={label}
        points={chartPoints(
          MONTHS,
          x,
          [...series].reverse().map((s) => ({ name: s.year, values: s.values })),
        )}
      >
        {y.ticks(4).map((t) => (
          <g key={t}>
            <line x1={left} x2={width - right} y1={y(t)} y2={y(t)} className="pp-grid" />
            <text x={left - 8} y={y(t) + 4} textAnchor="end">
              {axis(t)}
            </text>
          </g>
        ))}
        {series.map((s, i) => {
          const end = labelAt.get(i);
          return (
            <g key={s.year} className={`pp-year pp-year-${rank(i)}`}>
              <path d={path(s.values) ?? ''} />
              {s.values.map((v, mi) =>
                v === null ? null : (
                  <circle key={mi} cx={x(mi)} cy={y(v)} r={2.5}>
                    <title>
                      {MONTHS[mi]} {s.year}: {eur(v)}
                    </title>
                  </circle>
                ),
              )}
              {end && (
                <text x={x(end.last) + 6} y={end.at + 4}>
                  {s.year}
                </text>
              )}
            </g>
          );
        })}
        {MONTHS.map((m, i) =>
          width < 420 && i % 3 !== 0 ? null : (
            <text key={m} x={x(i)} y={height - 8} textAnchor="middle">
              {m}
            </text>
          ),
        )}
      </ChartSvg>
    </div>
  );
}

/** Gross (pale) and net (ink) per calendar year, with the gross change to the prior year. */
export function PayrollYearBars({
  years,
  height = 240,
}: {
  years: ReadonlyArray<{
    year: string;
    months: number;
    grossCents: number;
    netCents: number;
    changeRatio: number | null;
  }>;
  height?: number;
}) {
  useAmountPrivacy();
  const [ref, measured] = useElementWidth<HTMLDivElement>();
  const width = Math.max(260, measured);
  const left = 64,
    bottom = height - 40;
  const y = scaleLinear()
    .domain([0, Math.max(1, ...years.map((r) => r.grossCents))])
    .nice()
    .range([bottom, 24]);
  const band = scaleBand()
    .domain(years.map((r) => r.year))
    .range([left, width - 12])
    .paddingInner(0.3)
    .paddingOuter(0.15);
  const bar = Math.min(28, band.bandwidth() / 2);
  const pct = (r: number) =>
    `${r >= 0 ? '+' : '−'}${new Intl.NumberFormat('de-AT', { maximumFractionDigits: 1 }).format(Math.abs(r) * 100)} %`;
  return (
    <div ref={ref}>
      <ChartSvg
        className="pp-chart pp-year-bars"
        width={width}
        height={height}
        label="Jahresgehalt brutto und netto je Kalenderjahr, mit Veränderung des Bruttos zum Vorjahr bei gleichen erfassten Monaten."
        points={chartPoints(
          years.map((r) => r.year),
          (i) => (band(years[i]!.year) ?? 0) + band.bandwidth() / 2,
          [
            { name: 'Brutto', values: years.map((r) => r.grossCents), color: 'var(--line-2)' },
            { name: 'Netto', values: years.map((r) => r.netCents) },
          ],
        )}
      >
        {y.ticks(4).map((t) => (
          <g key={t}>
            <line x1={left} x2={width - 12} y1={y(t)} y2={y(t)} className="pp-grid" />
            <text x={left - 8} y={y(t) + 4} textAnchor="end">
              {axis(t)}
            </text>
          </g>
        ))}
        {years.map((r) => {
          const mid = (band(r.year) ?? 0) + band.bandwidth() / 2;
          return (
            <g key={r.year}>
              <rect
                x={mid - bar}
                width={bar}
                y={y(r.grossCents)}
                height={Math.max(1, bottom - y(r.grossCents))}
                className="pp-bar-gross"
              >
                <title>
                  {r.year} Brutto: {eur(r.grossCents)}
                </title>
              </rect>
              <rect
                x={mid}
                width={bar}
                y={y(r.netCents)}
                height={Math.max(1, bottom - y(r.netCents))}
                className="pp-bar-net"
              >
                <title>
                  {r.year} Netto: {eur(r.netCents)}
                </title>
              </rect>
              {r.changeRatio !== null && (
                <text x={mid} y={y(r.grossCents) - 6} textAnchor="middle">
                  {pct(r.changeRatio)}
                </text>
              )}
              <text x={mid} y={height - 22} textAnchor="middle">
                {r.year}
              </text>
              {r.months < 12 && (
                <text x={mid} y={height - 8} textAnchor="middle">
                  {r.months} Mon.
                </text>
              )}
            </g>
          );
        })}
      </ChartSvg>
    </div>
  );
}
