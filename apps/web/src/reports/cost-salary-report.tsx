import type { CostSalaryBooking, CostSalaryHint, CostSalaryReportData } from '@budget/db';
import { Button, LineLegend, SectionCard, useAmountPrivacy } from '@budget/ui';
import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import { queryString, request } from '../api/http';
import { eur, longDay, pluralBookings } from '../ledger/format';
import { LEDGER_KEY } from '../ledger/queries';
import { EmptyNote, ErrorNote, LoadingNote } from '../ledger/states';
import type { PageMeta } from '../nav/pages';
import type { ReportEntry } from '../nav/reports-catalog';
import { AppLink } from '../shell/app-link';
import { useZeitraum } from '../wealth/zeitraum';
import { CostSalaryMonthsChart, CostSalaryYearsChart } from './cost-salary-charts';
import {
  coverageText,
  gapText,
  pointsText,
  rememberedSelection,
  rememberSelection,
  selectionFrom,
  shareText,
  statementText,
} from './cost-salary-model';
import './cost-salary-report.css';
import { ReportPeriodControl } from './period-quick-select';
import { ReportBodyDisclosure } from './report-body-disclosure';
import { ReportFrame } from './report-frame';
import { ReportTable } from './report-table';
import { monthLong, monthShort, PERIOD_OPTIONS } from './spending-shared';

const PATH = '/api/reports/cost-salary';
const costSalaryQuery = (period: string, categories: string) =>
  queryOptions({
    queryKey: [...LEDGER_KEY, 'cost-salary', period, categories],
    queryFn: () =>
      request<CostSalaryReportData>('GET', `${PATH}${queryString({ period, categories })}`),
    placeholderData: keepPreviousData,
  });
const costSalaryBookingsQuery = (period: string, categories: string, scope: string) =>
  queryOptions({
    queryKey: [...LEDGER_KEY, 'cost-salary', period, categories, 'bookings', scope],
    queryFn: () =>
      request<{ items: CostSalaryBooking[] }>(
        'GET',
        `${PATH}/bookings${queryString({ period, categories, scope })}`,
      ),
  });

/** The selection lives in the URL; a visit without one restores the device's last choice. */
function useSelection(): [string[], (ids: string[]) => void] {
  const { kategorien } = useSearch({ strict: false }) as { kategorien?: unknown };
  const navigate = useNavigate();
  const fromUrl = selectionFrom(kategorien);
  // A box shows its new state at once; the URL follows with the navigation.
  const key = fromUrl?.join(',');
  const [picked, setPicked] = useState<{ ids: string[]; key: string | undefined }>();
  const write = (ids: string[]) =>
    void navigate({
      to: '.',
      search: ((previous: Record<string, unknown>) => ({
        ...previous,
        kategorien: ids.length ? ids : undefined,
      })) as never,
      replace: true,
    });
  useEffect(() => {
    const remembered = fromUrl === undefined ? rememberedSelection() : [];
    if (remembered.length) write(remembered);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once on opening; clearing it later stays cleared
  }, []);
  return [
    (picked && picked.key === key ? picked.ids : fromUrl) ?? [],
    (ids) => {
      setPicked({ ids, key });
      rememberSelection(ids);
      write(ids);
    },
  ];
}

