import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import { ReportTable } from './report-table';
import { savingsPresentation } from './flow-savings-presentation';
import { ReportBodyDisclosure } from './report-body-disclosure';
import './flow-savings-redesign.css';
import { ReportPeriodControl } from './period-quick-select';
import { useAmountPrivacy, DimensionChain, useIsPhone, SectionNumber } from '@budget/ui';
import {
  savingsWithPrincipal,
  type SavingsBooking,
  cents,
  lastDayOfMonth,
  monthIncomeOfRole,
  type MoneyAgePoint,
  type HistoryMatrix,
} from '@budget/domain';
import { useQuery } from '@tanstack/react-query';
import { request } from '../api/http';
import { LEDGER_KEY } from '../ledger/queries';
import { rulesQuery } from '../rules/use-rule-writes';
import { useRuleDerivation } from './overview-api';
import { TriangleAlert, CircleCheck } from 'lucide-react';
import { useMemo, useState } from 'react';
import { eur, longDay } from '../ledger/format';
import type { PageMeta } from '../nav/pages';
import { Term } from './term';
import type { ReportEntry } from '../nav/reports-catalog';
import { ZEITRAUM_VALUES, useZeitraum } from '../wealth/zeitraum';
import { MoneyAgeChart, SavingsChart } from './table-charts';
import { monthShort, percentTenth, percentWhole, periodName } from './table-format';
import { AppLink } from '../shell/app-link';
import { TableReportFrame } from './table-report-frame';
import type { ReportTables } from './table-reports-api';
import { BookRuleMetric } from '../rules/book-rule-metric';

const PERIOD_OPTIONS = ZEITRAUM_VALUES.map((value) => ({ value, label: value }));

/** 1.7 Sparquote und Geldalter: how much is left, and how old the money is that gets spent. */
export function SavingsReport({ report, meta }: { report: ReportEntry; meta: PageMeta }) {
  useAmountPrivacy();
  const [period, setPeriod] = useZeitraum();
  const query = useQuery({
    queryKey: [...LEDGER_KEY, 'report-tables', false, 'savings'],
    retry: false,
    queryFn: () => request<ReportTables>('GET', '/api/report-tables/months?savings=1'),
  });
  const model = useMemo(
    () => (query.data ? savingsPresentation(query.data, period) : undefined),
    [query.data, period],
  );
  return (
    <TableReportFrame
      calculation={
        REDESIGN_ENABLED && !query.isFetching && !query.isError ? model?.calculation : undefined
      }
      basisOverride={
        REDESIGN_ENABLED && model?.window.length
          ? `${monthShort(model.window[0]!)} bis ${monthShort(model.window.at(-1)!)} · Monatsdaten nach Buchungsdatum`
          : undefined
      }
      report={report}
      meta={meta}
      through="full"
      verdictPeriod={period}
      currentAllowed={period.includes('..')}
      query={query}
      className="savings-report"
      extraFields={[
        {
          label: 'Zeitraum',
          value: (
            <ReportPeriodControl
              label="Zeitraum"
              options={PERIOD_OPTIONS}
              value={period}
              onChange={setPeriod}
              className="seg-period"
            />
          ),
        },
      ]}
    >
      {(data) => <SavingsBody data={data} period={period} model={model!} />}
    </TableReportFrame>
  );
}

const days = (n: number) => `${n} ${n === 1 ? 'Tag' : 'Tage'}`;

/** Maßkette in days: the dimension chain markup without euros. */
function DaysChain({
  label,
  terms,
}: {
  label: string;
  terms: ReadonlyArray<{ label: string; value: string; op?: '+' | '−' | '='; result?: boolean }>;
}) {
  useAmountPrivacy();
  return (
    <div className="chain-inline" role="group" aria-label={label}>
      {terms.map((term, i) => (
        <span className="ct-pair" key={`${term.label}-${i}`}>
          {term.op && (
            <span className="ct-op" aria-hidden="true">
              {term.op}
            </span>
          )}
          <span className={term.result || term.op === '=' ? 'ct-term is-result' : 'ct-term'}>
            <span className="ct-label tech">{term.label}</span>
            <span className="ct-val">{term.value}</span>
          </span>
        </span>
      ))}
    </div>
  );
}

