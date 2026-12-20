import { addMonths, type CreepingCosts } from '@budget/domain';
import {
  Button,
  maskMoneyText,
  privateAmount,
  SectionNumber,
  useAmountPrivacy,
  WideDialog,
} from '@budget/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { request } from '../api/http';
import { eur, longDay } from '../ledger/format';
import { LEDGER_KEY } from '../ledger/queries';
import { AppLink } from '../shell/app-link';
import { ReportTable } from './report-table';
import { bpText, monthLong, monthShort, ReportQuery } from './spending-shared';

type Comparison = CreepingCosts['year'];
type Figure = NonNullable<Comparison['income']>;
const signed = (amount: number) => eur(amount, { sign: true });
const noteNames = {
  uncategorized: 'Ausgaben ohne Kategorie',
  unclassified: 'Nicht zugeordnete Eingänge',
  refund: 'Erstattungen ohne Kategorie',
};
const payeeName = (name: string | null) => maskMoneyText(name ?? 'Ohne Empfänger');

export function CreepingCostsSection() {
  useAmountPrivacy();
  const query = useQuery({
    queryKey: [...LEDGER_KEY, 'spending-analysis', 'creeping-costs'],
    queryFn: () => request<CreepingCosts>('GET', '/api/reports/spending/analysis/creeping-costs'),
    retry: false,
  });
  return (
    <section className="sr-card sr-wide" aria-labelledby="sa-creeping">
      <div className="sr-head">
        <SectionNumber />
        <h2 id="sa-creeping">Schleichende Kosten</h2>
      </div>
      <ReportQuery query={query} what="Schleichende Kosten">
        {(data) => (
          <>
            {data.recent.missing.length ? (
              <p role="status">
                Für den Jahresvergleich und „Zieht gerade an“ fehlen Buchungsdaten für{' '}
                {missingPeriods(data.year.missing)}.
              </p>
            ) : (
              <>
                <ComparisonView data={data.year} recent={false} />
                <h3>Zieht gerade an</h3>
                <ComparisonView data={data.recent} recent />
              </>
            )}
            <p className="sr-note">
              Der laufende Monat {monthLong(data.currentMonth)} bleibt außer Betracht. Beide
              Vergleiche sind unabhängig vom gewählten Zeitraum.
            </p>
          </>
        )}
      </ReportQuery>
    </section>
  );
}

function missingPeriods(months: string[]) {
  const ranges: { from: string; to: string }[] = [];
  for (const month of months) {
    const last = ranges.at(-1);
    if (last && addMonths(last.to, 1) === month) last.to = month;
    else ranges.push({ from: month, to: month });
  }
  return ranges
    .map(({ from, to }) =>
      from === to ? monthShort(from) : monthShort(from) + ' bis ' + monthShort(to),
    )
    .join(', ');
}

