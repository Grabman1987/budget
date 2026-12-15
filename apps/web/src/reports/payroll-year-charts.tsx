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

const pct = (r: number) =>
  `${r >= 0 ? '+' : '−'}${new Intl.NumberFormat('de-AT', { maximumFractionDigits: 1 }).format(Math.abs(r) * 100)} %`;

type DevYear = {
  year: string;
  months: number;
  withoutBonusCents: number;
  bonusForYearCents: number | null;
  withBonusCents: number | null;
  averageNetMonthCents: number;
  withoutBonusChange: { cents: number; ratio: number } | null;
  withBonusChange: { cents: number; ratio: number } | null;
};

function useYearBand(years: readonly DevYear[], left: number) {
  const [ref, measured] = useElementWidth<HTMLDivElement>();
  const width = Math.max(260, measured);
  const band = scaleBand()
    .domain(years.map((r) => r.year))
    .range([left, width - 12])
    .paddingInner(0.3)
    .paddingOuter(0.15);
  const mid = (year: string) => (band(year) ?? 0) + band.bandwidth() / 2;
  // Many years on a phone: two-digit years, and the change only where its label fits.
  const yearLabel = (year: string) => (band.step() < 32 ? `’${year.slice(2)}` : year);
  const roomForChange = band.step() >= 44;
  return { ref, width, band, mid, yearLabel, roomForChange };
}

/**
 * Gross salary per year without bonus (ink) with the bonus earned in that year stacked on top
 * (pale; paid in the following year). The label is the change without bonus.
 */