/** Report "Kosten im Verhältnis zum Gehalt": which share of the net salary do costs take? */
export function CostSalaryReport({ report, meta }: { report: ReportEntry; meta: PageMeta }) {
  useAmountPrivacy();
  const [period, setPeriod] = useZeitraum('Alles');
  const [ids, setIds] = useSelection();
  const categories = ids.join(',');
  const query = useQuery(costSalaryQuery(period, categories));
  const data = query.isError ? undefined : query.data;
  const ready = data && data.selected.length > 0 ? data : undefined;
  // The headline names the year the sentence ends with.
  const told = ready?.statement;
  const headline = ready?.years.find(
    (y) => y.year === (told?.kind === 'trend' ? told.to.year : told?.at.year),
  );
  return (
    <ReportFrame
      meta={meta}
      title={report.name}
      subtitle={`${report.pos} · ${report.question} Gehalt und Sonderzahlungen zählen im Monat der Buchung. Beiträge von Kontakten senken nur den eigenen Anteil, Gutschriften des Anbieters die Kosten.`}
      verdict={
        ready && headline
          ? {
              reportId: report.id,
              period,
              partial: !headline.complete,
              metric: {
                label: `${ready.shared ? 'Eigener Anteil' : 'Kosten'} am Nettogehalt · ${headline.year}`,
                value: ready.shared ? headline.ownBp : headline.totalBp,
                unit: 'percent',
              },
            }
          : undefined
      }
      statement={
        ready
          ? statementText(ready.statement, ready.shared, ready.years)
          : data
            ? 'Wähle eine oder mehrere Kategorien, um ihren Anteil am Nettogehalt zu sehen.'
            : query.isError
              ? 'Der Report konnte nicht geladen werden.'
              : 'Der Report wird geladen.'
      }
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
              trend={false}
              includeCurrent
            />
          ),
        },
      ]}
      reportDataBasis={
        data
          ? data.months.length
            ? `${monthShort(data.months[0]!.month)} bis ${monthShort(data.months.at(-1)!.month)}`
            : 'keine Monate mit Aufzeichnungen'
          : undefined
      }
      sourceDate={data?.asOf}
    >
      <div
        className="cost-salary-report"
        data-testid="cost-salary-report"
        aria-busy={query.isFetching}
      >
        {query.isError ? (
          <>
            <ErrorNote
              what="Kosten und Gehalt"
              error={query.error}
              onRetry={() => void query.refetch()}
            />
            {ids.length > 0 && (
              <button type="button" className="cs-open" onClick={() => setIds([])}>
                Auswahl leeren
              </button>
            )}
          </>
        ) : !data ? (
          <LoadingNote what="Kosten und Gehalt" />
        ) : (
          <>
            <CategorySelection data={data} ids={ids} onChange={setIds} />
            {data.unknownCategories > 0 && (
              <p className="cs-note" role="status">
                {data.unknownCategories === 1
                  ? 'Eine gewählte Kategorie steht nicht mehr zur Auswahl.'
                  : `${data.unknownCategories} gewählte Kategorien stehen nicht mehr zur Auswahl.`}{' '}
                <button type="button" className="cs-open" onClick={() => setIds(data.selected)}>
                  Aus der Auswahl entfernen
                </button>
              </p>
            )}
            {ready && (
              <Body
                key={`${ready.period}|${ready.selected.join(',')}`}
                data={ready}
                query={[ready.period, ready.selected.join(',')]}
              />
            )}
          </>
        )}
      </div>
    </ReportFrame>
  );
}

function CategorySelection({
  data,
  ids,
  onChange,
}: {
  data: CostSalaryReportData;
  ids: string[];
  onChange: (ids: string[]) => void;
}) {
  // Open on the first call only; afterwards the reader decides.
  const [open, setOpen] = useState(data.selected.length === 0);
  const names = data.categories.filter((c) => ids.includes(c.id)).map((c) => c.name);
  const fixed = data.categories.filter((c) => c.fixed);
  const others = data.categories.filter((c) => !c.fixed);
  const boxes = (list: CostSalaryReportData['categories'], legend: string) => (
    <fieldset>
      <legend className="sr-only">{legend}</legend>
      {list.map((c) => (
        <label key={c.id}>
          <input
            type="checkbox"
            checked={ids.includes(c.id)}
            onChange={(e) =>
              onChange(e.target.checked ? [...ids, c.id] : ids.filter((id) => id !== c.id))
            }
          />
          {c.name}
        </label>
      ))}
    </fieldset>
  );
  if (!data.categories.length)
    return <EmptyNote>Es gibt noch keine Ausgabenkategorien. Lege sie im Plan an.</EmptyNote>;
  return (
    <details
      className="cs-select"
      open={open}
      onToggle={(e) => {
        if (e.target === e.currentTarget) setOpen(e.currentTarget.open);
      }}
      data-testid="cost-salary-selection"
    >
      <summary>Kategorien: {names.length ? names.join(', ') : 'keine gewählt'}</summary>
      {fixed.length > 0 && boxes(fixed, 'Fixe Kosten')}
      {others.length > 0 &&
        (fixed.length === 0 ? (
          boxes(others, 'Kategorien')
        ) : (
          <details>
            <summary>Weitere Kategorien</summary>
            {boxes(others, 'Weitere Kategorien')}
          </details>
        ))}
    </details>
  );
}

