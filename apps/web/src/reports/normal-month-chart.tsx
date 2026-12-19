import type { NormalMonthMonth } from '@budget/domain';
import { AxisLine, ChartSvg, Graticule, XTicks, useAmountPrivacy } from '@budget/ui';
import { chartPoints } from '../charts/tooltip-data';
import { eur } from '../ledger/format';
import { euroAxis, yTicks } from '../wealth/networth-model';
import { monthLong, monthShort } from './spending-shared';
import { ChartBox, labelIndexes } from './table-charts';

// The same plot frame as the other report charts, so `labelIndexes` fits.
const L = 48;
const R = 12;
const T = 20;
const B = 28;

/**
 * Two columns per month on one euro axis. Left: running salary, with special payments set on top
 * as an outline. Right: running expenses (with loan instalments), periodic costs on top as an
 * outline. A month that cannot be separated shows its whole salary as an outline only.
 */
export function NormalMonthChart({
  months,
  onOpen,
}: {
  months: readonly NormalMonthMonth[];
  onOpen: (month: string) => void;
}) {
  useAmountPrivacy();
  const height = 280;
  const income = (m: NormalMonthMonth) => m.salaryCents + m.inseparableCents + m.specialCents;
  const running = (m: NormalMonthMonth) => m.runningCents + m.debtCents;
  return (
    <ChartBox height={height}>
      {(W) => {
        const tops = months.flatMap((m) => [
          income(m) / 100,
          (Math.max(0, running(m)) + Math.max(0, m.periodicCents)) / 100,
        ]);
        const hi = Math.max(1, ...tops) * 1.06;
        const bw = (W - L - R) / Math.max(1, months.length);
        const x = (i: number) => L + (i + 0.5) * bw;
        const y = (v: number) => height - B - (Math.max(0, v) / hi) * (height - B - T);
        const ticks = yTicks(0, hi, 4);
        const axis = euroAxis(ticks);
        const labels = labelIndexes(months.length, W);
        const col = bw * 0.34;
        const box = (className: string, left: number, from: number, to: number, key: string) =>
          to > from ? (
            <rect
              key={key}
              className={className}
              x={left}
              width={col}
              y={y(to / 100)}
              height={Math.max(0, y(from / 100) - y(to / 100))}
            />
          ) : null;
        const last = months.at(-1);
        return (
          <ChartSvg
            width={W}
            height={height}
            testId="normal-month-chart"
            label={`Laufendes Gehalt und laufende Ausgaben in Euro je Monat, ${months.length} Monate; Sonderzahlungen und periodische Kosten als Umriss darüber. Alle Werte stehen in der Tabelle „Monatswerte“ darunter.${
              last
                ? ` Zuletzt ${monthLong(last.month)}: ${
                    last.inseparable
                      ? `Gehalt nicht trennbar ${eur(last.inseparableCents)}`
                      : `laufendes Gehalt ${eur(last.salaryCents)}`
                  }, laufende Ausgaben ${eur(running(last))}.`
                : ''
            }`}
            points={chartPoints(
              months.map((m) => m.month),
              x,
              [
                {
                  name: 'Laufendes Gehalt',
                  values: months.map((m) => (m.inseparable || m.missing ? null : m.salaryCents)),
                  color: 'var(--rule-strong)',
                },
                {
                  name: 'Gehalt, nicht trennbar',
                  values: months.map((m) => (m.inseparable ? m.inseparableCents : null)),
                  color: 'var(--rule-strong)',
                },
                {
                  name: 'Sonderzahlungen',
                  values: months.map((m) => (m.specialCents ? m.specialCents : null)),
                  color: 'var(--rule-strong)',
                },
                {
                  name: 'Laufende Ausgaben',
                  values: months.map(running),
                  color: 'var(--ink-3)',
                },
                {
                  name: 'Periodische Kosten',
                  values: months.map((m) => (m.periodicCents ? m.periodicCents : null)),
                  color: 'var(--ink-3)',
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
            {months.map((m, i) => {
              const left = x(i) - col - 1;
              const right = x(i) + 1;
              const salary = m.salaryCents + m.inseparableCents;
              const spent = Math.max(0, running(m));
              return (
                <g key={m.month}>
                  {box(m.inseparable ? 'nm-apart' : 'nm-salary', left, 0, salary, 'salary')}
                  {box('nm-apart', left, salary, salary + m.specialCents, 'special')}
                  {box('nm-running', right, 0, spent, 'running')}
                  {box('nm-periodic', right, spent, spent + m.periodicCents, 'periodic')}
                </g>
              );
            })}
            <AxisLine x1={L} x2={W - R} y={y(0)} />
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
