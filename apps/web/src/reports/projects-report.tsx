import './table-reports.css';
import './explorer-report.css';
import { ReportCellBookings } from './report-cell-bookings';
import { ProjectIndex } from './project-index';
import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import { useState, type ReactNode } from 'react';
import {
  ChartValues,
  ChartValue,
  useAmountPrivacy,
  maskMoneyText,
  SectionNumber,
} from '@budget/ui';
import './month-report.css';
import { cents, projectCellSources, type ProjectCell } from '@budget/domain';
import { DimensionChain, Segmented } from '@budget/ui';
import { useQuery } from '@tanstack/react-query';
import { eur, eurParts } from '../ledger/format';
import { EmptyNote, ErrorNote, LoadingNote } from '../ledger/states';
import type { PageMeta } from '../nav/pages';
import type { ReportEntry } from '../nav/reports-catalog';
import { ReportFrame as PageFrame } from './report-frame';
import { AppLink } from '../shell/app-link';
import { shortMonth } from './month-frame';
import { ReportBodyDisclosure } from './report-body-disclosure';
import { PayrollProjectChart } from './payroll-project-chart';
import { projectsReportQuery } from './payroll-projects-api';
import { ProjectBookings } from './project-bookings';
import { PERIOD_OPTIONS, useReportPeriod } from './spending-shared';
import { ReportTable } from './report-table';
import './payroll-projects.css';
export function ProjectsReport({
  report,
  meta,
  viewControl,
}: {
  report: ReportEntry;
  meta: PageMeta;
  viewControl?: ReactNode;
}) {
  useAmountPrivacy();
  const [period, setPeriod] = useReportPeriod();
  const query = useQuery(projectsReportQuery(period));
  const data = query.isSuccess && !query.isFetching ? query.data : undefined;
  const [detail, setDetail] = useState<{
    cell: ProjectCell;
    value: number;
    heading: string;
    report: typeof data;
  } | null>(null);
  const show = (cell: ProjectCell, value: number, heading: string) => () =>
    setDetail({ cell, value, heading, report: data });
  const amount = (cell: ProjectCell, value: number, heading: string, sign = false) => (
    <button
      type="button"
      className="table-cell-open"
      aria-label={heading + ' · ' + eur(value, { sign }) + ' · Buchungen'}
      onClick={show(cell, value, heading)}
    >
      {eur(value, { sign })}
    </button>
  );
  const supported = data && data.unsupportedBookingIds.length === 0;
  const maximum = Math.max(1, ...(data?.projects ?? []).map((p) => Math.abs(p.resultCents)));
  const parts = supported ? eurParts(data.total.resultCents) : undefined;
  return (
    <PageFrame
      sourceDate={data?.asOf}
      calculation={
        supported && data.months.length
          ? {
              label: 'Berechnung Projektergebnis',
              signed: true,
              terms: [
                { label: 'Projekteinnahmen', value: cents(data.total.incomeCents) },
                { op: '-', label: 'Projektkosten', value: cents(data.total.costCents) },
              ],
              result: {
                label: 'Projektergebnis · geschlossene Monate',
                value: data.total.resultCents,
                unit: 'money',
              },
            }
          : undefined
      }
      verdict={
        data && !query.isError
          ? {
              reportId: report.id,
              period: `${data.months[0]}..${data.months.at(-1)}`,
              unavailable: !supported || (REDESIGN_ENABLED && data.months.length === 0),
              metric: {
                label: 'Projektergebnis',
                value: data.total.resultCents,
                unit: 'money',
                better: 'higher',
              },
            }
          : undefined
      }
      meta={meta}
      reportControls={viewControl}
      title={report.name}
      subtitle={`${report.pos} · ${report.question}`}
      reportDataBasis={
        data?.months.length
          ? `${shortMonth(data.months[0]!)} bis ${shortMonth(data.months.at(-1)!)}`
          : 'Geschlossene Monate · EUR'
      }
      extraFields={[
        {
          label: 'Zeitraum',
          value: (
            <Segmented
              label="Zeitraum"
              options={PERIOD_OPTIONS}
              value={period}
              onChange={setPeriod}
            />
          ),
        },
      ]}
    >
      <div className="mrep pp-report" data-testid="projects-report">
        {query.isFetching && <LoadingNote what="Projekte" />}
        {query.isError && (
          <ErrorNote what="Projekte" error={query.error} onRetry={() => void query.refetch()} />
        )}
        {data && !supported && (
          <EmptyNote>
            Fremdwährungsbuchungen in Projekten oder Nebeneinkünften: Auswertung nicht verfügbar.
            Buchungswährungen prüfen.
          </EmptyNote>
        )}
        {supported && (
          <>
            <section className="mr-card mr-wide">
              <div className="tbd-head">
                <SectionNumber />
                <h2>Nebenprojekte</h2>
                <AppLink to="/einstellungen/projekte">Projekte verwalten</AppLink>
              </div>
              {data.months.length === 0 ? (
                <EmptyNote>Keine geschlossenen Monate im gewählten Zeitraum.</EmptyNote>
              ) : (
                <>
                  <div className="tbd-fig">
                    <button
                      type="button"
                      className="table-cell-open"
                      onClick={show({ kind: 'result' }, data.total.resultCents, 'Projektergebnis')}
                    >
                      {parts?.whole}
                      <small>,{parts?.fraction} €</small>
                    </button>
                  </div>
                  <DimensionChain
                    precision="cent"
                    label="Projektergebnis"
                    terms={[
                      {
                        label: 'Einnahmen',
                        onSelect: show(
                          { kind: 'income' },
                          data.total.incomeCents,
                          'Projekteinnahmen',
                        ),
                        value: cents(data.total.incomeCents),
                      },
                      {
                        op: '-',
                        label: 'Kosten',
                        onSelect: show({ kind: 'cost' }, data.total.costCents, 'Projektkosten'),
                        value: cents(data.total.costCents),
                      },
                      {
                        op: '=',
                        label: 'Ergebnis',
                        onSelect: show(
                          { kind: 'result' },
                          data.total.resultCents,
                          'Projektergebnis',
                        ),
                        value: cents(data.total.resultCents),
                        result: true,
                      },
                    ]}
                  />
                </>
              )}
              {REDESIGN_ENABLED && data.months.length > 0 && (
                <ul className="r8-project-bars" aria-label="Ergebnis je Projekt">
                  {data.projects.map((p) => (
                    <li key={p.id}>
                      <span>
                        {maskMoneyText(p.name)}
                        {p.archivedAt ? ' · archiviert' : ''}
                      </span>
                      <ChartValue
                        label={maskMoneyText(p.name)}
                        date={`${data.months[0]} · ${data.months.at(-1)}`}
                        series={[{ name: 'Projektergebnis', value: eur(p.resultCents) }]}
                      >
                        <span className="r8-project-track">
                          <i
                            style={{
                              width: `${(Math.abs(p.resultCents) / maximum) * 50}%`,
                              left: p.resultCents < 0 ? undefined : '50%',
                              right: p.resultCents < 0 ? '50%' : undefined,
                            }}
                          />
                        </span>
                      </ChartValue>
                      <strong>
                        {amount(
                          { kind: 'result', projectId: p.id },
                          p.resultCents,
                          maskMoneyText(p.name),
                          true,
                        )}
                      </strong>
                    </li>
                  ))}
                </ul>
              )}
              <p className="vnote">
                Zuordnung über die Buchung. Erstattungen mindern Kosten; Umbuchungen,
                Kontaktausgleiche und Kapitalerträge zählen nicht zum Projektergebnis.
              </p>
            </section>
            {data.projects.map(
              (p) =>
                p.investment && (
                  <ProjectIndex
                    key={p.id}
                    name={p.name}
                    today={data.asOf}
                    investment={p.investment}
                  />
                ),
            )}
            <ReportBodyDisclosure id="projects-side" label="Nebeneinkünfte im Haushalt">
              <section className="mr-card mr-wide">
                <h2>Nebeneinkünfte im Haushalt</h2>
                <p>
                  {amount({ kind: 'side' }, data.sideIncome.incomeCents, 'Nebeneinkünfte')} als
                  eigene Einnahmenart, davon ohne Projektzuordnung{' '}
                  {amount(
                    { kind: 'unassigned' },
                    data.unassignedSideIncome.incomeCents,
                    'Ohne Projektzuordnung',
                  )}
                  .
                </p>
                <p className="vnote">
                  Diese Einnahmen sind bereits in den Haushaltseinnahmen enthalten. Das
                  Projektergebnis wird nicht nochmals als Einkommen addiert.
                </p>
                <AppLink to="/reports/einnahmen">Einnahmen nach Art öffnen</AppLink>
              </section>
            </ReportBodyDisclosure>
            <ReportBodyDisclosure
              id="projects-history"
              label="Projektverläufe und zugeordnete Buchungen"
            >
              <section className="mr-card mr-wide">
                <div className="pp-project-grid">
                  {data.projects.map((p, i) => (
                    <article key={p.id} className="pp-project">
                      <h2>
                        <span className="tech">{i + 1} · </span>
                        {REDESIGN_ENABLED ? maskMoneyText(p.name) : p.name}
                        {p.archivedAt ? ' · archiviert' : ''}
                      </h2>
                      <strong>
                        {amount(
                          { kind: 'result', projectId: p.id },
                          p.resultCents,
                          maskMoneyText(p.name),
                          true,
                        )}
                      </strong>
                      <PayrollProjectChart months={data.months} values={p.perMonth} />
                      <dl>
                        <div>
                          <dt>Einnahmen</dt>
                          <dd>
                            {amount(
                              { kind: 'income', projectId: p.id },
                              p.incomeCents,
                              'Einnahmen',
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt>Kosten</dt>
                          <dd>
                            {amount({ kind: 'cost', projectId: p.id }, p.costCents, 'Kosten')}
                          </dd>
                        </div>
                        <div>
                          <dt>Zur Vorperiode</dt>
                          <dd>
                            {p.previous === null
                              ? 'nicht vergleichbar'
                              : amount(
                                  { kind: 'change', projectId: p.id },
                                  p.resultCents - p.previous,
                                  'Zur Vorperiode',
                                  true,
                                )}
                          </dd>
                        </div>
                      </dl>
                      <ProjectBookings name={p.name} bookings={p.bookings} />
                    </article>
                  ))}
                </div>
                {data.projects.length === 0 && (
                  <EmptyNote>
                    Noch keine Projekte angelegt. Unter Einstellungen ein Projekt anlegen und
                    Buchungen zuordnen.
                  </EmptyNote>
                )}
              </section>
            </ReportBodyDisclosure>
            <ReportBodyDisclosure
              id="projects-months"
              label="Monatliche Projektergebnisse als Tabelle"
            >
              <section className="mr-card mr-wide">
                <h2>Je Monat</h2>
                <ChartValues
                  label="Monatliche Projektergebnisse"
                  points={data.months.map((m, i) => ({
                    x: 50,
                    date: m,
                    series: data.projects.map((p) => ({
                      name: p.name,
                      value: eur(p.perMonth[i] ?? 0),
                      color: (p.perMonth[i] ?? 0) < 0 ? 'var(--ink-2)' : 'var(--line)',
                    })),
                  }))}
                >
                  <ReportTable
                    caption="Monatliche Projektergebnisse"
                    regionLabel="Monatliche Projektergebnisse"
                    className="rtable"
                  >
                    <thead>
                      <tr>
                        <th>Projekt</th>
                        {data.months.map((m) => (
                          <th key={m} className="n">
                            {shortMonth(m)}
                          </th>
                        ))}
                        <th className="n">Summe</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.projects.map((p) => (
                        <tr key={p.id}>
                          <th>{REDESIGN_ENABLED ? maskMoneyText(p.name) : p.name}</th>
                          {p.perMonth.map((v, i) => (
                            <td
                              key={i}
                              data-chart-point={i}
                              className={`n ${v > 0 ? 'pp-profit' : v < 0 ? 'pp-loss' : ''}`}
                            >
                              {amount(
                                { kind: 'result', projectId: p.id, month: data.months[i]! },
                                v,
                                maskMoneyText(p.name) + ' · ' + shortMonth(data.months[i]!),
                              )}
                            </td>
                          ))}
                          <td className="n">
                            {amount(
                              { kind: 'result', projectId: p.id },
                              p.resultCents,
                              maskMoneyText(p.name),
                            )}
                          </td>
                        </tr>
                      ))}
                      <tr className="is-total">
                        <th>Zusammen</th>
                        {data.total.perMonth.map((v, i) => (
                          <td key={i} className="n">
                            {amount(
                              { kind: 'result', month: data.months[i]! },
                              v,
                              shortMonth(data.months[i]!),
                            )}
                          </td>
                        ))}
                        <td className="n">
                          {amount({ kind: 'result' }, data.total.resultCents, 'Projektergebnis')}
                        </td>
                      </tr>
                    </tbody>
                  </ReportTable>
                </ChartValues>
              </section>
            </ReportBodyDisclosure>
            {detail && detail.report === data && (
              <div className="mr-card mr-wide">
                <ReportCellBookings
                  key={JSON.stringify(detail.cell)}
                  headingId="project-cell-bookings"
                  heading={'Buchungen · ' + maskMoneyText(detail.heading)}
                  value={detail.value}
                  sources={projectCellSources(data.sources, detail.cell).map((row) => ({
                    ...row,
                    accountName: maskMoneyText(row.accountName),
                    payeeName: row.payeeName && maskMoneyText(row.payeeName),
                    memo: row.memo && maskMoneyText(row.memo),
                  }))}
                  onClose={() => setDetail(null)}
                />
              </div>
            )}
          </>
        )}
      </div>
    </PageFrame>
  );
}
