import { useNavigate, useSearch } from '@tanstack/react-router';
import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import { useIsPhone } from '@budget/ui';
import { useElementWidth } from '../charts/use-element-width';
import { ReportBodyDisclosure } from './report-body-disclosure';
import { ReportViewControl } from './report-view-control';
import { inflationCalculation } from './budget-cost-inflation-presentation';
import './budget-cost-inflation-redesign.css';
import { AppLink } from '../shell/app-link';
import { Fragment, useId, useState } from 'react';
import { chartPoints, chartPercent } from '../charts/tooltip-data';
import {
  useAmountPrivacy,
  privateAmount,
  AxisLine,
  ChartSvg,
  ClassSwatch,
  Graticule,
  Line,
  LineLegend,
  XTicks,
  Segmented,
} from '@budget/ui';
import type { InflationReport } from '@budget/db';
import { addMonths } from '@budget/domain';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { request } from '../api/http';
import { eur, longDay, MINUS } from '../ledger/format';
import { LEDGER_KEY } from '../ledger/queries';
import type { PageMeta } from '../nav/pages';
import type { ReportEntry } from '../nav/reports-catalog';
import { ReportFrame as PageFrame } from './report-frame';
import { bpText, monthShort, ReportQuery, ScrollRegion } from './spending-shared';
import { InflationExplorer } from './inflation-explorer';
import { ReportTable } from './report-table';

const inflationQuery = queryOptions({
  queryKey: [...LEDGER_KEY, 'personal-inflation'],
  retry: false,
  queryFn: () => request<InflationReport>('GET', '/api/reports/spending/inflation'),
});

