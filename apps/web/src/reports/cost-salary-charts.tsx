import type { CostSalaryResult } from '@budget/domain';
import {
  AxisLine,
  ChartSvg,
  Graticule,
  Line,
  XTicks,
  useAmountPrivacy,
  type Point,
} from '@budget/ui';
import { chartPoints } from '../charts/tooltip-data';
import { eur } from '../ledger/format';
import { euroAxis, yTicks } from '../wealth/networth-model';
import { coverageText, shareText } from './cost-salary-model';
import { monthLong, monthShort } from './spending-shared';
import { ChartBox, labelIndexes } from './table-charts';

// The same plot frame as the other report charts, so `labelIndexes` fits.
const L = 48;
const R = 12;
const T = 20;
const B = 28;

type Open = (scope: string) => void;

/** Consecutive runs of points: a month without salary interrupts the line. */
function runs<T>(items: readonly T[], value: (item: T, i: number) => Point | null): Point[][] {
  const out: Point[][] = [[]];
  items.forEach((item, i) => {
    const point = value(item, i);
    if (point) out.at(-1)!.push(point);
    else out.push([]);
  });
  // A single month between two gaps still shows: a short stroke instead of an invisible point.
  return out.flatMap((r): Point[][] =>
    r.length === 1
      ? [
          [
            [r[0]![0] - 4, r[0]![1]],
            [r[0]![0] + 4, r[0]![1]],
          ],
        ]
      : r.length
        ? [r]
        : [],
  );
}

/** Euros per month on one axis: salary columns, yearly mean as a step, costs and own share. */
export function CostSalaryMonthsChart({
  data,
  onOpen,
}: {
  data: Pick<CostSalaryResult, 'months' | 'years'>;
  onOpen: Open;
}) {
  useAmountPrivacy();
  const { months, years } = data;
  const height = 280;
  const meanOf = new Map(years.map((y) => [y.year, y.averageSalaryCents]));
  const mean = (month: string) => meanOf.get(month.slice(0, 4)) ?? null;
  return (
    <ChartBox height={height}>
      {(W) => {
        const values = months.flatMap((m) =>
          m.counted ? [m.salaryCents / 100, m.costCents / 100, m.ownCents / 100] : [],
        );
        const hi = Math.max(1, ...values) * 1.06;
        const lo = Math.min(0, ...values) * 1.06;
        const bw = (W - L - R) / Math.max(1, months.length);
        const x = (i: number) => L + (i + 0.5) * bw;
        const y = (v: number) => height - B - ((v - lo) / (hi - lo)) * (height - B - T);
        const ticks = yTicks(lo, hi, 4);
        const axis = euroAxis(ticks);
        const labels = labelIndexes(months.length, W);
        // One step per year over its months; neighbouring years join to a step line.
        const step = months.flatMap((m, i): Point[] => {
          const v = mean(m.month);
          return v === null
            ? []
            : [
                [L + i * bw, y(v / 100)],
                [L + (i + 1) * bw, y(v / 100)],
              ];
        });
        const last = months.filter((m) => m.counted).at(-1);
        return (
          <ChartSvg
            width={W}
            height={height}
            testId="cost-salary-months-chart"
            label={`Gehalt und Kosten in Euro je Monat, ${months.length} Monate.${
              last
                ? ` Zuletzt ${monthLong(last.month)}: Gehalt ${eur(last.salaryCents)}, Kosten ${eur(
                    last.costCents,
                  )}, eigener Anteil ${eur(last.ownCents)}.`
                : ''
            }`}
            points={chartPoints(
              months.map((m) => m.month),
              x,
              [
                {
                  name: 'Gehalt',
                  values: months.map((m) => (m.counted ? m.salaryCents : null)),
                  color: 'var(--rule-strong)',
                },
                {
                  name: 'Ø Gehalt im Jahr',
                  values: months.map((m) => mean(m.month)),
                  color: 'var(--ink-2)',
                },
                {
                  name: 'Kosten gesamt',
                  values: months.map((m) => (m.counted ? m.costCents : null)),
                },
                {
                  name: 'Eigener Anteil',
                  values: months.map((m) => (m.counted ? m.ownCents : null)),
                },
              ],
            )}
          >
            <Graticule
              x1={L}
              x2={W - R}
              lines={ticks.map((v) => ({ y: y(v), label: axis.label(v) }))}
            />
            <text className="cs-tick" x={L - 8} y={10} textAnchor="end">
              {axis.unit}
            </text>
            {months.map((m, i) =>
              m.counted ? (
                <rect
                  key={m.month}
                  className="cs-salary"
                  x={x(i) - bw * 0.36}
                  width={bw * 0.72}
                  y={y(m.salaryCents / 100)}
                  height={Math.max(0, y(0) - y(m.salaryCents / 100))}
                />
              ) : null,
            )}
            <AxisLine x1={L} x2={W - R} y={y(0)} />
            <Line kind="previous" points={step} className="cs-mean" />
            {runs(months, (m, i) => (m.counted ? [x(i), y(m.costCents / 100)] : null)).map((p) => (
              <Line key={p[0]![0]} kind="actual" points={p} />
            ))}
            {runs(months, (m, i) => (m.counted ? [x(i), y(m.ownCents / 100)] : null)).map((p) => (
              <Line key={p[0]![0]} kind="forecast" points={p} />
            ))}
            {months.map((m, i) => (
              <rect
                key={`hit-${m.month}`}
                className="cs-hit"
                data-month={m.month}
                x={L + i * bw}
                width={bw}
                y={T}
                height={height - B - T}
                onClick={() => onOpen(m.month)}
              />
            ))}
            <XTicks
              y={height - 8}
              ticks={months.flatMap((m, i) =>
                labels.has(i) ? [{ x: x(i), label: monthShort(m.month) }] : [],
              )}
            />
          </ChartSvg>
        );
      }}
    </ChartBox>
  );
}

