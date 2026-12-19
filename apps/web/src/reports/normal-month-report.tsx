import type { NormalMonthBooking, NormalMonthReportData } from '@budget/db';
import { Button, SectionCard, useAmountPrivacy } from '@budget/ui';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { queryString, request } from '../api/http';
import { eur, longDay } from '../ledger/format';
import { LEDGER_KEY } from '../ledger/queries';
import { EmptyNote, ErrorNote, LoadingNote } from '../ledger/states';
import type { PageMeta } from '../nav/pages';
import type { ReportEntry } from '../nav/reports-catalog';
import { AppLink } from '../shell/app-link';
import './cost-salary-report.css';
import { NormalMonthChart } from './normal-month-chart';
import {
  balanceGapText,
  nameOf,
  normalMonthStatement,
  resultText,
  shareOfSpecial,
} from './normal-month-model';
import './normal-month-report.css';
import { ReportBodyDisclosure } from './report-body-disclosure';
import { ReportFrame } from './report-frame';
import { ReportTable } from './report-table';
import { monthLong, monthShort } from './spending-shared';

const PATH = '/api/reports/normal-month';
const normalMonthQuery = queryOptions({
  queryKey: [...LEDGER_KEY, 'normal-month'],
  queryFn: () => request<NormalMonthReportData>('GET', PATH),
});

/** What a click opened: one line, optionally of one month or of the twelve months before. */
interface Opened {
  scope: string;
  month?: string;
  prior?: boolean;
  title: string;
  /** The figure the bookings must add up to. */
  cents: number;
  at: Place;
}
type Place = 'calc' | 'months' | 'drivers';

const bookingsQuery = (o: Pick<Opened, 'scope' | 'month' | 'prior'>) =>
  queryOptions({
    queryKey: [...LEDGER_KEY, 'normal-month', 'bookings', o.scope, o.month ?? '', o.prior ?? false],
    queryFn: () =>
      request<{ items: NormalMonthBooking[] }>(
        'GET',
        `${PATH}/bookings${queryString({
          scope: o.scope,
          month: o.month,
          prior: o.prior ? '1' : undefined,
        })}`,
      ),
  });

/** Presentation "Normaler Monat": does the running salary cover a normal month? */
export function NormalMonthReport({
  report,
  meta,
  viewControl,
}: {
  report: ReportEntry;
  meta: PageMeta;
  viewControl?: ReactNode;
}) {
  useAmountPrivacy();
  const query = useQuery(normalMonthQuery);
  const data = query.isError ? undefined : query.data;
  return (
    <ReportFrame
      meta={meta}
      title={report.name}
      subtitle="Normaler Monat · Reicht das laufende Gehalt für einen normalen Monat, oder gleichen Sonderzahlungen ihn aus? Nur abgeschlossene Monate; der laufende Monat zählt nicht mit."
      verdict={
        data && data.average.withPeriodicCents !== null
          ? {
              reportId: report.id,
              period: 'Letzte 12 Monate',
              metric: {
                label: 'Normaler Monat · Ø je Monat',
                value: data.average.withPeriodicCents,
                unit: 'money',
              },
            }
          : undefined
      }
      statement={
        data
          ? normalMonthStatement(data)
          : query.isError
            ? 'Der Report konnte nicht geladen werden.'
            : 'Der Report wird geladen.'
      }
      reportControls={viewControl}
      reportDataBasis={
        data
          ? data.months.length
            ? `${monthShort(data.months[0]!.month)} bis ${monthShort(data.months.at(-1)!.month)}`
            : 'keine abgeschlossenen Monate'
          : undefined
      }
      sourceDate={data?.asOf}
    >
      <div
        className="cost-salary-report"
        data-testid="normal-month-report"
        aria-busy={query.isFetching}
      >
        {query.isError ? (
          <ErrorNote
            what="Die Zahlen zum normalen Monat"
            error={query.error}
            onRetry={() => void query.refetch()}
          />
        ) : !data ? (
          <LoadingNote what="Die Zahlen zum normalen Monat" />
        ) : data.months.length === 0 ? (
          <EmptyNote>
            Es gibt noch keinen abgeschlossenen Monat. Der laufende Monat (
            {monthLong(data.currentMonth)}) zählt hier nicht mit.
          </EmptyNote>
        ) : (
          <Body data={data} />
        )}
        <p className="cs-note">
          <AppLink to="/reports/einnahmen-ausgaben">Zurück zu Einnahmen und Ausgaben</AppLink>
        </p>
      </div>
    </ReportFrame>
  );
}