const num1 = new Intl.NumberFormat('de-AT', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const num2 = new Intl.NumberFormat('de-AT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const index1 = (value: number) => num1.format(value);
/** Percentage points from hundredths of a point (`81` = +0,81 Pp). */
const pp = (bp: number) => `${bp < 0 ? MINUS : ''}${num2.format(Math.abs(bp) / 100)}`;
const yearPercent = (bp: number | null) =>
  bp === null ? '–' : `${bp < 0 ? MINUS : bp > 0 ? '+' : ''}${num2.format(Math.abs(bp) / 100)} %`;

/** 2.4 Persönliche Inflation: Wie stark steigen unsere Preise? */
export function PersonalInflationReport({ report, meta }: { report: ReportEntry; meta: PageMeta }) {
  useAmountPrivacy();
  const search = useSearch({ strict: false }) as {
    inflationsansicht?: 'basket' | 'explorer';
    warenkorb?: 'base' | 'year';
  };
  const navigate = useNavigate();
  const view = search.inflationsansicht ?? 'basket';
  const basketView = search.warenkorb ?? 'base';
  const changePresentation = (values: {
    inflationsansicht?: 'basket' | 'explorer';
    warenkorb?: 'base' | 'year';
  }) =>
    void navigate({
      to: '.',
      search: ((previous: Record<string, unknown>) => ({ ...previous, ...values })) as never,
      hash: (previous) => previous ?? '',
      replace: true,
    });
  const query = useQuery(inflationQuery);
  const data = query.data && !query.isFetching ? query.data : undefined;
  return (
    <PageFrame
      calculation={data && !query.isError ? inflationCalculation(data) : undefined}
      reportControls={
        REDESIGN_ENABLED ? (
          <ReportViewControl
            label="Inflationsansicht"
            options={INFLATION_VIEWS}
            value={view}
            onChange={(value) => changePresentation({ inflationsansicht: value })}
          />
        ) : undefined
      }
      verdict={
        data && !query.isError
          ? {
              reportId: report.id,
              period: data.toMonth ?? '',
              metric: {
                label: 'Eigene Preisänderung',
                value: data.latestComparison?.ownBp ?? null,
                unit: 'percent',
              },
            }
          : undefined
      }
      meta={meta}
      title={report.name}
      subtitle={`${report.pos} · ${report.question}`}
      reportDataBasis={
        query.isError
          ? 'nicht verfügbar'
          : data
            ? data.points.length
              ? `${monthShort(data.baseMonth as string)} bis ${monthShort(data.toMonth as string)}`
              : data.insufficientReason === 'months'
                ? 'weniger als 13 Monate'
                : 'Warenkorb nicht berechenbar'
            : 'wird geladen'
      }
      reportStand={{ label: 'Stichtag', value: 'Monatsende' }}
    >
      <p>
        <AppLink to="/einstellungen/warenkorb">Warenkorb bearbeiten</AppLink>
      </p>
      <div className="kview sr r11-body r11-inflation" data-testid="personal-inflation">
        <ReportQuery query={query} what="Persönliche Inflation">
          {(result) => (
            <Body
              data={result}
              selectedView={REDESIGN_ENABLED ? view : undefined}
              selectedBasket={REDESIGN_ENABLED ? basketView : undefined}
              revealBasket={REDESIGN_ENABLED ? search.warenkorb : undefined}
              onBasket={(value) => changePresentation({ warenkorb: value })}
            />
          )}
        </ReportQuery>
      </div>
    </PageFrame>
  );
}

const INFLATION_VIEWS = [
  { value: 'basket', label: 'Warenkorb vs. VPI' },
  { value: 'explorer', label: 'Kategorie-Explorer' },
] as const;
function Body({
  data,
  selectedView,
  selectedBasket,
  revealBasket,
  onBasket,
}: {
  data: InflationReport;
  selectedView: 'basket' | 'explorer' | undefined;
  selectedBasket: 'base' | 'year' | undefined;
  revealBasket: 'base' | 'year' | undefined;
  onBasket: (view: 'base' | 'year') => void;
}) {
  const [localView, setView] = useState<'basket' | 'explorer'>('basket');
  const view = selectedView ?? localView;
  return (
    <>
      {!REDESIGN_ENABLED && (
        <div className="sr-wide">
          <Segmented
            label="Inflationsansicht"
            options={INFLATION_VIEWS}
            value={view}
            onChange={setView}
          />
        </div>
      )}
      {view === 'explorer' ? (
        <InflationExplorer categories={data.basketSettings} rows={data.explorer} />
      ) : (
        <BasketBody
          data={data}
          selectedBasket={selectedBasket}
          revealBasket={revealBasket}
          onBasket={onBasket}
        />
      )}
    </>
  );
}

export function BasketBody({
  data,
  selectedBasket,
  revealBasket,
  onBasket,
}: {
  data: InflationReport;
  selectedBasket?: 'base' | 'year' | undefined;
  revealBasket?: 'base' | 'year' | undefined;
  onBasket?: ((view: 'base' | 'year') => void) | undefined;
}) {
  useAmountPrivacy();
  const [localBasket, setLocalBasket] = useState<'base' | 'year'>('base');
  const basketView = selectedBasket ?? localBasket;
  const setBasketView = (value: 'base' | 'year') =>
    selectedBasket === undefined ? setLocalBasket(value) : onBasket?.(value);
  if (data.status !== 'ok')
    return (
      <section className="sr-card sr-wide" aria-labelledby="pi-empty">
        <div className="sr-head">
          <h2 id="pi-empty">Noch kein Preisindex</h2>
        </div>
        <p className="sr-empty" role="status" data-testid="pi-empty-reason">
          {data.insufficientReason === 'cpi'
            ? 'Für eine gewählte VPI-Teilindex-Kategorie fehlen mindestens 13 zusammenhängende Monate mit veröffentlichten Preiswerten. Die Kategorie wird nicht still aus dem Warenkorb entfernt.'
            : data.insufficientReason === 'months'
              ? 'Für eine Teuerung über zwölf Monate braucht der Report mindestens 13 geschlossene Monate.'
              : 'Für den eigenen Warenkorb braucht der Report Fixkosten mit Preis und Ausgaben im ersten Jahr der Aufzeichnung: gespeicherte Preisversionen oder regelmäßige Buchungen, auch Quartals-, Halbjahres- und Jahreszahlungen.'}
        </p>
        {data.referenceLatest ? (
          <p className="sr-note" data-testid="pi-empty-reference">
            Zum Vergleich: Der Verbraucherpreisindex (Statistik Austria) ändert sich im{' '}
            {monthShort(data.referenceLatest.month)} um{' '}
            {bpText(data.referenceLatest.changeBp, { sign: true })} gegenüber dem Vorjahresmonat.
          </p>
        ) : null}
      </section>
    );
  const maxPp = Math.max(1, ...data.contributions.map((c) => Math.abs(c.contributionBp)));
  const hasConsumption = data.basket.some((b) => b.source === 'trailing');
  const hasProxy = data.basket.some((b) => b.source === 'cpi');
  return (
    <>
      {REDESIGN_ENABLED && <InflationIndexSummary data={data} />}
      <ReportBodyDisclosure id="inflation-basis" label="Warenkorb, VPI und Datenquellen">
        <section className="sr-card" aria-labelledby="pi-main">
          <div className="sr-head">
            <span className="bp-section-no" aria-hidden="true">
              1
            </span>
            <h2 id="pi-main">Eigene Teuerung, 12 Monate</h2>
            <span className="sr-state" data-testid="pi-reference-state">
              {data.latestComparison ? (
                <>
                  <Term term="VPI" /> {bpText(data.latestComparison.referenceBp, { sign: true })} ·
                  Differenz {num1.format(data.latestComparison.differenceBp / 100)}{' '}
                  <Term term="Pp" /> ({monthShort(data.latestComparison.month)})
                </>
              ) : data.referenceAvailable ? (
                <>
                  <Term term="VPI" />
                  -Reihe ohne Überschneidung
                </>
              ) : (
                'kein Verbraucherpreisindex gespeichert'
              )}
            </span>
          </div>
          <div className="sr-fig">
            <span>
              {hasConsumption
                ? 'Warenkorbänderung · Preis und Verbrauch'
                : 'Preisbeobachtung des Warenkorbs'}
              {hasProxy ? ' · mit Kategorieproxy' : ''}
            </span>
            <strong data-testid="pi-rate">{bpText(data.inflationBp, { sign: true })}</strong>
          </div>
          <p className="sr-note" data-testid="pi-method">
            {hasConsumption
              ? 'Enthält Durchschnittsausgaben: Das gleitende 12-Monats-Mittel mischt Preis, Verbrauch, Nachzahlungen und Gutschriften.'
              : 'Vertragspreise zeigen Preisänderungen; aus Buchungen abgeleitete Preise bleiben eine Näherung ohne Mengenprüfung.'}
            {hasProxy
              ? ' VPI-Teilindizes sind ein Kategorieproxy, keine Beobachtung deiner eigenen Kaufpreise.'
              : ''}
          </p>
          <div className="chain-inline" role="group" aria-label="Maßkette persönliche Inflation">
            <span className="ct-pair">
              <span className="ct-term">
                <span className="ct-label tech">
                  Warenkorb {monthShort(data.fromMonth as string)}
                </span>
                <span className="ct-val">{index1(data.indexFrom as number)}</span>
              </span>
            </span>
            <span className="ct-pair">
              <span className="ct-op" aria-hidden="true">
                →
              </span>
              <span className="ct-term">
                <span className="ct-label tech">{monthShort(data.toMonth as string)}</span>
                <span className="ct-val">{index1(data.indexTo as number)}</span>
              </span>
            </span>
            <span className="ct-pair">
              <span className="ct-op" aria-hidden="true">
                =
              </span>
              <span className="ct-term is-result">
                <span className="ct-label tech">Teuerung</span>
                <span className="ct-val">{bpText(data.inflationBp, { sign: true })}</span>
              </span>
            </span>
          </div>
          {!REDESIGN_ENABLED && <IndexChart data={data} />}
          <p className="sr-note">
            Eigener Warenkorb · <Term term="Index" /> · Start = 100; <Term term="VPI" /> als
            Vergleich. VPI-Teilindizes begrenzen den Warenkorb auf den letzten gemeinsam
            veröffentlichten Monat.
          </p>
          {data.reference ? (
            <p className="sr-note">
              {data.reference.source === 'fixture' ? (
                <>
                  Synthetische Beispielreihe statt <Term term="VPI" /> (Entwicklungsdaten).
                </>
              ) : data.reference.lastMonth >= '2026-01' ? (
                'Verbraucherpreisindex: Statistik Austria, Basis 2020 (bis Dez 2025) und Basis 2025 (ab Jän 2026), beide Open Data, CC BY 4.0. Die Basis 2025 ist über den Jahresdurchschnitt 2025 auf die Basis 2020 verkettet.'
              ) : (
                'Verbraucherpreisindex: Statistik Austria, Basis 2020 (Open Data, CC BY 4.0).'
              )}{' '}
              Die Reihe reicht bis {monthShort(data.reference.lastMonth)}
              {data.reference.fetchedAt
                ? ` und wurde am ${longDay(data.reference.fetchedAt.slice(0, 10))} gelesen`
                : ''}
              ; die nächtliche Marktabfrage liest sie höchstens einmal im Monat neu. Der Vergleich
              gilt, soweit beide Reihen reichen.
            </p>
          ) : (
            <p className="sr-note" role="status">
              Ein Verbraucherpreisindex ist noch nicht gespeichert; die nächtliche Marktabfrage holt
              ihn von Statistik Austria, sobald sie läuft.
            </p>
          )}
        </section>
      </ReportBodyDisclosure>

      <ReportBodyDisclosure id="inflation-method" label="So wird gerechnet">
        <section className="sr-card" aria-labelledby="pi-how">
          <div className="sr-head">
            <span className="bp-section-no" aria-hidden="true">
              2
            </span>
            <h2 id="pi-how">So wird gerechnet</h2>
          </div>
          <p className="sr-note">
            Vertragspreise werden mit ihrem eigenen ersten Preis und den Ausgabenanteilen gewichtet;
            jährliche Neugewichtung am Dezember-Link. Neue Positionen starten ohne Sprung, zeitnahe
            Nachfolger derselben Kategorie und Zahlungsfrequenz übernehmen den alten Preisvergleich.
            Regelmäßige Reihen ohne gespeicherten Verlauf werden aus Buchungen abgeleitet. Der
            Warenkorb deckt {bpText(data.coverageBp)} des Konsums im Basisjahr.
          </p>
          {data.derivedContracts.length > 0 && (
            <p className="sr-note" data-testid="pi-derived">
              Aus Buchungen abgeleitet: {data.derivedContracts.map((c) => c.name).join(', ')}.
            </p>
          )}
        </section>
      </ReportBodyDisclosure>

      {
        <>
          <ReportBodyDisclosure id="inflation-monthly" label="Änderung zum Vorjahresmonat">
            <section className="sr-card sr-wide" aria-labelledby="pi-monthly">
              <div className="sr-head">
                <span className="bp-section-no" aria-hidden="true">
                  3
                </span>
                <h2 id="pi-monthly">
                  Teuerung je Monat gegen den <Term term="VPI" />
                </h2>
                <span className="sr-state">Veränderung zum Vorjahresmonat</span>
              </div>
              <MonthlyChart data={data} />
              <LineLegend
                items={[
                  { kind: 'actual', label: 'Eigener Warenkorb' },
                  { kind: 'previous', label: 'Verbraucherpreisindex' },
                ]}
              />
              <p className="sr-note">
                Ein Strich heißt: Der <Term term="VPI" /> reicht für diesen Monat oder das Vorjahr
                nicht. Die Differenz ist die eigene Teuerung minus <Term term="VPI" /> in
                Prozentpunkten.
              </p>
            </section>
          </ReportBodyDisclosure>

          <ReportBodyDisclosure id="inflation-yearly" label="Je Kalenderjahr">
            <section className="sr-card sr-wide" aria-labelledby="pi-yearly">
              <div className="sr-head">
                <span className="bp-section-no" aria-hidden="true">
                  4
                </span>
                <h2 id="pi-yearly">Je Kalenderjahr</h2>
              </div>
              <ReportTable
                caption="Teuerung je Kalenderjahr"
                regionLabel="Teuerung je Kalenderjahr"
                className="sr-table"
                data-testid="yearly-table"
              >
                <thead>
                  <tr>
                    <th scope="col">Jahr</th>
                    <th scope="col">Deine Teuerung</th>
                    <th scope="col">
                      <Term term="VPI" />
                    </th>
                    <th scope="col">Ergebnis</th>
                  </tr>
                </thead>
                <tbody>
                  {data.years.map((y) => (
                    <tr key={y.year}>
                      <th scope="row">
                        {y.year}
                        {!y.throughMonth.endsWith('-12') && (
                          <small>bis {monthShort(y.throughMonth)}</small>
                        )}
                      </th>
                      {y.ownChangeBp === null ? (
                        <td colSpan={3}>Für diesen Monat fehlt der Vergleichsmonat im Vorjahr.</td>
                      ) : (
                        <>
                          <td>{yearPercent(y.ownChangeBp)}</td>
                          <td>{yearPercent(y.referenceChangeBp)}</td>
                          <td>
                            {y.differenceBp === null ? (
                              <>
                                Für den <Term term="VPI" /> fehlt der Vergleichsmonat.
                              </>
                            ) : y.differenceBp === 0 ? (
                              <>
                                Gleich wie der <Term term="VPI" />
                              </>
                            ) : (
                              <>
                                {pp(Math.abs(y.differenceBp))} Prozentpunkte{' '}
                                {y.differenceBp > 0 ? 'über' : 'unter'} dem <Term term="VPI" />
                              </>
                            )}
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </ReportTable>
              <p className="sr-note">
                Dezember gegen Dezember; im laufenden Jahr der letzte Monat gegen denselben
                Vorjahresmonat.
              </p>
            </section>
          </ReportBodyDisclosure>
        </>
      }

      <ReportBodyDisclosure id="inflation-contributions" label="Beitrag je Kategorie · vollständig">
        <section className="sr-card sr-wide" aria-labelledby="pi-contrib">
          <div className="sr-head">
            <span className="bp-section-no" aria-hidden="true">
              5
            </span>
            <h2 id="pi-contrib">Beitrag je Kategorie</h2>
            <span className="sr-state">
              Summe {pp(data.contributionSumBp)} <Term term="Pp" />
            </span>
          </div>
          <p className="sr-note">
            Vergleich {monthShort(data.fromMonth as string)} bis{' '}
            {monthShort(data.toMonth as string)} · Veränderung zum Vorjahresmonat.
          </p>
          <ReportTable
            caption="Gewicht, Preisänderung und Beitrag in Prozentpunkten je Kategorie"
            regionLabel="Beitrag je Kategorie, bei Bedarf horizontal verschiebbar"
            className="sr-table"
            data-testid="contributions-table"
          >
            <thead>
              <tr>
                <th scope="col">Kategorie</th>
                <th scope="col" className="n">
                  Gewicht
                </th>
                <th scope="col" className="n">
                  Änderung 12 M
                </th>
                <th scope="col">Beitrag</th>
                <th scope="col" className="n">
                  <Term term="Pp" />
                </th>
              </tr>
            </thead>
            <tbody>
              {data.contributions.map((c) => (
                <tr key={c.id}>
                  <th scope="row">
                    <span className="sr-name">
                      {c.class ? <ClassSwatch kind={c.class} /> : null}
                      <span>{c.name}</span>
                    </span>
                  </th>
                  <td className="n">{bpText(c.shareBp)}</td>
                  <td className="n">{bpText(c.changeBp)}</td>
                  <td>
                    <span className="sr-pp" aria-hidden="true">
                      <i
                        className={c.contributionBp < 0 ? 'is-neg' : ''}
                        style={{ width: `${(Math.abs(c.contributionBp) / maxPp) * 100}%` }}
                      />
                    </span>
                  </td>
                  <td className="n">
                    <strong>{pp(c.contributionBp)}</strong>
                  </td>
                </tr>
              ))}
            </tbody>
          </ReportTable>
          <p className="sr-note">
            Die Beiträge stammen aus denselben Indexänderungen wie die Leitkennzahl. Gerundete
            Hundertstel Prozentpunkte werden so verteilt, dass die Summe genau stimmt.
          </p>
        </section>
      </ReportBodyDisclosure>
      <ReportBodyDisclosure
        reveal={revealBasket}
        id="inflation-basket"
        label="Warenkorb-Gewichte und Preisgeschichte"
      >
        <section className="sr-card sr-wide" aria-labelledby="pi-basket">
          <div className="sr-head">
            <span className="bp-section-no" aria-hidden="true">
              6
            </span>
            <h2 id="pi-basket">Warenkorb</h2>
            <ReportViewControl
              label="Warenkorbansicht"
              className="pi-basket-view"
              options={[
                { value: 'base', label: 'Seit Basis' },
                { value: 'year', label: 'Je Jahr' },
              ]}
              value={basketView}
              onChange={setBasketView}
            />
          </div>
          <p className="sr-note" data-testid="pi-coverage">
            Abdeckung: {bpText(data.coverageBp)} des Konsums im Basisjahr. Der Index beschreibt nur
            diesen Warenkorb; {data.excludedCategories} Kategorien sind nicht enthalten.
          </p>
          {basketView === 'year' ? (
            <BasketYears data={data} />
          ) : (
            <ReportTable
              caption="Verträge im Warenkorb"
              regionLabel="Verträge im Warenkorb"
              className="sr-table"
              data-testid="inflation-basket"
            >
              <thead>
                <tr>
                  <th scope="col">Kategorie / Vertrag</th>
                  <th scope="col">Messung / Quelle</th>
                  <th scope="col">Gewicht</th>
                  <th scope="col">Basis: Preis / Index</th>
                  <th scope="col">Zuletzt: Preis / Index</th>
                  <th scope="col">Änderung ab Basis</th>
                  <th scope="col">
                    Beitrag <Term term="Pp" />
                  </th>
                </tr>
              </thead>
              <tbody>
                {[...new Set(data.basket.map((b) => b.categoryId))].map((id) => (
                  <BasketCategory key={id} id={id} data={data} />
                ))}
              </tbody>
            </ReportTable>
          )}
          <p className="sr-note">
            {basketView === 'year'
              ? 'Ø je Monat ist das Mittel der beobachteten Monatspreise. Die Preisänderung vergleicht dieselben Monate im Vorjahr. Beiträge stammen aus dem verketteten Index: Dezember gegen Dezember, im laufenden Jahr der letzte Monat gegen den Vorjahresmonat. Ihre Summe ergibt genau „Je Kalenderjahr“. Ein Strich heißt: Preis oder Vergleich fehlt.'
              : `Änderung ab Basis vergleicht den ersten und letzten beobachteten Monat der jeweiligen Position (bei beendeten Positionen nicht heute). Gewichte werden jährlich erneuert. Beiträge vergleichen ${monthShort(data.fromMonth as string)} bis ${monthShort(data.toMonth as string)} und ergeben die Leitkennzahl.`}
          </p>
          <p className="sr-note">
            Bei VPI-Teilindizes kommt der Preis von Statistik Austria, das Gewicht aus deinen
            Ausgaben im Basisjahr; die Werte sind Indexstände (Basis = 100).
          </p>
          {data.hasOverrides && (
            <p className="sr-note">Warenkorb in den Einstellungen festgelegt</p>
          )}
          <details>
            <summary>Nicht im Warenkorb · {data.excludedCategories} Kategorien</summary>
            <ul>
              {data.excluded.map((c) => (
                <li key={c.id}>
                  {c.name} · {c.reason}
                </li>
              ))}
            </ul>
          </details>
        </section>
      </ReportBodyDisclosure>
    </>
  );
}

function InflationIndexSummary({ data }: { data: InflationReport }) {
  useAmountPrivacy();
  const [ref, measured] = useElementWidth<HTMLDivElement>();
  const phone = useIsPhone();
  return (
    <>
      <section className="sr-card r11-inflation-chart" aria-labelledby="r11-index-title">
        <h2 id="r11-index-title">
          Preisindex · 100 = {data.baseMonth ? monthShort(data.baseMonth) : 'Basis'}
        </h2>
        <div ref={ref}>
          <IndexChart
            data={data}
            width={Math.max(240, measured || 320)}
            height={phone ? 176 : 240}
          />
        </div>
        <LineLegend
          items={[
            { kind: 'actual', label: 'Eigener Warenkorb' },
            ...(data.referenceAvailable ? [{ kind: 'previous' as const, label: 'VPI' }] : []),
          ]}
        />
        <p className="sr-note">
          {data.latestComparison
            ? `Gleicher Vorjahresmonat: ${monthShort(data.latestComparison.month)}.`
            : 'Kein gemeinsamer VPI-Vergleich.'}{' '}
          {data.basket.some((row) => row.source === 'trailing')
            ? 'Warenkorbänderung enthält Preis und Verbrauch. '
            : ''}
          {data.basket.some((row) => row.source === 'cpi') ? 'Mit Kategorieproxy. ' : ''}
          {data.reference
            ? `VPI bis ${monthShort(data.reference.lastMonth)}${data.reference.fetchedAt ? ` · gelesen ${longDay(data.reference.fetchedAt.slice(0, 10))}` : ''}.`
            : 'Kein Verbraucherpreisindex gespeichert.'}
        </p>
      </section>
      <section className="sr-card r11-inflation-contrib" aria-labelledby="r11-contrib-title">
        <h2 id="r11-contrib-title">Größte Beiträge · 12 Monate</h2>
        <table className="r11-table">
          <caption className="sr-only">
            Sechs größte Beiträge zum Warenkorb, vollständige Liste im Detail
          </caption>
          <thead>
            <tr>
              <th scope="col">Kategorie</th>
              <th scope="col">Änderung</th>
              <th scope="col">Beitrag</th>
            </tr>
          </thead>
          <tbody>
            {[...data.contributions]
              .sort((a, b) => Math.abs(b.contributionBp) - Math.abs(a.contributionBp))
              .slice(0, 6)
              .map((row) => (
                <tr key={row.id}>
                  <th scope="row">{row.name}</th>
                  <td>{privateAmount(bpText(row.changeBp))}</td>
                  <td>{privateAmount(pp(row.contributionBp))} Pp</td>
                </tr>
              ))}
          </tbody>
        </table>
      </section>
    </>
  );
}

const W = 760;
const H = 260;
const L = 52;
const R = 70;
const T = 20;
const B = 220;

export function IndexChart({
  data,
  label = 'Persönlicher Preisindex',
  referenceLabel = 'Verbraucherpreisindex',
  width = W,
  height = H,
}: {
  data: Pick<InflationReport, 'points' | 'referenceAvailable'>;
  label?: string;
  referenceLabel?: string;
  width?: number;
  height?: number;
}) {
  useAmountPrivacy();
  const points = data.points;
  const bottom = height === H ? B : height - 36;
  const values = points.flatMap((p) => [p.index, ...(p.reference === null ? [] : [p.reference])]);
  const lo = Math.min(...values, 100);
  const hi = Math.max(...values);
  const pad = Math.max(0.5, (hi - lo) * 0.15);
  const min = lo - pad;
  const max = hi + pad;
  const x = (i: number) => L + (i / (points.length - 1)) * (width - L - R);
  const y = (v: number) => bottom - ((v - min) / (max - min || 1)) * (bottom - T);
  const step = Math.ceil(points.length / 8);
  const ticks =
    REDESIGN_ENABLED && width < 480
      ? [...new Set([0, Math.round((points.length - 1) / 2), points.length - 1])].map((i) => ({
          x: x(i),
          label: monthShort(points[i]!.month),
        }))
      : points.flatMap((p, i) => (i % step === 0 ? [{ x: x(i), label: monthShort(p.month) }] : []));
  const grid = [0, 1, 2, 3].map((n) => {
    const v = min + ((max - min) * n) / 3;
    return { y: y(v), label: index1(v) };
  });
  const lastPoint = points[points.length - 1]!;
  const lastIndex = REDESIGN_ENABLED
    ? privateAmount(index1(lastPoint.index))
    : index1(lastPoint.index);
  return (
    <ScrollRegion label="Diagramm, bei Bedarf horizontal verschiebbar" className="sr-chart">
      <ChartSvg
        table={REDESIGN_ENABLED}
        width={width}
        height={height}
        label={`${label}, ${monthShort(points[0]!.month)} gleich 100, zuletzt ${lastIndex}.`}
        testId="inflation-chart"
        points={chartPoints(
          points.map((p) => p.month),
          x,
          [
            {
              name: label,
              values: points.map((p) => p.index),
              format: index1,
            },
            ...(data.referenceAvailable
              ? [
                  {
                    name: referenceLabel,
                    values: points.map((p) => p.reference),
                    color: 'var(--ink-3)',
                    format: index1,
                  },
                ]
              : []),
          ],
        )}
      >
        <Graticule x1={L} x2={width - R} lines={grid} />
        <AxisLine x1={L} x2={width - R} y={y(100)} dashed />
        {data.referenceAvailable && (
          <Line
            kind="previous"
            points={points.flatMap((p, i) =>
              p.reference === null ? [] : [[x(i), y(p.reference)] as const],
            )}
          />
        )}
        <Line kind="actual" points={points.map((p, i) => [x(i), y(p.index)] as const)} />
        <XTicks y={height - 18} ticks={ticks} />
        <text x={x(points.length - 1) + 8} y={y(lastPoint.index) + 4} className="svg-label-strong">
          {lastIndex}
        </text>
      </ChartSvg>
    </ScrollRegion>
  );
}

function MonthlyChart({ data }: { data: InflationReport }) {
  useAmountPrivacy();
  const rows = data.monthly;
  if (rows.length < 2) return null;
  const values = rows.flatMap((m) => [m.ownBp, ...(m.referenceBp === null ? [] : [m.referenceBp])]);
  const lo = Math.min(0, ...values);
  const hi = Math.max(...values);
  const pad = Math.max(50, (hi - lo) * 0.15);
  const min = lo - pad;
  const max = hi + pad;
  const x = (i: number) => L + (i / (rows.length - 1)) * (W - L - R);
  const y = (v: number) => B - ((v - min) / (max - min || 1)) * (B - T);
  const step = Math.ceil(rows.length / 8);
  const ticks = rows.flatMap((m, i) =>
    i % step === 0 ? [{ x: x(i), label: monthShort(m.month) }] : [],
  );
  const grid = [0, 1, 2, 3].map((n) => {
    const v = min + ((max - min) * n) / 3;
    return { y: y(v), label: bpText(Math.round(v)) };
  });
  const own = rows.map((m, i) => [x(i), y(m.ownBp)] as const);
  const reference = rows.flatMap((m, i) =>
    m.referenceBp === null ? [] : [[x(i), y(m.referenceBp)] as const],
  );
  return (
    <ScrollRegion label="Diagramm, bei Bedarf horizontal verschiebbar" className="sr-chart">
      <ChartSvg
        table={REDESIGN_ENABLED}
        width={W}
        height={H}
        label={`Veränderung zum Vorjahresmonat, eigener Warenkorb gegen Verbraucherpreisindex, von ${monthShort(rows[0]!.month)} bis ${monthShort(rows[rows.length - 1]!.month)}.`}
        testId="inflation-monthly-chart"
        points={chartPoints(
          rows.map((m) => m.month),
          x,
          [
            { name: 'Eigener Warenkorb', values: rows.map((m) => m.ownBp), format: chartPercent },
            ...(reference.length > 1
              ? [
                  {
                    name: 'Verbraucherpreisindex',
                    values: rows.map((m) => m.referenceBp),
                    color: 'var(--ink-3)',
                    format: chartPercent,
                  },
                ]
              : []),
          ],
        )}
      >
        <Graticule x1={L} x2={W - R} lines={grid} />
        <AxisLine x1={L} x2={W - R} y={y(0)} />
        {reference.length > 1 && <Line kind="previous" points={reference} />}
        <Line kind="actual" points={own} />
        <XTicks y={H - 18} ticks={ticks} />
      </ChartSvg>
    </ScrollRegion>
  );
}

function BasketYears({ data }: { data: InflationReport }) {
  return (
    <ReportTable
      caption="Monatsmittel, Preisänderung zum Vorjahr und Inflationsbeitrag je Warenkorbposition und Jahr"
      regionLabel="Warenkorb je Kalenderjahr"
      className="sr-table"
      data-testid="inflation-basket-yearly"
    >
      <thead>
        <tr>
          <th scope="col" rowSpan={2}>
            Kategorie / Vertrag
          </th>
          {data.years.map((y) => (
            <th scope="col" colSpan={3} key={y.year}>
              {y.year}
              {!y.throughMonth.endsWith('-12') && <small>bis {monthShort(y.throughMonth)}</small>}
              <small>Ø: beobachtete Monate im Kalenderjahr</small>
              <small>
                Beitrag: {monthShort(addMonths(y.throughMonth, -12))} bis{' '}
                {monthShort(y.throughMonth)}
              </small>
            </th>
          ))}
        </tr>
        <tr>
          {data.years.map((y) => (
            <Fragment key={y.year}>
              <th scope="col" className="n">
                Ø je Monat
              </th>
              <th scope="col" className="n">
                Preis zum Vorjahr
              </th>
              <th scope="col" className="n">
                Beitrag <Term term="Pp" />
              </th>
            </Fragment>
          ))}
        </tr>
      </thead>
      <tbody>
        {[...new Set(data.basket.map((b) => b.categoryId))].map((id) => (
          <BasketCategory key={id} id={id} data={data} yearly />
        ))}
      </tbody>
      <tfoot>
        <tr className="is-total">
          <th scope="row">Deine Teuerung</th>
          {data.years.map((y) => (
            <td key={y.year} colSpan={3} className="n">
              {yearPercent(y.ownChangeBp)}
            </td>
          ))}
        </tr>
        <tr>
          <th scope="row">
            <Term term="VPI" />
          </th>
          {data.years.map((y) => (
            <td key={y.year} colSpan={3} className="n">
              {yearPercent(y.referenceChangeBp)}
            </td>
          ))}
        </tr>
      </tfoot>
    </ReportTable>
  );
}

const basketPrice = (b: InflationReport['basket'][number], value: number) =>
  b.source === 'cpi' ? index1(value / 100) : eur(value);
const basketMeasurement = (b: InflationReport['basket'][number]) =>
  b.source === 'cpi'
    ? `Kategorieproxy · VPI-Teilindex ${b.coicopLabel ?? ''}, mit deinem Gewicht`
    : b.source === 'trailing'
      ? 'Durchschnittsausgabe · gleitendes 12-Monats-Mittel, enthält Verbrauch und Nachzahlungen'
      : b.source === 'bookings'
        ? 'Preis · aus Buchungen abgeleitet, ohne Mengenprüfung'
        : 'Preis · gespeichert';
const basketPeriod = (b: InflationReport['basket'][number], month: string) =>
  b.source === 'trailing'
    ? `${monthShort(addMonths(month, -11))} bis ${monthShort(month)}`
    : monthShort(month);

function BasketCategory({
  id,
  data,
  yearly = false,
}: {
  id: string;
  data: InflationReport;
  yearly?: boolean;
}) {
  const rows = data.basket.filter((b) => b.categoryId === id);
  return (
    <>
      {rows.map((b, i) => (
        <tr key={b.id}>
          <th scope="row">
            {i === 0 && <small>{b.categoryName}</small>}
            {yearly && <small>{basketMeasurement(b)}</small>}
            <details>
              <summary>
                {b.name}
                {b.successors.length ? ` → ${b.successors.join(' → ')}` : ''}
              </summary>
              <ul>
                {b.history.map((p) => (
                  <li key={p.month}>
                    {monthShort(p.month)} · {basketPrice(b, p.cents)}
                  </li>
                ))}
              </ul>
            </details>
          </th>
          {yearly ? (
            b.years.map((y) => (
              <Fragment key={y.year}>
                <td className="n">
                  {y.averageCents === null ? '–' : basketPrice(b, y.averageCents)}
                </td>
                <td className="n">{yearPercent(y.changeBp)}</td>
                <td className="n" data-year={y.year} data-contribution>
                  {y.contributionBp === null ? '–' : pp(y.contributionBp)}
                </td>
              </Fragment>
            ))
          ) : (
            <>
              <td>{basketMeasurement(b)}</td>
              <td>{bpText(b.shareBp)}</td>
              <td>
                {basketPrice(b, b.baseCents)}
                <small>{basketPeriod(b, b.history[0]!.month)}</small>
              </td>
              <td>
                {basketPrice(b, b.nowCents)}
                <small>{basketPeriod(b, b.history.at(-1)!.month)}</small>
              </td>
              <td>{bpText(b.changeBp)}</td>
              <td>{pp(b.contributionBp)}</td>
            </>
          )}
        </tr>
      ))}
    </>
  );
}
const DEFINITIONS = {
  Pp: 'Prozentpunkte – Differenz zweier Prozentwerte, z. B. 5,7 % − 3,2 % = 2,5 Pp',
  VPI: 'Verbraucherpreisindex – Preisentwicklung eines allgemeinen Warenkorbs von Statistik Austria.',
  Index:
    'Preisindex – die Preisentwicklung relativ zum ersten Monat mit Daten; dort ist der Wert 100.',
};
function Term({ term }: { term: keyof typeof DEFINITIONS }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <span
      className="sr-term"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-describedby={open ? id : undefined}
        aria-expanded={open}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
        }}
      >
        {term}
      </button>
      <span role="tooltip" id={id} hidden={!open}>
        {DEFINITIONS[term]}
      </span>
    </span>
  );
}