function SavingsBody({
  data,
  period,
  model,
}: {
  data: ReportTables;
  period: (typeof ZEITRAUM_VALUES)[number];
  model: ReturnType<typeof savingsPresentation>;
}) {
  const book = useQuery(rulesQuery());
  const grossEnabled = book.data?.rules.some((r) => r.code === 'R17' && r.enabled) === true;
  const gross = useQuery({
    queryKey: [...LEDGER_KEY, 'gross-savings-history'],
    enabled: grossEnabled,
    queryFn: () => request<HistoryMatrix>('GET', '/api/rules/results'),
  });
  useRuleDerivation(grossEnabled);
  useAmountPrivacy();
  const phone = useIsPhone();
  const { window, overview } = model;
  const { window: w } = overview;
  const repayment = useMemo(() => {
    const months = new Set(window);
    if (
      !data.savings ||
      !window.length ||
      data.months.filter((m) => months.has(m.month)).length !== window.length
    )
      return null;
    return savingsWithPrincipal(
      w,
      data.savings.filter((s) => months.has(s.date.slice(0, 7))),
    );
  }, [data, window, w]);
  const target = data.targets.savingsRateBp;
  const reached = w.rateBp !== null && w.rateBp >= target;
  const capital = window.reduce((total, month) => {
    const m = data.months.find((x) => x.month === month);
    return m ? total + monthIncomeOfRole(m, data, 'capital') : total;
  }, 0);

  const known = overview.moneyAge.filter(
    (p): p is MoneyAgePoint & { days: number } => p.days !== null,
  );
  const first = known[0];
  const now = known[known.length - 1];
  const goal = data.targets.moneyAgeDays;
  const agePoints = overview.moneyAge;

  const ageChain =
    first && now ? (
      <ReportBodyDisclosure id="age-chain" label="Entwicklung und Vergleichsziel">
        <DaysChain
          label="Maßkette Geldalter"
          terms={[
            { label: monthShort(first.month), value: days(first.days) },
            {
              label: 'seither',
              value: days(Math.abs(now.days - first.days)),
              op: now.days >= first.days ? '+' : '−',
            },
            { label: 'heute', value: days(now.days), op: '=', result: true },
            { label: 'Ziel', value: days(goal), op: '−' },
            {
              label: now.days >= goal ? 'darüber' : 'fehlen',
              value: days(Math.abs(goal - now.days)),
              op: '=',
              result: true,
            },
          ]}
        />
      </ReportBodyDisclosure>
    ) : null;

  const chartLabel = `Sparquote je Monat (Balken) und rollierend über 12 Monate (Linie), Ziel ${percentWhole(target)}${
    overview.rollingBp === null ? '' : `, rollierend zuletzt ${percentTenth(overview.rollingBp)}`
  }.`;

  return (
    <>
      <div className="tr-pair">
        <section className="tr-card" aria-labelledby="savings-title">
          {!REDESIGN_ENABLED && <BookRuleMetric code="R17" />}
          <div className="tbd-head">
            <SectionNumber />
            <h2 id="savings-title">
              <Term>Sparquote</Term> · {periodName(period, window)}
            </h2>
            <span className="tbd-state">
              <span className={reached ? 'ok' : 'ink'}>
                {reached ? (
                  <CircleCheck
                    className="icon icon-sm"
                    size={16}
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                ) : (
                  <TriangleAlert
                    className="icon icon-sm"
                    size={16}
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                )}
                Ziel ≥ {percentWhole(target)} (R01)
              </span>
            </span>
          </div>
          <div className="tbd-fig" data-testid="savings-rate">
            {w.rateBp === null ? '–' : percentTenth(w.rateBp)}
          </div>
          {repayment ? (
            <PrincipalRate result={repayment} base={w} />
          ) : (
            <p className="vnote">
              Inklusive Schuldentilgung nicht ermittelbar. Für den Zeitraum fehlen Buchungsdaten.
            </p>
          )}
          <DimensionChain
            label="Maßkette Sparquote"
            terms={[
              { label: 'Einnahmen', value: cents(w.incomeCents) },
              { label: 'Konsum', value: cents(w.consumptionCents), op: '-' },
              { label: 'Gespart', value: cents(w.savedCents), op: '=', result: true },
            ]}
          />
          {w.rateBp === null && (
            <p className="vnote" role="status">
              Im Zeitraum gibt es keine Einnahmen, deshalb keine Sparquote.
            </p>
          )}
          {overview.series.length > 0 && (
            <>
              <SavingsChart
                table={REDESIGN_ENABLED}
                points={overview.series.map((p) => ({
                  ...p,
                  grossBp:
                    gross.data?.rules
                      .find((r) => r.code === 'R17')
                      ?.cells.find((c) => c.asOf === lastDayOfMonth(p.month))?.grossBp ?? null,
                }))}
                height={REDESIGN_ENABLED ? (phone ? 140 : 240) : 260}
                targetBp={target}
                label={`${chartLabel} Bruttoquote R17 als zweite Linie, soweit bewertbar.`}
              />
              <ReportBodyDisclosure id="savings-gross" label="Bruttoquote R17 · Voraussetzungen">
                {REDESIGN_ENABLED && <BookRuleMetric code="R17" />}
                <p className="vnote">
                  Bruttoquote R17: zweite Linie aus zwölf Monatsenden. Ohne vollständige
                  Gehaltszettel und Arbeitgeberbeiträge bleibt sie leer; die Regel muss aktiviert
                  sein.
                </p>
              </ReportBodyDisclosure>
              <ul className="chart-legend">
                <li>
                  <svg aria-hidden="true" viewBox="0 0 32 8">
                    <line x1="0" x2="32" y1="4" y2="4" className="l-prev" />
                  </svg>
                  Bruttoquote R17 · rollierend 12 Monate
                </li>
                <li>
                  <i className="lg-sq lg-mkt" aria-hidden="true" />
                  je Monat
                </li>
                <li>
                  <svg aria-hidden="true" viewBox="0 0 32 8">
                    <line x1="0" x2="32" y1="4" y2="4" className="l-actual" />
                  </svg>
                  rollierend 12 Monate
                  {overview.rollingBp === null
                    ? ' · ab 12 Monaten Daten'
                    : ` · jetzt ${percentTenth(overview.rollingBp)}`}
                </li>
                <li>
                  <svg aria-hidden="true" viewBox="0 0 32 8">
                    <line x1="0" x2="32" y1="4" y2="4" className="l-plan" />
                  </svg>
                  Ziel {percentWhole(target)}
                </li>
              </ul>
            </>
          )}
          {repayment && <PrincipalBreakdown result={repayment} base={w} />}
          <ReportBodyDisclosure id="savings-definition" label="Haushalt, Konsum und Kapitalerträge">
            <p className="vnote" data-testid="capital-note">
              Einnahmen ohne Kapitalerträge (Erstattungen mindern die Ausgaben ihrer Kategorie);
              Konsum = Bedarf plus Wunsch.{' '}
              {capital > 0
                ? `Kapitalerträge im Zeitraum: ${eur(capital, { cents: false })}, nicht in der Sparquote.`
                : 'Im Zeitraum gab es keine Kapitalerträge.'}
            </p>
          </ReportBodyDisclosure>
        </section>

        <section className="tr-card" aria-labelledby="age-title">
          <div className="tbd-head">
            <SectionNumber />
            <h2 id="age-title">Geldalter</h2>
            {now && (
              <span className="tbd-state">
                <span className={now.days >= goal ? 'ok' : 'ink'}>
                  {now.days >= goal ? (
                    <CircleCheck
                      className="icon icon-sm"
                      size={16}
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  ) : (
                    <TriangleAlert
                      className="icon icon-sm"
                      size={16}
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  )}
                  Ziel ≥ {days(goal)} (R03)
                </span>
              </span>
            )}
          </div>
          {first && now ? (
            <>
              {REDESIGN_ENABLED && (
                <p className="r10-meta">Gesamter Verlauf · bis {longDay(data.asOf)}</p>
              )}
              <div className="tbd-fig" data-testid="money-age">
                {now.days}
                <span className="cents"> {now.days === 1 ? 'Tag' : 'Tage'}</span>
              </div>
              {!REDESIGN_ENABLED && ageChain}
              <MoneyAgeChart
                table={REDESIGN_ENABLED}
                points={agePoints}
                height={REDESIGN_ENABLED ? (phone ? 140 : 240) : 260}
                targetDays={goal}
                label={`Geldalter in Tagen: abgeschlossene Monate zum Monatsende, laufender Monat bis heute; zuletzt ${days(now.days)}, Ziel ${days(goal)}.`}
              />
              {REDESIGN_ENABLED && ageChain}
            </>
          ) : (
            <p className="vnote" role="status">
              Noch kein Geldalter: Es braucht Einnahmen und danach Ausgaben auf den Budgetkonten.
            </p>
          )}
          <ReportBodyDisclosure id="age-definition" label="So wird das Geldalter berechnet">
            <p className="vnote">
              Geldalter betrachtet die letzten bis zu zehn bewertbaren Abflüsse auf Budgetkonten.
              Zuerst eingegangenes Geld wird zuerst verbraucht. Innerhalb jedes Abflusses zählt das
              Alter nach Betrag; anschließend zählt jeder dieser Abflüsse gleich viel im
              Durchschnitt. Positive Anfangssalden zählen ab dem Eröffnungstag, Umbuchungen zwischen
              Budgetkonten nicht. Ohne bewertbare Abflüsse bleibt das Geldalter offen.
            </p>
            <p className="vnote">
              Vergleichsziel: {days(goal)}. Die Monatsstände gelten zum Monatsende, im laufenden
              Monat bis heute. Das Geldalter beschreibt vergangene Abflüsse; Plan und Kontoprognose
              helfen einzuschätzen, ob erfasste kommende Zahlungen gedeckt sind. Verfügbar und Frei
              bis Gehalt behalten ihre eigene Berechnung.
            </p>
          </ReportBodyDisclosure>
        </section>
      </div>

      <ReportBodyDisclosure
        id="savings-years"
        label="Sparquote und Geldalter je Jahr · vollständige Tabelle"
      >
        <section className="tr-card" aria-labelledby="years-title">
          <div className="tbd-head">
            <h2 id="years-title">Je Jahr</h2>
          </div>
          <ReportTable
            caption="Sparquote und Geldalter je Kalenderjahr"
            regionLabel="Jahrestabelle, bei Bedarf horizontal verschiebbar"
            className="rtable"
          >
            <thead>
              <tr>
                <th scope="col" className="tech">
                  Jahr
                </th>
                <th scope="col" className="tech n">
                  Einnahmen
                </th>
                <th scope="col" className="tech n">
                  Konsum
                </th>
                <th scope="col" className="tech n">
                  Gespart
                </th>
                <th scope="col" className="tech n">
                  <Term>Sparquote</Term>
                </th>
                <th scope="col" className="tech n">
                  Ø Geldalter
                </th>
              </tr>
            </thead>
            <tbody>
              {overview.years.map((y) => (
                <tr key={y.year}>
                  <th scope="row">
                    {y.year}
                    {y.months < 12 && <small className="muted"> {y.months} Monate</small>}
                  </th>
                  <td className="n">{eur(y.incomeCents, { cents: false })}</td>
                  <td className="n">{eur(y.consumptionCents, { cents: false })}</td>
                  <td className="n">{eur(y.incomeCents - y.consumptionCents, { cents: false })}</td>
                  <td className="n">
                    <strong>{y.rateBp === null ? '–' : percentTenth(y.rateBp)}</strong>
                  </td>
                  <td className="n">
                    {y.averageMoneyAgeDays === null ? '–' : days(y.averageMoneyAgeDays)}
                  </td>
                </tr>
              ))}
            </tbody>
          </ReportTable>
        </section>
      </ReportBodyDisclosure>
    </>
  );
}