/** Percent of the net salary per year: total costs and own share, value above each column. */
export function CostSalaryYearsChart({
  years,
  onOpen,
}: {
  years: CostSalaryResult['years'];
  onOpen: Open;
}) {
  useAmountPrivacy();
  const height = 260;
  const bottom = height - 40;
  return (
    <ChartBox height={height}>
      {(W) => {
        const values = years.flatMap((r) => [r.totalBp ?? 0, r.ownBp ?? 0]);
        const hi = Math.max(100, ...values) * 1.12;
        const lo = Math.min(0, ...values) * 1.12;
        const band = (W - L - R) / Math.max(1, years.length);
        const mid = (i: number) => L + (i + 0.5) * band;
        const bar = Math.min(44, band * 0.34);
        const y = (v: number) => bottom - ((v - lo) / (hi - lo)) * (bottom - T);
        const ticks = yTicks(lo, hi, 4);
        // Narrow columns: no percent sign above them, the axis carries the unit.
        const text = (bp: number | null) =>
          bar < 40 ? shareText(bp).replace(/\s*%$/, '') : shareText(bp);
        return (
          <ChartSvg
            width={W}
            height={height}
            testId="cost-salary-years-chart"
            label={`Anteil am Nettogehalt je Jahr in Prozent. ${years
              .map(
                (r) =>
                  `${r.year}: gesamt ${shareText(r.totalBp)}, eigener Anteil ${shareText(r.ownBp)}`,
              )
              .join('; ')}.`}
            points={chartPoints(
              years.map((r) => r.year),
              mid,
              [
                {
                  name: 'Kosten gesamt',
                  values: years.map((r) => r.totalBp),
                  format: shareText,
                  color: 'var(--line-2)',
                },
                { name: 'Eigener Anteil', values: years.map((r) => r.ownBp), format: shareText },
              ],
            )}
          >
            <Graticule
              x1={L}
              x2={W - R}
              lines={ticks.map((v) => ({ y: y(v), label: shareText(v) }))}
            />
            <AxisLine x1={L} x2={W - R} y={y(0)} />
            {years.map((r, i) => (
              <g key={r.year} className="cs-year" onClick={() => onOpen(r.year)}>
                <rect className="cs-hit" x={L + i * band} width={band} y={T} height={bottom - T} />
                {(
                  [
                    ['cs-total', r.totalBp ?? 0, mid(i) - bar - 2],
                    ['cs-own', r.ownBp ?? 0, mid(i) + 2],
                  ] as const
                ).map(([cls, bp, left]) => (
                  <g key={cls}>
                    <rect
                      className={cls}
                      x={left}
                      width={bar}
                      y={Math.min(y(0), y(bp))}
                      height={Math.abs(y(0) - y(bp))}
                    />
                    <text
                      className="cs-value"
                      x={left + bar / 2}
                      y={Math.min(y(0), y(bp)) - 6}
                      textAnchor="middle"
                    >
                      {text(bp)}
                    </text>
                  </g>
                ))}
                <text className="cs-tick" x={mid(i)} y={height - 22} textAnchor="middle">
                  {r.year}
                </text>
                <text className="cs-tick" x={mid(i)} y={height - 6} textAnchor="middle">
                  {coverageText(r)}
                </text>
              </g>
            ))}
          </ChartSvg>
        );
      }}
    </ChartBox>
  );
}