export function SalaryDevelopmentBars({
  years,
  height = 260,
}: {
  years: readonly DevYear[];
  height?: number;
}) {
  useAmountPrivacy();
  const left = 64,
    bottom = height - 40;
  const { ref, width, band, mid, yearLabel, roomForChange } = useYearBand(years, left);
  const y = scaleLinear()
    // Headroom for the change label above the tallest bar.
    .domain([0, Math.max(1, ...years.map((r) => r.withBonusCents ?? r.withoutBonusCents)) * 1.08])
    .nice()
    .range([bottom, 24]);
  const bar = Math.min(40, band.bandwidth());
  return (
    <div ref={ref}>
      <ChartSvg
        className="pp-chart pp-year-bars"
        width={width}
        height={height}
        label="Jahresgehalt brutto ohne Bonus je Kalenderjahr, darauf der Bonus für dieses Jahr (ausgezahlt im Folgejahr); darüber die Veränderung ohne Bonus zum Vorjahr."
        points={chartPoints(
          years.map((r) => r.year),
          (i) => mid(years[i]!.year),
          [
            { name: 'Ohne Bonus', values: years.map((r) => r.withoutBonusCents) },
            {
              name: 'Bonus für das Jahr',
              values: years.map((r) => r.bonusForYearCents),
              color: 'var(--line-2)',
            },
            { name: 'Mit Bonus', values: years.map((r) => r.withBonusCents) },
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
          const x = mid(r.year) - bar / 2;
          const top = r.withBonusCents ?? r.withoutBonusCents;
          return (
            <g key={r.year}>
              <rect
                x={x}
                width={bar}
                y={y(r.withoutBonusCents)}
                height={Math.max(1, bottom - y(r.withoutBonusCents))}
                className="pp-bar-net"
              >
                <title>
                  {r.year} ohne Bonus: {eur(r.withoutBonusCents)}
                </title>
              </rect>
              {r.bonusForYearCents !== null && r.bonusForYearCents > 0 && (
                <rect
                  x={x}
                  width={bar}
                  y={y(top)}
                  height={Math.max(1, y(r.withoutBonusCents) - y(top))}
                  className="pp-bar-gross"
                >
                  <title>
                    Bonus für {r.year}: {eur(r.bonusForYearCents)}
                  </title>
                </rect>
              )}
              {roomForChange && r.withoutBonusChange && (
                <text x={mid(r.year)} y={y(top) - 6} textAnchor="middle">
                  {pct(r.withoutBonusChange.ratio)}
                </text>
              )}
              <text x={mid(r.year)} y={height - 22} textAnchor="middle">
                {yearLabel(r.year)}
              </text>
              {r.months < 12 && (
                <text x={mid(r.year)} y={height - 8} textAnchor="middle">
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

/** Year-on-year change in percent, without bonus (ink) and with bonus (pale), signed. */
export function SalaryGrowthBars({
  years,
  height = 220,
}: {
  years: readonly DevYear[];
  height?: number;
}) {
  const shown = years.filter((r) => r.withoutBonusChange || r.withBonusChange);
  const left = 56,
    bottom = height - 28;
  const { ref, width, band, mid, yearLabel } = useYearBand(shown, left);
  const ratios = shown.flatMap((r) =>
    [r.withoutBonusChange?.ratio, r.withBonusChange?.ratio].filter(
      (v): v is number => v !== undefined,
    ),
  );
  const y = scaleLinear()
    .domain([Math.min(0, ...ratios), Math.max(0.01, ...ratios)])
    .nice()
    .range([bottom, 16]);
  const bar = Math.min(24, band.bandwidth() / 2);
  const rect = (ratio: number, x: number, cls: string, title: string) => (
    <rect
      x={x}
      width={bar}
      y={Math.min(y(0), y(ratio))}
      height={Math.max(1, Math.abs(y(ratio) - y(0)))}
      className={cls}
    >
      <title>{title}</title>
    </rect>
  );
  if (!shown.length) return null;
  return (
    <div ref={ref}>
      <ChartSvg
        className="pp-chart pp-year-bars"
        width={width}
        height={height}
        label="Veränderung des Jahresgehalts zum Vorjahr in Prozent, ohne und mit Bonus; nur zwischen zwei Jahren mit Jänner und Dezember."
        points={chartPoints(
          shown.map((r) => r.year),
          (i) => mid(shown[i]!.year),
          [
            {
              name: 'Ohne Bonus',
              values: shown.map((r) => r.withoutBonusChange?.ratio ?? null),
              format: pct,
            },
            {
              name: 'Mit Bonus',
              values: shown.map((r) => r.withBonusChange?.ratio ?? null),
              format: pct,
              color: 'var(--line-2)',
            },
          ],
        )}
      >
        {y.ticks(4).map((t) => (
          <g key={t}>
            <line x1={left} x2={width - 12} y1={y(t)} y2={y(t)} className="pp-grid" />
            <text x={left - 8} y={y(t) + 4} textAnchor="end">
              {pct(t)}
            </text>
          </g>
        ))}
        {shown.map((r) => (
          <g key={r.year}>
            {r.withoutBonusChange &&
              rect(
                r.withoutBonusChange.ratio,
                mid(r.year) - bar,
                'pp-bar-net',
                `${r.year} ohne Bonus: ${pct(r.withoutBonusChange.ratio)}`,
              )}
            {r.withBonusChange &&
              rect(
                r.withBonusChange.ratio,
                mid(r.year),
                'pp-bar-gross',
                `${r.year} mit Bonus: ${pct(r.withBonusChange.ratio)}`,
              )}
            <text x={mid(r.year)} y={height - 8} textAnchor="middle">
              {yearLabel(r.year)}
            </text>
          </g>
        ))}
      </ChartSvg>
    </div>
  );
}

/** Average net per recorded month of each year, with a dashed least-squares trend. */
export function AverageNetLine({
  years,
  height = 220,
}: {
  years: readonly DevYear[];
  height?: number;
}) {
  useAmountPrivacy();
  const left = 64,
    bottom = height - 28;
  const { ref, width, mid, yearLabel } = useYearBand(years, left);
  const values = years.map((r) => r.averageNetMonthCents);
  const y = scaleLinear()
    .domain([0, Math.max(1, ...values)])
    .nice()
    .range([bottom, 16]);
  const n = values.length,
    mx = (n - 1) / 2,
    my = values.reduce((a, b) => a + b, 0) / Math.max(1, n);
  const slope =
    n > 1
      ? values.reduce((a, v, i) => a + (i - mx) * (v - my), 0) /
        values.reduce((a, _v, i) => a + (i - mx) ** 2, 0)
      : 0;
  const path = line<number>()
    .x((_v, i) => mid(years[i]!.year))
    .y((v) => y(v));
  return (
    <div ref={ref}>
      <ChartSvg
        className="pp-chart pp-years"
        width={width}
        height={height}
        label="Durchschnittliche Netto-Auszahlung je erfasstem Monat und Jahr, mit gestrichelter Trendlinie."
        points={chartPoints(
          years.map((r) => r.year),
          (i) => mid(years[i]!.year),
          [{ name: 'Ø Netto je Monat', values }],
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
        <g className="pp-year pp-year-0">
          {n > 1 && (
            <path
              className="pp-trend"
              d={path(values.map((_v, i) => my + slope * (i - mx))) ?? ''}
            />
          )}
          <path d={path(values) ?? ''} />
          {values.map((v, i) => (
            <circle key={i} cx={mid(years[i]!.year)} cy={y(v)} r={3}>
              <title>
                {years[i]!.year}: {eur(v)}
              </title>
            </circle>
          ))}
        </g>
        {years.map((r) => (
          <text key={r.year} x={mid(r.year)} y={height - 8} textAnchor="middle">
            {yearLabel(r.year)}
          </text>
        ))}
      </ChartSvg>
    </div>
  );
}
