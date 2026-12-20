import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import {
  Button,
  DetailPanel,
  SectionNumber,
  maskMoneyText,
  privateAmount,
  useAmountPrivacy,
} from '@budget/ui';
import type { RaiseLine, raiseSplit } from '@budget/domain';
import { request } from '../api/http';
import { eur, longDay } from '../ledger/format';
import { LEDGER_KEY } from '../ledger/queries';
import { AppLink } from '../shell/app-link';
import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import { monthShortYear } from './overview-format';
import { ReportTable } from './report-table';
import { ReportQuery } from './spending-shared';
import './compare-report.css';

type Result = ReturnType<typeof raiseSplit>;
const percent = new Intl.NumberFormat('de-AT', { style: 'percent', maximumFractionDigits: 1 });

export function CompareRaise() {
  const query = useQuery({
    queryKey: [...LEDGER_KEY, 'overview-raise'],
    retry: false,
    queryFn: () => request<Result>('GET', '/api/overview/compare/raise'),
  });
  return (
    <section
      className={REDESIGN_ENABLED ? 'sr-card sr-wide compare-report' : 'card ov-card'}
      aria-labelledby="raise-title"
    >
      <div className="tbd-head">
        <SectionNumber />
        <h2 id="raise-title">Wohin ging die Gehaltserhöhung?</h2>
      </div>
      <ReportQuery query={query} what="Einkommensvergleich">
        {(data) => <RaiseAnswer data={data} />}
      </ReportQuery>
    </section>
  );
}

export function RaiseAnswer({ data }: { data: Result }) {
  useAmountPrivacy();
  const [selected, setSelected] = useState<RaiseLine | null>(null);
  const { income, parts, previous, current, missing } = data;
  const gaps = missing.length > 0 && (
    <p>
      Monate ohne Buchungen und ihre Vergleichsmonate entfallen. Es fehlen{' '}
      {missing.map(monthShortYear).join(', ')}.
    </p>
  );
  if (!current.length)
    return (
      <>
        <p role="status">Für den Jahresvergleich fehlen abgeschlossene Monatspaare.</p>
        {gaps}
      </>
    );
  const amount = (row: RaiseLine, showShare = false) => {
    const share =
      showShare && 'share' in row && typeof row.share === 'number'
        ? ' · ' + privateAmount(percent.format(row.share))
        : '';
    const label = eur(row.deltaCents, { sign: true }) + share;
    return (
      <Button
        variant="ghost"
        onClick={() => setSelected(row)}
        aria-label={maskMoneyText(row.name) + ' · ' + label + ' · Buchungen'}
      >
        {label}
      </Button>
    );
  };
  const max = Math.max(1, ...parts.map((p) => Math.abs(p.deltaCents)));
  const period = (months: string[]) =>
    months.length === 12
      ? monthShortYear(months[0]!) + ' bis ' + monthShortYear(months.at(-1)!)
      : months.map(monthShortYear).join(', ');
  return (
    <>
      <p>
        {income.deltaCents === 0
          ? 'Das Haushaltseinkommen blieb gleich'
          : income.deltaCents > 0
            ? 'Das Haushaltseinkommen stieg'
            : 'Das Haushaltseinkommen sank'}{' '}
        ({amount(income)}), die Veränderung beim Konsum betrug {amount(parts[0]!)}.
      </p>
      <p>
        Jahresvergleich der abgeschlossenen Monate · {period(current)} gegenüber {period(previous)}.
        Der laufende Monat bleibt außen vor.
      </p>
      {gaps}
      <ul className="dv" aria-label="Aufteilung der Einkommensänderung">
        {parts.map((row) => (
          <li key={row.id}>
            <span className="dv-name">{row.name}</span>
            <div className="chart-interactive" aria-hidden="true">
              <div className="dv-track">
                <i
                  className={row.deltaCents < 0 ? 'is-less' : 'is-more'}
                  style={{ width: (Math.abs(row.deltaCents) / max) * 50 + '%' }}
                />
              </div>
            </div>
            <span className="dv-val">{amount(row, true)}</span>
          </li>
        ))}
      </ul>
      <p>
        Der Tilgungsplan teilt die Kreditrate auf. Zinsen und Gebühren zählen zum Konsum. Raten ohne
        eindeutige Aufteilung stehen unter „nicht zugeordnet“. Anlage zeigt Einzahlungen abzüglich
        Entnahmen, ohne Kursgewinne. Kontostand vergleicht den Nettozufluss auf Budgetkonten.
        Sonstige Bewegungen stehen mit Gegenzeichen unter „nicht zugeordnet“.
      </p>
      <p>
        Hier zählen tatsächliche Buchungen ohne Beiträge von Kontakten, auch wenn kein Kontakt
        verknüpft ist. R11 vergleicht Wachstumsraten mit anteiligen Sonderzahlungen, R19 die
        geplanten Zuweisungen für Zukunft.
      </p>
      <ReportTable caption="Größte Veränderungen im Konsum" regionLabel="Konsum nach Veränderung">
        <thead>
          <tr>
            <th scope="col">Kategorie</th>
            <th scope="col">Veränderung</th>
          </tr>
        </thead>
        {(
          [
            ['Größte Anstiege', data.increases],
            ['Größte Rückgänge', data.decreases],
          ] as const
        ).map(([title, rows]) => (
          <tbody key={title}>
            <tr>
              <th colSpan={2} scope="rowgroup">
                {title}
              </th>
            </tr>
            {rows.length ? (
              rows.map((row) => (
                <tr key={row.id}>
                  <th scope="row">{maskMoneyText(row.name)}</th>
                  <td>{amount(row)}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={2}>Keine Kategorien</td>
              </tr>
            )}
          </tbody>
        ))}
      </ReportTable>
      {selected && (
        <DetailPanel
          open
          title={'Buchungen · ' + maskMoneyText(selected.name)}
          onClose={() => setSelected(null)}
          focusableBody
        >
          <p>
            Veränderung {eur(selected.deltaCents, { sign: true })}. Buchungen aus dem Vorjahr zählen
            mit umgekehrtem Vorzeichen.
          </p>
          {selected.sources.length ? (
            <ul>
              {selected.sources.map((s, i) => (
                <li key={s.bookingId + ':' + i}>
                  <AppLink
                    className="report-source-link"
                    to="/konten/buchungen"
                    search={{ buchung: s.bookingId, von: s.date, bis: s.date }}
                  >
                    {s.previous ? 'Vorher' : 'Jetzt'} · {longDay(s.date)} ·{' '}
                    {eur(s.amountCents, { sign: true })}
                  </AppLink>
                </li>
              ))}
            </ul>
          ) : (
            <p>Keine Buchungen in beiden Zeiträumen.</p>
          )}
        </DetailPanel>
      )}
    </>
  );
}