const HINT: Record<CostSalaryHint, string> = {
  untyped: 'Eingänge ohne Einkommensart, nicht als Gehalt gezählt:',
  unassigned: 'Beiträge von Kontakten ohne Kategorie, nicht abgezogen:',
  unclear: 'Gutschriften ohne Empfänger, als Gutschrift des Anbieters gezählt:',
  provider: 'Eingänge von Kontakten, die hier auch Geld bekommen, als Beitrag gezählt:',
};

type Place = 'months' | 'years' | 'hints';

function Body({ data, query }: { data: CostSalaryReportData; query: [string, string] }) {
  useAmountPrivacy();
  const [open, setOpen] = useState<{ scope: string; at: Place } | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const show = (at: Place) => (scope: string) => {
    trigger.current = document.activeElement as HTMLElement | null;
    setOpen({ scope, at });
  };
  const panel = (at: Place) =>
    open?.at === at && (
      <Bookings
        scope={open.scope}
        query={query}
        data={data}
        onClose={() => {
          setOpen(null);
          trigger.current?.focus();
        }}
      />
    );
  const { normal } = data;
  const hints = data.hints.length > 0 && (
    <SectionCard
      no={data.years.length ? (normal ? 4 : 3) : 1}
      title="Nicht eindeutig zugeordnet"
      data-testid="cost-salary-hints"
    >
      <ul className="cs-hints">
        {data.hints.map((h) => (
          <li key={h.hint}>
            {HINT[h.hint]}
            <button type="button" className="cs-open" onClick={() => show('hints')(h.hint)}>
              {pluralBookings(h.count)}, {eur(h.cents)}
            </button>
          </li>
        ))}
      </ul>
      {panel('hints')}
    </SectionCard>
  );
  if (!data.years.length)
    return (
      <>
        <EmptyNote>
          {data.months.length
            ? 'Im Zeitraum ist kein Gehalt gebucht. Wähle einen anderen Zeitraum oder ordne den Gehaltseingängen die Einkommensart Gehalt zu.'
            : 'Für diesen Zeitraum gibt es keine Aufzeichnungen.'}
        </EmptyNote>
        {hints}
      </>
    );
  return (
    <>
      <SectionCard no={1} title="Gehalt und Kosten je Monat">
        <CostSalaryMonthsChart data={data} onOpen={show('months')} />
        <ul className="chart-legend">
          <li>
            <i className="cs-swatch is-salary" aria-hidden="true" />
            Gehalt
          </li>
        </ul>
        <LineLegend
          items={[
            { kind: 'previous', label: 'Ø Gehalt im Jahr', className: 'cs-mean' },
            { kind: 'actual', label: 'Kosten gesamt' },
            { kind: 'forecast', label: 'Eigener Anteil' },
          ]}
        />
        {data.gaps.length > 0 && <p className="cs-note">{gapText(data.gaps)}</p>}
        <ReportBodyDisclosure id="cost-salary-months" label="Monatswerte">
          <ReportTable
            caption="Gehalt, Kosten und eigener Anteil je Monat in Euro"
            regionLabel="Monatswerte, bei Bedarf horizontal verschiebbar"
          >
            <thead>
              <tr>
                <th scope="col">Monat</th>
                <th scope="col" className="n">
                  Gehalt
                </th>
                <th scope="col" className="n">
                  Kosten
                </th>
                <th scope="col" className="n">
                  Beiträge
                </th>
                <th scope="col" className="n">
                  Eigener Anteil
                </th>
              </tr>
            </thead>
            <tbody>
              {[...data.months].reverse().map((m) => (
                <tr key={m.month}>
                  <th scope="row">
                    <button
                      type="button"
                      className="cs-open"
                      onClick={() => show('months')(m.month)}
                    >
                      {monthShort(m.month)}
                    </button>
                  </th>
                  <td className="n">{m.counted ? eur(m.salaryCents) : 'kein Gehalt'}</td>
                  <td className="n">{eur(m.costCents)}</td>
                  <td className="n">{eur(m.contributionCents)}</td>
                  <td className="n">{eur(m.ownCents)}</td>
                </tr>
              ))}
            </tbody>
          </ReportTable>
        </ReportBodyDisclosure>
        {panel('months')}
      </SectionCard>

      <SectionCard no={2} title="Anteil am Nettogehalt je Jahr">
        <CostSalaryYearsChart years={data.years} onOpen={show('years')} />
        <ul className="chart-legend">
          <li>
            <i className="cs-swatch is-total" aria-hidden="true" />
            Kosten gesamt
          </li>
          <li>
            <i className="cs-swatch is-own" aria-hidden="true" />
            Eigener Anteil
          </li>
        </ul>
        <ReportTable
          caption="Durchschnittliches Gehalt, Kosten und eigener Anteil je Jahr; Veränderung zum Vorjahr in Prozentpunkten"
          regionLabel="Jahreswerte, bei Bedarf horizontal verschiebbar"
          data-testid="cost-salary-years"
        >
          <thead>
            <tr>
              <th scope="col">Jahr</th>
              <th scope="col" className="n">
                Ø Gehalt
              </th>
              <th scope="col" className="n">
                Ø Kosten
              </th>
              <th scope="col" className="n">
                Kosten in %
              </th>
              <th scope="col" className="n" aria-label="Kosten zum Vorjahr">
                zum Vorjahr
              </th>
              <th scope="col" className="n">
                Ø eigener Anteil
              </th>
              <th scope="col" className="n">
                Eigener in %
              </th>
              <th scope="col" className="n" aria-label="Eigener Anteil zum Vorjahr">
                zum Vorjahr
              </th>
              <th scope="col" className="n">
                Monate
              </th>
            </tr>
          </thead>
          <tbody>
            {[...data.years].reverse().map((y) => (
              <tr key={y.year}>
                <th scope="row">
                  <button type="button" className="cs-open" onClick={() => show('years')(y.year)}>
                    {y.year}
                  </button>
                  {!y.complete && <small>{coverageText(y)}</small>}
                </th>
                <td className="n">{eur(y.averageSalaryCents)}</td>
                <td className="n">{eur(y.averageCostCents)}</td>
                <td className="n">{shareText(y.totalBp)}</td>
                <td className="n">{pointsText(y.change?.totalBp)}</td>
                <td className="n">{eur(y.averageOwnCents)}</td>
                <td className="n">{shareText(y.ownBp)}</td>
                <td className="n">{pointsText(y.change?.ownBp)}</td>
                <td className="n">{y.months}</td>
              </tr>
            ))}
          </tbody>
        </ReportTable>
        {panel('years')}
      </SectionCard>

      {normal && (
        <SectionCard no={3} title="Normaler Monat" data-testid="cost-salary-normal">
          <dl className="cs-normal">
            <div>
              <dt className="bp-label">Kosten gesamt</dt>
              <dd>{shareText(normal.totalBp)}</dd>
            </div>
            <div>
              <dt className="bp-label">Eigener Anteil</dt>
              <dd>{shareText(normal.ownBp)}</dd>
            </div>
          </dl>
          <p className="cs-note">
            Anteil am Nettogehalt in{' '}
            {normal.months === 1 ? 'dem Monat' : `den ${normal.months} Monaten`} ohne Sonderzahlung.
          </p>
        </SectionCard>
      )}
      {hints}
    </>
  );
}