type PrincipalProps = {
  result: ReturnType<typeof savingsWithPrincipal>;
  base: ReturnType<typeof savingsPresentation>['overview']['window'];
};

function BookingAmount({
  label,
  value,
  rows,
}: {
  label: string;
  value: number | null;
  rows: SavingsBooking[];
}) {
  const [open, setOpen] = useState(false);
  const line = (
    <>
      {label} <strong>{value === null ? 'nicht ermittelbar' : eur(value)}</strong>
    </>
  );
  if (value === null || !rows.length) return <p className="vnote">{line}</p>;
  return (
    <details className="r8-body-disclosure" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{line}</summary>
      <ul>
        {open &&
          rows.map((r, i) => (
            <li key={r.bookingId + '-' + i}>
              <AppLink to="/konten/buchungen" search={{ buchung: r.bookingId }}>
                {longDay(r.date)} ·{' '}
                {r.kind === 'borrowing' ? 'Gegengerechnete Kreditaufnahme · ' : ''}
                {eur(r.amountCents)}
              </AppLink>
            </li>
          ))}
      </ul>
    </details>
  );
}

function PrincipalRate({ result, base }: PrincipalProps) {
  const { rateBp, savedCents } = result;
  if (savedCents === null && !result.unresolved.length)
    return (
      <p className="vnote">
        Inklusive Schuldentilgung nicht ermittelbar. Die Buchungen sind unvollständig.
      </p>
    );
  if (savedCents === null)
    return (
      <p className="vnote">
        Inklusive Schuldentilgung <strong>nicht ermittelbar</strong>. Die Aufteilung der Raten ist
        unklar. <AppLink to="/einstellungen/konten">Kreditkonditionen prüfen</AppLink>
      </p>
    );
  if (rateBp === null)
    return (
      <p className="vnote">
        Inklusive Schuldentilgung gibt es ohne positive Einnahmen keine Quote.
      </p>
    );
  return (
    <>
      <details className="r8-body-disclosure">
        <summary>
          Inklusive Schuldentilgung <strong>{percentTenth(rateBp, true)}</strong>
        </summary>
        <p className="vnote">
          Einnahmen abzüglich Konsum zuzüglich Tilgung, geteilt durch die Einnahmen.
        </p>
        <BookingAmount
          label="Gespart inklusive Tilgung"
          value={savedCents}
          rows={[
            ...result.income,
            ...result.consumption.map((r) => ({ ...r, amountCents: -r.amountCents })),
            ...result.principal,
          ]}
        />
        <BookingAmount label="Einnahmen" value={base.incomeCents} rows={result.income} />
      </details>
      <p className="vnote">
        {savedCents < 0
          ? 'Auch ohne Tilgung übersteigen die Ausgaben die Einnahmen.'
          : base.savedCents < 0
            ? 'Erst durch die Tilgung übersteigen die Ausgaben die Einnahmen.'
            : 'Die Einnahmen decken die Ausgaben samt Tilgung.'}{' '}
        Nur die Tilgung zählt hier als Ersparnis, Zinsen und Gebühren bleiben Ausgaben.
      </p>
    </>
  );
}

function PrincipalBreakdown({ result, base }: PrincipalProps) {
  return (
    <div role="group" aria-label="Konsum und Schuldentilgung">
      <BookingAmount label="Konsum" value={base.consumptionCents} rows={result.consumption} />
      <BookingAmount
        label="davon Zinsen und Gebühren"
        value={result.costCents}
        rows={result.costs}
      />
      <BookingAmount label="davon Tilgung" value={result.principalCents} rows={result.principal} />
      {!!result.unresolved.length && (
        <BookingAmount
          label="Nicht zugeordnete Raten"
          value={result.unresolvedCents}
          rows={result.unresolved}
        />
      )}
      {result.principal.some((r) => r.kind === 'borrowing') && (
        <p className="vnote">Neue Kreditaufnahmen im Zeitraum mindern die angerechnete Tilgung.</p>
      )}
    </div>
  );
}