const cell = (cents: number | null) => (cents === null ? '–' : eur(cents));

function Body({ data }: { data: NormalMonthReportData }) {
  useAmountPrivacy();
  // The element that opened the bookings gets the focus back when they close.
  const [open, setOpen] = useState<(Opened & { from: HTMLElement | null }) | null>(null);
  // The clicked element itself: a button does not take the focus on a click in Safari.
  const show = (o: Opened, from: HTMLElement | null = null) => setOpen({ ...o, from });
  const panel = (at: Place) =>
    open?.at === at && (
      <Bookings
        opened={open}
        onClose={() => {
          setOpen(null);
          if (open.from?.isConnected) open.from.focus();
        }}
      />
    );
  /** A figure that opens its bookings. */
  const figure = (o: Omit<Opened, 'title'> & { title: string; label?: string }) => (
    <button
      type="button"
      className="cs-open"
      // The accessible name starts with the visible text (label in name).
      aria-label={`${o.label ?? eur(o.cents)} – ${o.title}, Buchungen zeigen`}
      onClick={(event) => show(o, event.currentTarget)}
    >
      {o.label ?? eur(o.cents)}
    </button>
  );
  const { average, median, totals, balance } = data;
  const count = data.months.length;
  const span = count === 1 ? 'des Monats' : `der ${count} Monate`;
  const inseparable = data.months.filter((m) => m.inseparable);
  const gaps = [
    inseparable.length > 0 &&
      `Nicht trennbar (Sonderzahlung laut Gehaltszettel im Gehalt, nicht getrennt gebucht): ${inseparable
        .map((m) => monthShort(m.month))
        .join(', ')}. Diese Monate fließen nicht in Durchschnitt und Median ein.`,
    data.missingMonths > 0 &&
      `Kein Gehalt gebucht: ${data.months
        .filter((m) => m.missing)
        .map((m) => monthShort(m.month))
        .join(', ')}. Diese Monate fließen nicht in Durchschnitt und Median ein.`,
    data.separableMonths > 0 &&
      data.separableMonths < count &&
      `Durchschnitt und Median gelten für die ${data.separableMonths} Monate mit trennbarem Gehalt; die Summen enthalten alle ${count} Monate.`,
    !data.complete &&
      `Erst ${count === 1 ? 'ein abgeschlossener Monat' : `${count} abgeschlossene Monate`}: Für das Zwölftel der periodischen Kosten braucht es zwölf.`,
  ].filter((text): text is string => Boolean(text));
  const line = (
    label: string,
    averageCents: number | null,
    sum: ReactNode,
    className?: string,
    medianCents?: number | null,
  ) => (
    <tr className={className}>
      <th scope="row">{label}</th>
      <td className="n">{cell(averageCents)}</td>
      <td className="n">{medianCents === undefined ? '' : cell(medianCents)}</td>
      <td className="n">{sum}</td>
    </tr>
  );
  return (
    <>
      <SectionCard no={1} title="Rechnung" data-testid="normal-month-calc">
        <ReportTable
          caption={`Normaler Monat: Durchschnitt je Monat, Median und Summe ${span}, in Euro`}
          regionLabel="Rechnung, bei Bedarf horizontal verschiebbar"
        >
          <thead>
            <tr>
              <th scope="col">Zeile</th>
              <th scope="col" className="n">
                Ø je Monat
              </th>
              <th scope="col" className="n">
                Median
              </th>
              <th scope="col" className="n">
                Summe
              </th>
            </tr>
          </thead>
          <tbody>
            {line(
              'Laufendes Gehalt',
              average.salaryCents,
              figure({
                scope: 'salary',
                title: 'Laufendes Gehalt',
                cents: totals.salaryCents,
                at: 'calc',
              }),
            )}
            {line(
              '− Laufende Ausgaben',
              average.runningCents,
              figure({
                scope: 'running',
                title: 'Laufende Ausgaben',
                cents: totals.runningCents,
                at: 'calc',
              }),
            )}
            {line(
              '− Kreditraten',
              average.debtCents,
              figure({ scope: 'debt', title: 'Kreditraten', cents: totals.debtCents, at: 'calc' }),
            )}
            {line(
              '= Normaler Monat ohne periodische Kosten',
              average.withoutPeriodicCents,
              '',
              'nm-result',
              median.withoutPeriodicCents,
            )}
            {line(
              '− ein Zwölftel der periodischen Kosten',
              average.periodicTwelfthCents,
              figure({
                scope: 'periodic',
                title: 'Periodische Kosten',
                cents: totals.periodicCents,
                at: 'calc',
              }),
            )}
            {line(
              '= Normaler Monat',
              average.withPeriodicCents,
              '',
              'nm-result',
              median.withPeriodicCents,
            )}
          </tbody>
        </ReportTable>
        {average.withPeriodicCents !== null && (
          <p className="cs-note" data-testid="normal-month-result">
            Normaler Monat: {resultText(average.withPeriodicCents)} im Schnitt
            {median.withPeriodicCents !== null &&
              `, ${resultText(median.withPeriodicCents)} im Median`}
            . Weichen die beiden stark ab, prägt ein einzelner Monat den Schnitt.
          </p>
        )}
        {gaps.map((text) => (
          <p key={text} className="cs-note" role="status">
            {text}
          </p>
        ))}
        <ReportTable
          caption={`Getrennt vom normalen Monat: Summe ${span} in Euro`}
          regionLabel="Getrennte Zeilen, bei Bedarf horizontal verschiebbar"
          data-testid="normal-month-apart"
        >
          <thead>
            <tr>
              <th scope="col">Getrennt davon</th>
              <th scope="col" className="n">
                Summe
              </th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Sonderzahlungen</th>
              <td className="n">
                {figure({
                  scope: 'special',
                  title: 'Sonderzahlungen',
                  cents: totals.specialCents,
                  at: 'calc',
                })}
              </td>
            </tr>
            {totals.inseparableCents !== 0 && (
              <tr>
                <th scope="row">Gehalt mit Sonderzahlung, nicht trennbar</th>
                <td className="n">
                  {figure({
                    scope: 'inseparable',
                    title: 'Gehalt mit Sonderzahlung, nicht trennbar',
                    cents: totals.inseparableCents,
                    at: 'calc',
                  })}
                </td>
              </tr>
            )}
            {data.other.map((o) => (
              <tr key={o.key}>
                <th scope="row">{nameOf(data, o.key)}</th>
                <td className="n">
                  {figure({
                    scope: `income:${o.key}`,
                    title: nameOf(data, o.key),
                    cents: o.cents,
                    at: 'calc',
                  })}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Cashflow {span} (alle Zeilen zusammen)</th>
              <td className="n">
                <strong>{eur(totals.cashflowCents)}</strong>
              </td>
            </tr>
          </tfoot>
        </ReportTable>
        <p className="cs-note">
          Laufendes Gehalt ist nur die Einkommensart Gehalt. Periodisch ist, was die App schon so
          kennt: Kategorien der Art „periodisch“ und Buchungen an einer viertel-, halb- oder
          ganzjährlichen geplanten Zahlung. Alles andere zählt als laufend, auch Sparen und Anlegen.
          Kapitalerträge, Erstattungen und Umbuchungen sind keine Haushaltseinnahmen.
        </p>
        {panel('calc')}
      </SectionCard>

      <SectionCard
        no={2}
        title={
          count === 12
            ? 'Die letzten 12 abgeschlossenen Monate'
            : `Abgeschlossene Monate (${count})`
        }
      >
        <NormalMonthChart
          months={data.months}
          onOpen={(month) => {
            const m = data.months.find((x) => x.month === month)!;
            show({
              scope: m.inseparable ? 'inseparable' : 'salary',
              month,
              title: `${m.inseparable ? 'Gehalt, nicht trennbar' : 'Laufendes Gehalt'} · ${monthLong(month)}`,
              cents: m.inseparable ? m.inseparableCents : m.salaryCents,
              at: 'months',
            });
          }}
        />
        <ul className="chart-legend">
          <li>
            <i className="cs-swatch is-salary" aria-hidden="true" />
            Laufendes Gehalt
          </li>
          <li>
            <i className="cs-swatch is-apart" aria-hidden="true" />
            Sonderzahlungen und nicht trennbares Gehalt
          </li>
          <li>
            <i className="cs-swatch is-running" aria-hidden="true" />
            Laufende Ausgaben
          </li>
          <li>
            <i className="cs-swatch is-periodic" aria-hidden="true" />
            Periodische Kosten
          </li>
        </ul>
        <p className="cs-note">
          Der laufende Monat ({monthLong(data.currentMonth)}) ist nicht enthalten.
        </p>
        <ReportBodyDisclosure id="normal-month-months" label="Monatswerte">
          <ReportTable
            caption="Laufendes Gehalt, Sonderzahlungen, laufende Ausgaben, Kreditraten und periodische Kosten je Monat in Euro"
            regionLabel="Monatswerte, bei Bedarf horizontal verschiebbar"
          >
            <thead>
              <tr>
                <th scope="col">Monat</th>
                <th scope="col" className="n">
                  Laufendes Gehalt
                </th>
                <th scope="col" className="n">
                  Sonderzahlungen
                </th>
                <th scope="col" className="n">
                  Laufende Ausgaben
                </th>
                <th scope="col" className="n">
                  Kreditraten
                </th>
                <th scope="col" className="n">
                  Periodische Kosten
                </th>
                <th scope="col" className="n">
                  Ergebnis ohne periodische
                </th>
              </tr>
            </thead>
            <tbody>
              {[...data.months].reverse().map((m) => {
                const at = (scope: string, title: string, cents: number, label?: string) =>
                  figure({
                    scope,
                    month: m.month,
                    title: `${title} · ${monthLong(m.month)}`,
                    cents,
                    at: 'months',
                    ...(label ? { label } : {}),
                  });
                return (
                  <tr key={m.month}>
                    <th scope="row">{monthShort(m.month)}</th>
                    <td className="n">
                      {m.inseparable
                        ? at(
                            'inseparable',
                            'Gehalt, nicht trennbar',
                            m.inseparableCents,
                            `nicht trennbar (${eur(m.inseparableCents)})`,
                          )
                        : m.missing
                          ? 'kein Gehalt'
                          : at('salary', 'Laufendes Gehalt', m.salaryCents)}
                    </td>
                    <td className="n">{at('special', 'Sonderzahlungen', m.specialCents)}</td>
                    <td className="n">{at('running', 'Laufende Ausgaben', m.runningCents)}</td>
                    <td className="n">{at('debt', 'Kreditraten', m.debtCents)}</td>
                    <td className="n">{at('periodic', 'Periodische Kosten', m.periodicCents)}</td>
                    <td className="n">{cell(m.resultCents)}</td>
                  </tr>
                );
              })}
            </tbody>
          </ReportTable>
        </ReportBodyDisclosure>
        {panel('months')}
      </SectionCard>

      <SectionCard
        no={3}
        title="Jahresbilanz der Sonderzahlungen"
        data-testid="normal-month-balance"
      >
        {balance ? (
          <>
            <dl className="nm-balance">
              <div>
                <dt className="bp-label">Lücke über zwölf Monate</dt>
                <dd>{eur(balance.gapCents)}</dd>
              </div>
              <div>
                <dt className="bp-label">Sonderzahlungen</dt>
                <dd>{eur(balance.specialCents)}</dd>
              </div>
              <div>
                <dt className="bp-label">davon Lücke gefüllt</dt>
                <dd>{eur(balance.filledCents)}</dd>
              </div>
              <div>
                <dt className="bp-label">
                  {balance.remainingCents < 0 ? 'fehlt' : 'bleibt übrig'}
                </dt>
                <dd>
                  {eur(Math.abs(balance.remainingCents))}
                  {balance.remainingCents >= 0 && balance.remainingBp !== null
                    ? ` (${shareOfSpecial(balance.remainingBp)})`
                    : ''}
                </dd>
              </div>
            </dl>
            <p className="cs-note">
              Lücke = laufende Ausgaben, Kreditraten und periodische Kosten minus laufendes Gehalt,
              über die zwölf Monate. Andere Einnahmen wie Geschenke oder Nebeneinkünfte zählen hier
              nicht mit.
            </p>
          </>
        ) : (
          <EmptyNote>{balanceGapText(data)}</EmptyNote>
        )}
      </SectionCard>

      <SectionCard no={4} title="Was zur Lücke beiträgt" data-testid="normal-month-drivers">
        {data.drivers === null ? (
          <EmptyNote>
            Für den Vergleich braucht es zwölf abgeschlossene Monate und die zwölf Monate davor;
            davor liegen {data.priorMonths === 1 ? 'einer' : data.priorMonths}.
          </EmptyNote>
        ) : data.drivers.length === 0 ? (
          <EmptyNote>
            Keine Kategorie liegt über ihrem eigenen Schnitt der zwölf Monate davor.
          </EmptyNote>
        ) : (
          <ReportTable
            caption="Die Kategorien mit dem größten Anstieg: Summe der zwölf Monate, der zwölf Monate davor und Veränderung, in Euro"
            regionLabel="Kategorien, bei Bedarf horizontal verschiebbar"
          >
            <thead>
              <tr>
                <th scope="col">Kategorie</th>
                <th scope="col" className="n">
                  12 Monate
                </th>
                <th scope="col" className="n">
                  12 Monate davor
                </th>
                <th scope="col" className="n">
                  Veränderung
                </th>
              </tr>
            </thead>
            <tbody>
              {data.drivers.map((d) => {
                const name = nameOf(data, d.key);
                return (
                  <tr key={d.key}>
                    <th scope="row">{name}</th>
                    <td className="n">
                      {figure({
                        scope: `category:${d.key}`,
                        title: name,
                        cents: d.cents,
                        at: 'drivers',
                      })}
                    </td>
                    <td className="n">
                      {figure({
                        scope: `category:${d.key}`,
                        prior: true,
                        title: `${name} · 12 Monate davor`,
                        cents: d.priorCents,
                        at: 'drivers',
                      })}
                    </td>
                    <td className="n">{eur(d.changeCents, { sign: true })}</td>
                  </tr>
                );
              })}
            </tbody>
          </ReportTable>
        )}
        {panel('drivers')}
      </SectionCard>
    </>
  );
}

const ROLE: Record<NormalMonthBooking['role'], string> = {
  salary: 'Gehalt',
  special: 'Sonderzahlung',
  other: 'Einnahme',
  running: 'laufend',
  debt: 'Kreditrate',
  periodic: 'periodisch',
};

/** The bookings behind one figure, from the same facts, so their sum is the figure. */
function Bookings({ opened, onClose }: { opened: Opened; onClose: () => void }) {
  useAmountPrivacy();
  const query = useQuery(bookingsQuery(opened));
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.scrollIntoView?.({ block: 'nearest' });
    heading.current?.focus({ preventScroll: true });
  }, [opened.scope, opened.month, opened.prior]);
  const rows = query.data?.items ?? [];
  const sum = rows.reduce((total, r) => total + r.cents, 0);
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Esc closes the drill-down from anywhere inside it.
    <section
      className="cs-bookings"
      aria-labelledby={id}
      data-testid="normal-month-bookings"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="cs-bookings-head">
        <h3 id={id} ref={heading} tabIndex={-1}>
          {opened.title} · Buchungen
        </h3>
        <Button variant="ghost" onClick={onClose}>
          Buchungen schließen
        </Button>
      </div>
      {query.isPending ? (
        <LoadingNote what="Buchungen" />
      ) : query.isError ? (
        <ErrorNote what="Buchungen" error={query.error} onRetry={() => void query.refetch()} />
      ) : sum !== opened.cents ? (
        <p role="alert">
          Die Buchungen stimmen nicht mit der Auswertung überein. Bitte lade den Report neu.
        </p>
      ) : rows.length === 0 ? (
        <EmptyNote>Keine Buchungen.</EmptyNote>
      ) : (
        <>
          <ReportTable
            caption={`${opened.title}: Datum, Empfänger, Art, Kategorie oder Einkommensart und Betrag`}
            regionLabel={`${opened.title}, Buchungen, bei Bedarf horizontal verschiebbar`}
          >
            <thead>
              <tr>
                <th scope="col">Datum</th>
                <th scope="col">Empfänger</th>
                <th scope="col">Art</th>
                <th scope="col">Kategorie</th>
                <th scope="col" className="n">
                  Betrag
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={`${r.bookingId}:${i}`}>
                  <td>
                    <AppLink to="/konten/buchungen" search={{ buchung: r.bookingId }}>
                      {longDay(r.date)}
                    </AppLink>
                  </td>
                  <td>{r.payeeName ?? '–'}</td>
                  <td>{ROLE[r.role]}</td>
                  <td>{r.name ?? '–'}</td>
                  <td className="n">{eur(r.cents)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colSpan={4}>
                  Summe
                </th>
                <td className="n">
                  <strong>{eur(sum)}</strong>
                </td>
              </tr>
            </tfoot>
          </ReportTable>
        </>
      )}
    </section>
  );
}