const ROLE: Record<CostSalaryBooking['role'], string> = {
  salary: 'Gehalt',
  cost: 'Kosten',
  contribution: 'Beitrag',
  untyped: 'ohne Einkommensart',
  unassigned: 'Beitrag ohne Kategorie',
  unclear: 'Gutschrift',
  provider: 'Beitrag',
};
const HINT_TITLE: Partial<Record<string, string>> = {
  untyped: 'Eingänge ohne Einkommensart',
  unassigned: 'Beiträge ohne Kategorie',
  unclear: 'Gutschriften ohne Empfänger',
  provider: 'Beiträge von Kontakten, die auch Geld bekommen',
};

/** The bookings behind a month, a year or a hint, from the same facts as the figures. */
function Bookings({
  scope,
  query: [period, categories],
  data,
  onClose,
}: {
  scope: string;
  query: [string, string];
  data: CostSalaryReportData;
  onClose: () => void;
}) {
  useAmountPrivacy();
  const query = useQuery(costSalaryBookingsQuery(period, categories, scope));
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.scrollIntoView?.({ block: 'nearest' });
    heading.current?.focus({ preventScroll: true });
  }, [scope]);
  const hint = HINT_TITLE[scope];
  const title = hint ?? (scope.length === 7 ? monthLong(scope) : scope);
  const rows = query.data?.items ?? [];
  const sum = (role: CostSalaryBooking['role']) =>
    rows.reduce((total, r) => total + (r.role === role ? r.cents : 0), 0);
  const figure = hint
    ? undefined
    : (data.months.find((m) => m.month === scope) ?? data.years.find((y) => y.year === scope));
  const differs =
    query.isSuccess &&
    figure !== undefined &&
    (sum('salary') !== figure.salaryCents ||
      sum('cost') !== figure.costCents ||
      sum('contribution') !== figure.contributionCents);
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Esc closes the drill-down from anywhere inside it.
    <section
      className="cs-bookings"
      aria-labelledby={id}
      data-testid="cost-salary-bookings"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="cs-bookings-head">
        <h3 id={id} ref={heading} tabIndex={-1}>
          {title} · Buchungen
        </h3>
        <Button variant="ghost" onClick={onClose}>
          Buchungen schließen
        </Button>
      </div>
      {query.isPending ? (
        <LoadingNote what="Buchungen" />
      ) : query.isError ? (
        <ErrorNote what="Buchungen" error={query.error} onRetry={() => void query.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyNote>Keine Buchungen.</EmptyNote>
      ) : (
        <>
          {differs && (
            <p role="alert">
              Die Buchungen stimmen nicht mit der Auswertung überein. Bitte lade den Report neu.
            </p>
          )}
          <ReportTable
            caption={`${title}: Datum, Empfänger, Art, Kategorie und Betrag`}
            regionLabel={`${title}, Buchungen, bei Bedarf horizontal verschiebbar`}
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
                  <td>{r.role === 'cost' && r.cents < 0 ? 'Gutschrift' : ROLE[r.role]}</td>
                  <td>{r.categoryName ?? '–'}</td>
                  <td className="n">{eur(r.cents)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              {(hint
                ? [scope as CostSalaryHint]
                : (['salary', 'cost', 'contribution'] as const)
              ).map((role) => (
                <tr key={role}>
                  <th scope="row" colSpan={4}>
                    Summe {ROLE[role]}
                  </th>
                  <td className="n">
                    <strong>{eur(sum(role))}</strong>
                  </td>
                </tr>
              ))}
            </tfoot>
          </ReportTable>
        </>
      )}
    </section>
  );
}
