import { useQuery } from '@tanstack/react-query';
import type { DepotHistoryPoint } from '@budget/db';
import type { Period, WindowPerformance } from '@budget/domain';
import {
  AxisLine,
  ChartSvg,
  Graticule,
  Line,
  LineLegend,
  Segmented,
  StepLine,
  XTicks,
  privateAmount,
  useAmountPrivacy,
  type Point,
} from '@budget/ui';
import { useState, type ReactNode } from 'react';
import { useElementWidth } from '../charts/use-element-width';
import { SignedMoney, percentText } from '../pages/portfolio-report-shared';
import { monthTickLabel, monthTicks, portfolioIndexAxis, yTicks } from '../wealth/networth-model';
import { eur, eurWhole, longDay, shortDay } from './format';
import { depotHistoryQuery } from './depot-history-api';
import { ErrorNote, LoadingNote } from './states';
import './depot-history.css';

const RANGES: ReadonlyArray<{ value: Period; label: string }> = [
  { value: '3M', label: '3 M' },
  { value: 'YTD', label: 'YTD' },
  { value: '1J', label: '1 J' },
  { value: '3J', label: '3 J' },
  { value: 'Alles', label: 'Alles' },
];
const MODES = [
  { value: 'value', label: 'Wert' },
  { value: 'return', label: 'Rendite' },
] as const;
type Mode = (typeof MODES)[number]['value'];

const percent = (rate: number | null) =>
  privateAmount(percentText(rate, { sign: true, digits: 2 }));
const axisPercent = new Intl.NumberFormat('de-AT', { maximumFractionDigits: 2 });
/** Closer flow markers (savings plans, round-ups) would hide the line; the step line shows them. */
const MARKER_GAP = 16;

/** Drops the empty days before the depot was used, keeping one day as the start. */
export function usedHistory(rows: ReadonlyArray<DepotHistoryPoint>) {
  const first = rows.findIndex((row) => row.valueCents !== 0 || row.investedCents !== 0);
  return rows.slice(Math.max(0, first - 1));
}

/** Depotentwicklung: value (EUR) or time-weighted return (%) over the chosen range. */
export function DepotHistory({ accountId }: { accountId: string }) {
  useAmountPrivacy();
  const [mode, setMode] = useState<Mode>('value');
  const [range, setRange] = useState<Period>('1J');
  const query = useQuery(depotHistoryQuery(accountId, range));
  const rows: ReadonlyArray<DepotHistoryPoint> = usedHistory(query.data?.history ?? []);
  const hasValue = rows.some((row) => row.valueCents !== 0);
  return (
    <section className="depot-history" aria-label="Depotentwicklung" data-testid="depot-history">
      <div className="depot-history-controls">
        <Segmented
          label="Darstellung"
          options={MODES}
          value={mode}
          onChange={setMode}
          className="depot-history-mode"
        />
        <Segmented
          label="Zeitraum"
          options={RANGES}
          value={range}
          onChange={setRange}
          className="depot-history-range"
        />
      </div>
      {query.isPending && <LoadingNote what="Depotentwicklung" />}
      {query.isError && (
        <ErrorNote
          what="Depotentwicklung"
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      )}
      {query.data && !hasValue && (
        <p className="kmeta">Für diesen Zeitraum liegt noch keine Depotentwicklung vor.</p>
      )}
      {query.data && hasValue && (
        <>
          {query.data.performance && <Figures performance={query.data.performance} mode={mode} />}
          <HistoryChart rows={rows} mode={mode} />
        </>
      )}
    </section>
  );
}

/** "Paid in" of a window that opens with holdings contains their value on the first day. */
const paidInLabel = (startValueCents: number) =>
  startValueCents === 0 ? 'Eingezahlt' : 'Eingezahlt inkl. Startwert';

