import { useIsPhone } from '@budget/ui';
import { useElementWidth } from '../charts/use-element-width';
import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import { ReportBodyDisclosure } from './report-body-disclosure';
import { bankCostsCalculation } from './budget-cost-inflation-presentation';
import './budget-cost-inflation-redesign.css';
import type { ReactNode } from 'react';
import {
  AxisLine,
  ChartSvg,
  DimensionChain,
  Graticule,
  Line,
  LineLegend,
  XTicks,
  useAmountPrivacy,
} from '@budget/ui';
import { cents, formatDecimal, monthlyInterestCents } from '@budget/domain';
import type { BankCostsReport, CreditLineRow } from '@budget/db';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { request } from '../api/http';
import { chartPoints } from '../charts/tooltip-data';
import { eur, longDay, nativeCurrency } from '../ledger/format';
import { LEDGER_KEY } from '../ledger/queries';
import type { PageMeta } from '../nav/pages';
import type { ReportEntry } from '../nav/reports-catalog';
import { ReportFrame as PageFrame } from './report-frame';
import { AppLink } from '../shell/app-link';
import { bpText, monthShort, ReportQuery } from './spending-shared';
import { ReportTable } from './report-table';

// Historical costs and changes use neutral ink: higher expenses are never a positive signal.
// Headings name the direction; negative values retain their minus, positives have no prefix.
export const bankCostsQuery = queryOptions({
  queryKey: [...LEDGER_KEY, 'bank-costs-report'],
  retry: false,
  queryFn: () => request<BankCostsReport>('GET', '/api/reports/spending/costs'),
});
const COLORS = ['var(--line)', 'var(--want)', 'var(--future)', 'var(--ink-3)', 'var(--line-2)'];
export function BankCostsReportPage({
  report,
  meta,
  viewControl,
}: {
  report: ReportEntry;
  meta: PageMeta;
  viewControl?: ReactNode;
}) {
  const query = useQuery(bankCostsQuery);
  const data = !query.isFetching ? query.data : undefined;
  return (
    <PageFrame
      reportControls={viewControl}
      calculation={data && !query.isError ? bankCostsCalculation(data) : undefined}
      verdict={
        data && !query.isError
          ? {
              reportId: 'kosten',
              period: `${data.from}..${data.to}`,
              metric: {
                label: 'Erfasste Kosten',
                value: data.totalCents,
                unit: 'money',
              },
              comparisons: [{ reference: 'vorherige 12 Monate', value: data.previousTotalCents }],
            }
          : undefined
      }
      meta={meta}
      title={report.name}
      subtitle={`${report.pos} · ${report.question}`}
      reportDataBasis={
        data?.months.length
          ? `${monthShort(data.months[0]!)} bis ${monthShort(data.months.at(-1)!)}`
          : 'keine geschlossenen Monate'
      }
      reportStand={{ label: 'Konditionen am', value: data?.asOf ? longDay(data.asOf) : 'heute' }}
    >
      <div
        className="kview sr bank-costs-report r11-body r11-costs"
        data-testid="bank-costs-report"
      >
        <ReportQuery query={query} what="Bank- und Zinskosten">
          {(d) => <Body data={d} />}
        </ReportQuery>
      </div>
    </PageFrame>
  );
}
function Body({ data }: { data: BankCostsReport }) {
  useAmountPrivacy();
  const biggest = data.sources[0];
  const estimatedInterestCents = data.rows.find((row) => row.key === 'modeledInterest')?.cents ?? 0;
  const bookedCostCents = data.totalCents - estimatedInterestCents;
  const unknownRateLineCount = data.creditLines.filter(
    (line) =>
      line.usedCents > 0 &&
      line.rateBp === null &&
      ['loan', 'credit_card', 'checking'].includes(line.type),
  ).length;
  if (!data.months.length)
    return (
      <>
        <p role="status">Noch keine geschlossenen Monate mit Daten.</p>
        <ReportBodyDisclosure id="costs-credit" label="Kredit- und Dispolinien · Originalwährungen">
          <CreditLinesTable lines={data.creditLines} no={1} />
        </ReportBodyDisclosure>
      </>
    );
  return (
    <>
      <section className="sr-card sr-wide" aria-labelledby="bc-main">
        <div className="sr-head">
          <span className="bp-section-no" aria-hidden="true">
            1
          </span>
          <h2 id="bc-main">
            {REDESIGN_ENABLED ? 'Kosten je Monat' : 'Was kostet uns das Geld selbst?'}
          </h2>
          <span className="sr-state">
            {data.changeCents === null
              ? 'Noch keine zwölf Monate davor zum Vergleich'
              : `${eur(data.changeCents)} gegenüber zwölf Monaten davor`}
          </span>
        </div>
        {!REDESIGN_ENABLED && (
          <div className="sr-fig r11-cost-total">
            <span>Erfasste Bank- und Zinskosten · letzte {data.months.length} Monate</span>
            <strong data-testid="bc-total">{eur(data.totalCents)}</strong>
          </div>
        )}
        <p className="sr-note" data-testid="bc-components">
          Gebucht: {eur(bookedCostCents)} · aus Konditionen geschätzt: {eur(estimatedInterestCents)}
        </p>
        <p className="sr-note" data-testid="bc-coverage">
          Diese Summe zeigt bekannte Buchungen und verfügbare Zinsschätzungen, nicht die
          vollständige Gesamtbelastung. Aktuell genutzte Kredit-/Dispolinien ohne Zinsangabe zum{' '}
          {longDay(data.asOf)}: {unknownRateLineCount}. Geschätzte Zinszeiträume ohne EUR-Kurs in
          den letzten zwölf Monaten: {data.modeledInterestMissingFxPeriods}.
        </p>
        {REDESIGN_ENABLED && <CostChart data={data} />}
        <ReportBodyDisclosure id="costs-model" label="Modell und größte Kostenquelle">
          <p className="sr-note">
            Darlehenszinsen werden nur mit den vorhandenen Modellangaben und EUR-Kursen geschätzt;
            Kreditkarten- und Dispozinsen erscheinen nur, wenn sie gebucht wurden. TER und Spreads
            bleiben ausgeschlossen.
          </p>
          <p className="sr-note">
            Ø {eur(Math.round(data.totalCents / data.months.length))} je Monat ·{' '}
            {biggest
              ? `Größte Kostenquelle: ${biggest.name} · ${eur(biggest.cents)}${biggest.derived ? ' (teilweise aus Kreditkonditionen geschätzt)' : ''}`
              : 'Keine erfassten Kosten im Zeitraum.'}
          </p>
        </ReportBodyDisclosure>
        <ReportBodyDisclosure
          id="costs-calculation"
          label="Erträge und Kosten · vollständige Berechnung"
        >
          {' '}
          {REDESIGN_ENABLED && (
            <div className="sr-fig r11-cost-total">
              <span>Erfasste Bank- und Zinskosten · letzte {data.months.length} Monate</span>
              <strong data-testid="bc-total">{eur(data.totalCents)}</strong>
            </div>
          )}
          <DimensionChain
            label="Maßkette erfasste Bank- und Zinskosten"
            precision="cent"
            terms={[
              { label: 'Haben- und Dividenden-Erträge', value: cents(data.earningsCents) },
              {
                label: 'Erfasste Kosten (gebucht + geschätzt)',
                op: '-',
                value: cents(data.totalCents),
              },
              { label: 'Erträge − Kosten', op: '=', value: cents(data.netCents), result: true },
            ]}
          />
        </ReportBodyDisclosure>
        {!REDESIGN_ENABLED && <CostChart data={data} />}
        <ul className="sr-leg">
          {data.rows.map((r, i) => (
            <li key={r.key}>
              <i
                className="sw"
                style={{ background: COLORS[i % COLORS.length] }}
                aria-hidden="true"
              />
              {r.name}
            </li>
          ))}
        </ul>
        <LineLegend
          items={[
            { kind: 'actual', label: 'Haben- und Dividenden-Erträge (kein Haushaltseinkommen)' },
          ]}
        />
        <ReportBodyDisclosure id="costs-source" label="Quellen und Abgrenzung">
          <p className="sr-note">
            Kreditkosten der Bankgebühren-Gruppe gelten als gebuchter Zinsanteil; ohne separate
            Buchung schätzen gespeicherte Konditionen die monatlichen Zinsen, mit Zinsänderungen.
            Tilgung bleibt draußen. Bankgebühren, Trade- und Fremdwährungsgebühren verwenden
            gespeicherte Quellen; Sollzinsen/Dispo entsprechend benannte Kategorien. Erträge bleiben
            separat; Trade-Erträge nach gespeicherten Steuern, vor separat gezählten Gebühren.
            Spreads und TER sind nicht gebucht.
            {data.skippedForeignBookings
              ? ` ${data.skippedForeignBookings} Buchungen ohne Wechselkurs fehlen.`
              : ''}
            {data.skippedForeignTrades
              ? ` ${data.skippedForeignTrades} Trades ohne Wechselkurs fehlen.`
              : ''}
          </p>
        </ReportBodyDisclosure>
      </section>
      <ReportBodyDisclosure id="costs-credit" label="Kredit- und Dispolinien · Originalwährungen">
        <CreditLinesTable lines={data.creditLines} no={2} />
      </ReportBodyDisclosure>
      <ReportBodyDisclosure id="costs-kinds" label="Kosten nach Art">
        <section className="sr-card sr-wide" aria-labelledby="bc-kinds">
          <div className="sr-head">
            <span className="bp-section-no" aria-hidden="true">
              3
            </span>
            <h2 id="bc-kinds">Kosten nach Art</h2>
          </div>
          <ReportTable
            caption="Tabelle der Kostenarten"
            regionLabel="Tabelle der Kostenarten"
            className="sr-table"
            data-testid="cost-kinds"
          >
            <thead>
              <tr>
                <th scope="col">Posten</th>
                <th scope="col" className="n">
                  12 Monate
                </th>
                <th scope="col" className="n">
                  12 Monate davor
                </th>
                <th scope="col" className="n">
                  Veränderung
                </th>
                <th scope="col" className="n">
                  Anteil
                </th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.key}>
                  <th scope="row">{r.name}</th>
                  <td className="n">{eur(r.cents)}</td>
                  <td className="n">{r.previousCents === null ? '–' : eur(r.previousCents)}</td>
                  <td className="n">{bpText(r.changeBp)}</td>
                  <td className="n">{bpText(r.shareBp)}</td>
                </tr>
              ))}
              <tr className="is-total">
                <th scope="row">Kosten</th>
                <td className="n">{eur(data.totalCents)}</td>
                <td className="n">
                  {data.previousTotalCents === null ? '–' : eur(data.previousTotalCents)}
                </td>
                <td colSpan={2} />
              </tr>
              <tr>
                <th scope="row">Haben- und Dividenden-Erträge</th>
                <td className="n">{eur(data.earningsCents)}</td>
                <td className="n">
                  {data.previousEarningsCents === null ? '–' : eur(data.previousEarningsCents)}
                </td>
                <td colSpan={2}>Kein Haushaltseinkommen</td>
              </tr>
            </tbody>
          </ReportTable>
        </section>
      </ReportBodyDisclosure>
      <ReportBodyDisclosure id="costs-sources" label="Kosten nach Quelle">
        <section className="sr-card sr-wide" aria-labelledby="bc-sources">
          <div className="sr-head">
            <span className="bp-section-no" aria-hidden="true">
              4
            </span>
            <h2 id="bc-sources">Je Kostenquelle · 12 Monate</h2>
          </div>
          <ReportTable
            caption="Kosten je Quelle"
            regionLabel="Kosten je Quelle"
            className="sr-table"
            data-testid="cost-sources"
          >
            <thead>
              <tr>
                <th scope="col">Quelle</th>
                <th scope="col">Art</th>
                <th scope="col" className="n">
                  Kosten
                </th>
              </tr>
            </thead>
            <tbody>
              {data.sources.map((s) => (
                <tr key={s.id}>
                  <th scope="row">
                    {s.name}
                    {s.derived && <small>aus Kreditkonditionen geschätzt</small>}
                  </th>
                  <td>{data.partLabels[s.kind]}</td>
                  <td className="n">{eur(s.cents)}</td>
                </tr>
              ))}
            </tbody>
          </ReportTable>
          <p className="sr-note">
            <AppLink to="/einstellungen/konten">Kreditkonditionen pflegen</AppLink> ·{' '}
            <AppLink to="/vermoegen/schulden">Schuldenrechner öffnen</AppLink>
          </p>
        </section>
      </ReportBodyDisclosure>
      <ReportBodyDisclosure id="costs-years" label="Kosten je Kalenderjahr">
        <section className="sr-card sr-wide" aria-labelledby="bc-years">
          <div className="sr-head">
            <span className="bp-section-no" aria-hidden="true">
              5
            </span>
            <h2 id="bc-years">Je Kalenderjahr</h2>
          </div>
          <ReportTable
            caption="Jährliche Kosten und Erträge"
            regionLabel="Jährliche Kosten und Erträge"
            className="sr-table"
          >
            <thead>
              <tr>
                <th scope="col">Jahr</th>
                {data.rows.map((r) => (
                  <th key={r.key} scope="col" className="n">
                    {r.name}
                  </th>
                ))}
                <th scope="col" className="n">
                  Kosten
                </th>
                <th scope="col" className="n">
                  Erträge separat
                </th>
              </tr>
            </thead>
            <tbody>
              {data.years.map((y) => (
                <tr key={y.year}>
                  <th scope="row">
                    {y.year}
                    {y.partial && (
                      <small>
                        {monthShort(y.from)} bis {monthShort(y.to)}
                      </small>
                    )}
                  </th>
                  {y.partCents.map((v, i) => (
                    <td key={data.rows[i]?.key} className="n">
                      {v ? eur(v) : '·'}
                    </td>
                  ))}
                  <td className="n">{eur(y.totalCents)}</td>
                  <td className="n">{eur(y.earningsCents)}</td>
                </tr>
              ))}
            </tbody>
          </ReportTable>
        </section>
      </ReportBodyDisclosure>
    </>
  );
}
export function CreditLinesTable({ lines, no }: { lines: CreditLineRow[]; no?: number }) {
  useAmountPrivacy();
  return (
    <section className="sr-card sr-wide" aria-labelledby="bc-credit-lines">
      <div className="sr-head">
        {no !== undefined && (
          <span className="bp-section-no" aria-hidden="true">
            {no}
          </span>
        )}
        <h2 id="bc-credit-lines">Kredit- und Dispolinien</h2>
      </div>
      <p className="sr-note">
        Aktuelle Konditionen je Konto, Beträge in Kontowährung. Die Monatsschätzung verwendet den
        genutzten Betrag × Jahreszinssatz ÷ 12 bei unverändertem Saldo, ohne Gebühren. Kreditkarten
        können bei vollständigem Ausgleich zinsfrei bleiben. Diese Schätzung ist keine Buchung und
        wird nicht zur erfassten Kostensumme addiert.
      </p>
      {lines.length ? (
        <ReportTable
          caption="Tabelle der Kredit- und Dispolinien"
          regionLabel="Tabelle der Kredit- und Dispolinien"
          className="sr-table"
          data-testid="credit-lines"
        >
          <thead>
            <tr>
              <th scope="col">Konto</th>
              <th scope="col" className="n">
                Rahmen
              </th>
              <th scope="col" className="n">
                Zinssatz p. a.
              </th>
              <th scope="col" className="n">
                Genutzt
              </th>
              <th scope="col" className="n">
                Zinsen pro Monat (geschätzt)
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => {
              const interest =
                line.usedCents === 0
                  ? 0
                  : line.rateBp === null
                    ? null
                    : monthlyInterestCents(line.usedCents, line.rateBp);
              return (
                <tr key={line.id}>
                  <th scope="row">{line.name}</th>
                  <td className="n">
                    {line.limitCents === null
                      ? 'Keine Angabe'
                      : nativeCurrency(line.limitCents, line.currency)}
                  </td>
                  <td className="n">
                    {line.rateBp === null
                      ? 'Keine Angabe'
                      : `${formatDecimal(cents(line.rateBp))} %`}
                  </td>
                  <td className="n">{nativeCurrency(line.usedCents, line.currency)}</td>
                  <td className="n">
                    {interest === null
                      ? 'Nicht schätzbar'
                      : nativeCurrency(interest, line.currency)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </ReportTable>
      ) : (
        <p className="sr-note">Keine offenen Kredit- oder Dispolinien.</p>
      )}
    </section>
  );
}

function CostChart({ data }: { data: BankCostsReport }) {
  return REDESIGN_ENABLED ? <ResponsiveCostChart data={data} /> : <CostPlot data={data} />;
}
function ResponsiveCostChart({ data }: { data: BankCostsReport }) {
  const [ref, measured] = useElementWidth<HTMLDivElement>();
  const phone = useIsPhone();
  return (
    <div ref={ref}>
      <CostPlot
        data={data}
        width={Math.max(240, measured || 320)}
        height={phone ? 208 : 240}
        phone={phone}
      />
    </div>
  );
}
function CostPlot({
  data,
  width: plotWidth = 760,
  height = 270,
  phone = false,
}: {
  data: BankCostsReport;
  width?: number;
  height?: number;
  phone?: boolean;
}) {
  const points = data.monthly;
  const hi = Math.max(
    100,
    ...points.map((p) =>
      Math.max(
        p.earningsCents,
        Object.values(p.parts)
          .filter((v) => v > 0)
          .reduce((a, v) => a + v, 0),
      ),
    ),
  );
  const lo = Math.min(
    0,
    ...points.map((p) =>
      Math.min(
        p.earningsCents,
        Object.values(p.parts)
          .filter((v) => v < 0)
          .reduce((a, v) => a + v, 0),
      ),
    ),
  );
  const left = phone ? 52 : 68;
  const span = plotWidth - left - 32;
  const x = (i: number) => left + ((i + 0.5) * span) / Math.max(1, points.length);
  const y = (v: number) => height - 44 - ((v - lo) / (hi - lo)) * (height - 70);
  const width = (span / Math.max(1, points.length)) * 0.6;
  return (
    <ChartSvg
      table={REDESIGN_ENABLED}
      width={plotWidth}
      height={height}
      label="Monatliche Kosten gestapelt nach Art; Erträge als eigene Linie"
      testId="bank-costs-chart"
      points={chartPoints(
        points.map((p) => p.month),
        x,
        [
          ...data.rows.map((r, i) => ({
            name: r.name,
            color: COLORS[i % COLORS.length]!,
            values: points.map((p) => p.parts[r.key] ?? 0),
          })),
          {
            name: 'Haben- und Dividenden-Erträge',
            values: points.map((p) => p.earningsCents),
            color: 'var(--ink)',
          },
        ],
      )}
    >
      <Graticule
        x1={left}
        x2={plotWidth - 30}
        lines={[lo, hi / 2, hi].map((v) => ({
          y: y(v),
          label: eur(Math.round(v), { cents: false }),
        }))}
      />
      <AxisLine x1={left} x2={plotWidth - 30} y={y(0)} />
      {points.map((p, i) => {
        let positive = 0;
        let negative = 0;
        return (
          <g key={p.month} data-chart-point={i}>
            {data.rows.map((r, j) => {
              const value = p.parts[r.key] ?? 0;
              const start = value >= 0 ? positive : negative;
              if (value >= 0) positive += value;
              else negative += value;
              return (
                <rect
                  key={r.key}
                  x={x(i) - width / 2}
                  width={width}
                  y={Math.min(y(start), y(start + value))}
                  height={Math.abs(y(start) - y(start + value))}
                  fill={COLORS[j % COLORS.length]}
                />
              );
            })}
          </g>
        );
      })}
      <Line kind="actual" points={points.map((p, i) => [x(i), y(p.earningsCents)])} />
      <XTicks
        y={height - 14}
        ticks={points.flatMap((p, i) =>
          !phone || i === 0 || i === points.length - 1 || i % Math.ceil(points.length / 3) === 0
            ? [{ x: x(i), label: monthShort(p.month) }]
            : [],
        )}
      />
    </ChartSvg>
  );
}
