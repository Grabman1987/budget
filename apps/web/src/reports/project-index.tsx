import { ChartValue, maskMoneyText, SectionNumber, useAmountPrivacy } from '@budget/ui';
import { useId } from 'react';
import { eur, longDay } from '../ledger/format';
import { AppLink } from '../shell/app-link';
import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import type { ProjectsData } from './payroll-projects-api';
import { ReportTable } from './report-table';

type Investment = NonNullable<ProjectsData['projects'][number]['investment']>;
type Comparison = NonNullable<Investment['comparison']>;
type Metric = Comparison['paid'];
const hints = {
  benchmark: 'Kein Index-ETF hinterlegt.',
  quotes: 'Für den Index-ETF fehlt ein EUR-Kurs am Buchungstag oder heute.',
  basis: 'Der Einstand ist nicht vollständig belegt.',
  value: 'Der heutige Wert fehlt.',
  assignment: 'Die Buchungen des Anlagekontos sind nicht eindeutig zugeordnet.',
};

const terms = {
  value: 'Heutiger Wert',
  capital: 'Kapitalbewegung',
  income: 'Einnahmen',
  cost: 'Kosten',
  index: 'Abzug des Indexergebnisses',
};
function Contributions({ metric, label, id }: { metric: Metric; label: string; id: string }) {
  return (
    <details id={id}>
      <summary aria-label={label + ' · ' + eur(metric.cents) + ' · Buchungen'}>
        {eur(metric.cents, { sign: true })}
      </summary>
      {!metric.parts.length && <p>Keine Buchungen.</p>}
      <ul>
        {metric.parts.map((part, i) => (
          <li key={i}>
            {part.term && <span>{terms[part.term]} · </span>}
            {part.sources.map((source) => (
              <span key={source.bookingId}>
                <AppLink to="/konten/buchungen" search={{ buchung: source.bookingId }}>
                  {longDay(source.date)}
                </AppLink>{' '}
              </span>
            ))}
            <strong>{eur(part.cents, { sign: true })}</strong>
          </li>
        ))}
      </ul>
      {metric.parts.length > 0 && <strong>Summe {eur(metric.cents, { sign: true })}</strong>}
    </details>
  );
}

export function ProjectIndex({
  investment,
  name,
  today,
}: {
  investment: Investment;
  name: string;
  today: string;
}) {
  const hidden = useAmountPrivacy();
  const prefix = useId();
  const data = investment.comparison;
  const title = maskMoneyText(name) + ' · Anlagevergleich';
  if (!data)
    return (
      <section className="mr-card mr-wide">
        <h2>{title}</h2>
        <p>Kein Vergleich in Fremdwährung möglich.</p>
      </section>
    );
  const rows: [string, Metric | null][] = [
    ['Eingezahltes Kapital', data.paid],
    ['Auszahlungen', data.withdrawn],
    ['Heutiger Wert', data.current],
    ['Einnahmen außerhalb des Anlagekontos', data.income],
    ['Nebenkosten inkl. Gebühren', data.expenses],
    ['Realisiert im Anlagekonto', data.realized],
    ['Offen', data.open],
    ['Projekt nach Kosten', data.result],
    ['Index-ETF', data.index],
    ['Unterschied', data.difference],
  ];
  const bars = rows.slice(-3, -1);
  const max = Math.max(1, ...bars.map(([, metric]) => Math.abs(metric?.cents ?? 0)));
  const reveal = (label: string) => {
    const details = document.getElementById(prefix + rows.findIndex(([title]) => title === label));
    if (details instanceof HTMLDetailsElement) {
      details.open = true;
      details.querySelector('summary')?.focus();
    }
  };
  return (
    <section className="mr-card mr-wide">
      <div className="tbd-head">
        <SectionNumber />
        <h2>{title}</h2>
      </div>
      {data.difference ? (
        <p>
          Nach allen Kosten beträgt der Unterschied zum Index-ETF{' '}
          <button type="button" className="table-cell-open" onClick={() => reveal('Unterschied')}>
            {eur(data.difference.cents, { sign: true })}
          </button>
          .
        </p>
      ) : (
        <p>Kein Vergleich möglich. {data.gaps.map((gap) => hints[gap]).join(' ')}</p>
      )}
      <p className="vnote">
        Seit Beginn bis {longDay(today)} · einschließlich des laufenden Monats.{' '}
        {investment.name && maskMoneyText(investment.name)}
      </p>
      {REDESIGN_ENABLED && !hidden && data.difference && (
        <ul className="r8-project-bars" aria-label="Projekt und Index-ETF">
          {bars.map(
            ([label, metric]) =>
              metric && (
                <li key={label}>
                  <span>{label}</span>
                  <ChartValue
                    label={label}
                    date={today}
                    series={[{ name: label, value: eur(metric.cents) }]}
                  >
                    <span className="r8-project-track">
                      <i
                        style={{
                          width: (Math.abs(metric.cents) / max) * 50 + '%',
                          left: metric.cents < 0 ? undefined : '50%',
                          right: metric.cents < 0 ? '50%' : undefined,
                        }}
                      />
                    </span>
                  </ChartValue>
                  <strong>
                    <button type="button" className="table-cell-open" onClick={() => reveal(label)}>
                      {eur(metric.cents, { sign: true })}
                    </button>
                  </strong>
                </li>
              ),
          )}
        </ul>
      )}
      <ReportTable caption={title} regionLabel={title}>
        <thead>
          <tr>
            <th scope="col">Kennzahl</th>
            <th scope="col">Betrag und Buchungen</th>
          </tr>
        </thead>
        <tbody>
          {[
            ...rows,
            ...data.unassigned.map((part): [string, Metric] => [
              'Nicht zugeordnet',
              { parts: [part], cents: part.cents },
            ]),
          ].map(([label, metric], i) => (
            <tr key={i}>
              <th scope="row">{label}</th>
              <td>
                {metric ? <Contributions metric={metric} label={label} id={prefix + i} /> : '–'}
              </td>
            </tr>
          ))}
        </tbody>
      </ReportTable>
      <p className="vnote">
        Für den Index gelten dieselben Ein- und Auszahlungen an denselben Tagen. Gebühren im
        Kontowert zählen nur einmal. Die Buchungen zeigen die Beiträge zur jeweiligen Kennzahl.
      </p>
    </section>
  );
}