function Figures({ performance, mode }: { performance: WindowPerformance; mode: Mode }) {
  const figures: [string, ReactNode][] = [
    ['Wert', eur(performance.endValueCents)],
    [
      paidInLabel(performance.startValueCents),
      eur(performance.startValueCents + performance.contributionsCents),
    ],
    ['Gewinn im Zeitraum', <SignedMoney key="gain" cents={performance.gainCents} />],
    ['Rendite (zeitgewichtet)', percent(performance.ttwror)],
    ...(mode === 'return'
      ? ([['Größter Rückgang', percent(performance.maxDrawdown)]] as [string, ReactNode][])
      : []),
  ];
  return (
    <dl className="depot-history-figures" data-testid="depot-history-figures">
      {figures.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function HistoryChart({ rows, mode }: { rows: ReadonlyArray<DepotHistoryPoint>; mode: Mode }) {
  useAmountPrivacy();
  const [ref, measured] = useElementWidth<HTMLDivElement>();
  const width = measured || 320;
  const valueMode = mode === 'value';
  const from = rows[0]!.date,
    to = rows.at(-1)!.date;
  // Percent points around 0, so that 0 % is always one of the round axis values.
  const values = rows.map((row) =>
    valueMode ? row.valueCents : row.index === null ? null : row.index - 100,
  );
  const known = values.filter((value): value is number => value !== null);
  const axis = portfolioIndexAxis([
    ...known,
    ...(valueMode ? rows.map((row) => row.investedCents) : [0]),
  ]);
  const lo =
    valueMode && rows.every((row) => Math.min(row.valueCents, row.investedCents) >= 0)
      ? Math.max(0, axis.min)
      : axis.min;
  // The coarsest round grid that still has three lines.
  const ticks =
    [4, 5, 6].map((n) => yTicks(lo, axis.max, n)).find((list) => list.length >= 3) ?? axis.ticks;
  // Whole euros unless the grid is finer than one euro.
  const euroLabel = ticks.some((tick) => Math.round(tick) % 100 !== 0) ? eur : eurWhole;
  const tickLabel = (tick: number) =>
    valueMode
      ? euroLabel(Math.round(tick) || 0)
      : `${axisPercent.format(Number(tick.toFixed(6)) || 0)} %`.replace('-', '−');
  const height = 220,
    left = Math.max(...ticks.map((tick) => tickLabel(tick).length), 4) * 7 + 10,
    right = width - 8,
    top = 10,
    bottom = height - 26;
  const first = Date.parse(from);
  const span = Math.max(1, Date.parse(to) - first);
  const x = (date: string) => left + ((Date.parse(date) - first) / span) * (right - left);
  const y = (value: number) => top + ((axis.max - value) / (axis.max - lo)) * (bottom - top);
  const segments: Point[][] = [[]];
  values.forEach((value, i) => {
    if (value === null) segments.push([]);
    else segments.at(-1)!.push([x(rows[i]!.date), y(value)]);
  });
  const paidIn = paidInLabel(rows[0]!.investedCents);
  const flowOf = (i: number) => (i ? rows[i]!.investedCents - rows[i - 1]!.investedCents : 0);
  const flows = rows
    .map((row, i) => ({ date: row.date, valueCents: row.valueCents, cents: flowOf(i) }))
    .filter((flow) => flow.cents !== 0);
  const markers = valueMode && flows.length * MARKER_GAP <= right - left ? flows : [];
  const dateTicks = monthTicks(
    rows.map((row) => row.date),
    right - left,
  ).filter(({ day }) => x(day) >= left + 66 && x(day) <= right - 66);
  // Beyond a year the month alone is ambiguous.
  const tickText = (day: string) =>
    span > 400 * 86_400_000
      ? `${monthTickLabel(day).slice(0, 3)} ${day.slice(2, 4)}`
      : monthTickLabel(day);
  const endLabel = (day: string) => `${shortDay(day)}${day.slice(2, 4)}`;
  return (
    <figure className="depot-history-figure" data-testid="depot-history-chart" data-mode={mode}>
      <div ref={ref}>
        <ChartSvg
          width={width}
          height={height}
          label={`${valueMode ? 'Depotwert und Einzahlungen' : 'Zeitgewichtete Rendite des Depots'} von ${longDay(from)} bis ${longDay(to)}`}
          testId="depot-history-svg"
          points={rows.map((row, i) => ({
            date: row.date,
            x: x(row.date),
            series: valueMode
              ? [
                  { name: 'Wert', value: eur(row.valueCents) },
                  { name: paidIn, value: eur(row.investedCents), color: 'var(--future)' },
                  ...(flowOf(i) === 0
                    ? []
                    : [
                        {
                          name: flowOf(i) > 0 ? 'Zufluss' : 'Abfluss',
                          value: eur(Math.abs(flowOf(i))),
                          color: 'var(--ink)',
                        },
                      ]),
                ]
              : [
                  {
                    name: 'Rendite (zeitgewichtet)',
                    value: percent(row.index === null ? null : row.index / 100 - 1),
                  },
                ],
          }))}
        >
          <Graticule
            x1={left}
            x2={right}
            lines={ticks.map((tick) => ({ y: y(tick), label: tickLabel(tick) }))}
          />
          {!valueMode && <AxisLine x1={left} x2={right} y={y(0)} />}
          {valueMode && (
            <StepLine
              points={rows.map((row): Point => [x(row.date), y(row.investedCents)])}
              kind="actual"
              className="depot-history-paid"
              draw={false}
            />
          )}
          {segments
            .filter((segment) => segment.length > 0)
            .map((segment, i) =>
              segment.length > 1 ? (
                <Line key={i} points={segment} kind="actual" draw={false} />
              ) : (
                <circle key={i} cx={segment[0]![0]} cy={segment[0]![1]} r={3} fill="var(--line)" />
              ),
            )}
          {markers.map((flow) => (
            <circle
              key={flow.date}
              cx={x(flow.date)}
              cy={y(flow.valueCents)}
              r={3}
              className={flow.cents > 0 ? 'depot-history-in' : 'depot-history-out'}
            />
          ))}
          <XTicks
            y={height - 6}
            ticks={dateTicks.map(({ day }) => ({ x: x(day), label: tickText(day) }))}
          />
          <text x={left} y={height - 6} className="svg-label">
            {endLabel(from)}
          </text>
          <text x={right} y={height - 6} textAnchor="end" className="svg-label">
            {endLabel(to)}
          </text>
        </ChartSvg>
      </div>
      {valueMode && (
        <LineLegend
          items={[
            { kind: 'actual', label: 'Wert' },
            { kind: 'actual', label: paidIn, className: 'depot-history-paid' },
            ...(markers.some((flow) => flow.cents > 0)
              ? [{ kind: 'circle' as const, label: 'Zufluss', className: 'depot-history-in' }]
              : []),
            ...(markers.some((flow) => flow.cents < 0)
              ? [{ kind: 'circle' as const, label: 'Abfluss', className: 'depot-history-out' }]
              : []),
          ]}
        />
      )}
    </figure>
  );
}