function ComparisonView({ data, recent }: { data: Comparison; recent: boolean }) {
  const [opened, setOpened] = useState<{ name: string; figure: Figure } | null>(null);
  const { income, rows, missing, from, start, end } = data;
  if (!income)
    return (
      <p role="status">
        Kein Vergleich möglich. Buchungsdaten fehlen für {missingPeriods(missing)}.
      </p>
    );
  const faster = rows.filter((row) => row.faster).map((row) => maskMoneyText(row.name));
  const title = recent ? 'Monatsschnitt' : 'Jahresvergleich';
  const period = `${monthShort(start)} – ${monthShort(end)} gegenüber ${monthShort(from)} – ${monthShort(addMonths(start, -1))}`;
  const max = rows[0]?.changeCents ?? 1;
  const figures = [
    { ...income, name: 'Haushaltseinkommen' },
    ...rows,
    ...data.notes.map((note) => ({ ...note, name: noteNames[note.kind] })),
  ];
  return (
    <>
      <p>
        <strong>
          {!rows.length
            ? 'Keine Kategorie erreicht die Mindeststeigerung.'
            : income.changeBp === null
              ? 'Für den Vergleich fehlt ein positives früheres Haushaltseinkommen.'
              : faster.length
                ? `Diese Ausgaben wachsen schneller als das Haushaltseinkommen – ${faster.join(', ')}.`
                : 'Keine Kategorie mit positiver Vergleichsbasis wächst schneller als das Haushaltseinkommen.'}
        </strong>
      </p>
      <p className="sr-range">
        {title} · {period}.{' '}
        {recent
          ? 'Drei Monate gegen die zwölf davor, ohne periodische Zahlungen. Ab 10 € mehr pro Monat.'
          : 'Zwölf Monate gegen die zwölf davor, ab 120 € mehr im Jahr.'}
      </p>
      {rows.length > 0 && (
        <div role="group" aria-label={`Anstieg in Euro · ${title}`}>
          {rows.map((row) => (
            <button
              key={row.id}
              type="button"
              className="sa-group-name sa-cost-bar"
              onClick={() => setOpened({ name: maskMoneyText(row.name), figure: row })}
            >
              <span>{maskMoneyText(row.name)}</span>
              <span className="sa-track" aria-hidden="true">
                <i style={{ left: 0, width: `${(row.changeCents / max) * 100}%` }} />
              </span>
              <strong>{signed(row.changeCents)}</strong>
            </button>
          ))}
        </div>
      )}
      <ReportTable
        className="sa-cost-table"
        caption={period}
        regionLabel={`Veränderungen · ${title}`}
      >
        <thead>
          <tr>
            <th scope="col">Position</th>
            <th scope="col">{recent ? 'Pro Monat' : 'Pro Jahr'}</th>
            <th scope="col">%</th>
          </tr>
        </thead>
        <tbody>
          {figures.map((figure, i) => {
            const name = maskMoneyText(figure.name);
            const open = () => setOpened({ name, figure });
            const percent =
              i > 0 && i <= rows.length && figure.isNew
                ? 'neu'
                : privateAmount(bpText(figure.changeBp, { sign: true }));
            return (
              <tr key={i}>
                <th scope="row">{name}</th>
                <td className="n">
                  <button
                    className="sa-amount"
                    type="button"
                    onClick={open}
                    aria-label={`${name} · ${signed(figure.changeCents)} · Buchungen`}
                  >
                    {signed(figure.changeCents)}
                  </button>
                </td>
                <td className="n">
                  <button
                    className="sa-amount"
                    type="button"
                    onClick={open}
                    aria-label={`${name} · ${percent} · Buchungen`}
                  >
                    {percent}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </ReportTable>
      <p className="sr-note">
        Beträge und Prozentwerte öffnen die Aufteilung nach Empfänger und Buchung.
      </p>
      {opened && (
        <CostDialog {...opened} period={period} recent={recent} onClose={() => setOpened(null)} />
      )}
    </>
  );
}

function CostDialog({
  name,
  figure,
  period,
  recent,
  onClose,
}: {
  name: string;
  figure: Figure;
  period: string;
  recent: boolean;
  onClose: () => void;
}) {
  const [scope, setScope] = useState<'changeCents' | 'before' | 'after'>('changeCents');
  const payees = figure.payees
    .map((p) => ({
      ...p,
      bookings: p.bookings.filter(
        (b) => scope === 'changeCents' || b.prior === (scope === 'before'),
      ),
    }))
    .filter((p) => p.bookings.length);
  return (
    <WideDialog open title={name} onClose={onClose}>
      <p>{period}</p>
      <p>
        {recent
          ? 'Monatsschnitt aus drei Monaten abzüglich des Schnitts der zwölf Monate davor. Rundungsreste sind auf die Buchungen verteilt.'
          : 'Die Buchungen des Vorjahres zählen mit umgekehrtem Vorzeichen.'}
      </p>
      <div className="sa-cost-scopes" role="group" aria-label="Buchungen auswählen">
        <Button
          variant={scope === 'before' ? 'primary' : 'secondary'}
          aria-pressed={scope === 'before'}
          onClick={() => setScope('before')}
        >
          Vorher {eur(figure.before)}
          {recent ? ' ÷ 12' : ''}
        </Button>
        <Button
          variant={scope === 'after' ? 'primary' : 'secondary'}
          aria-pressed={scope === 'after'}
          onClick={() => setScope('after')}
        >
          Jetzt {eur(figure.after)}
          {recent ? ' ÷ 3' : ''}
        </Button>
        <Button
          variant={scope === 'changeCents' ? 'primary' : 'secondary'}
          aria-pressed={scope === 'changeCents'}
          onClick={() => setScope('changeCents')}
        >
          Änderung {signed(figure.changeCents)}
        </Button>
      </div>
      {!payees.length && <p>Keine Buchungen vorhanden.</p>}
      {payees.map((p, i) => (
        <details key={scope + i} open={payees.length === 1}>
          <summary className="sa-cost-payee">
            {payeeName(p.name)} · {signed(p[scope])}
          </summary>
          <ReportTable caption={payeeName(p.name)} regionLabel={`Buchungen · ${payeeName(p.name)}`}>
            <thead>
              <tr>
                <th scope="col">Datum</th>
                <th scope="col">Buchungsanteil</th>
                {scope === 'changeCents' && <th scope="col">Beitrag zur Änderung</th>}
              </tr>
            </thead>
            <tbody>
              {p.bookings.map((b, j) => (
                <tr key={j}>
                  {[
                    longDay(b.date),
                    eur(b.amountCents),
                    ...(scope === 'changeCents' ? [signed(b.contribution)] : []),
                  ].map((value, k) => (
                    <td key={k}>
                      <AppLink
                        className="sa-explorer-link"
                        to="/konten/buchungen"
                        search={{ buchung: b.bookingId }}
                      >
                        {value}
                      </AppLink>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </ReportTable>
        </details>
      ))}
    </WideDialog>
  );
}
