import { useState } from 'react';
import { Amount, Button, SectionNumber, WideDialog, useAmountPrivacy } from '@budget/ui';
import { cents } from '@budget/domain';
import type { ContractsReport } from '@budget/db';
import { eur, longDay } from '../ledger/format';
import { AppLink } from '../shell/app-link';
import { monthShort } from './spending-shared';
import { ReportTable } from './report-table';

type Figures = ContractsReport['comparison']['total'];
const labels = {
  planned: 'Erfasst',
  actual: 'Ø bezahlt',
  difference: 'Unterschied',
  paid: 'Bezahlt im Zeitraum',
};
type Metric = keyof typeof labels;
function Money({ value, delta = false }: { value: number; delta?: boolean }) {
  return <Amount cents={cents(value)} tone={delta ? 'delta' : 'neutral'} />;
}

export function ContractsActual({ data }: { data: ContractsReport }) {
  const hidden = useAmountPrivacy();
  const [selected, select] = useState<{ name: string; row: Figures; metric: Metric } | null>(null);
  const { months, year, threeMonthPaid, missing, total, rows, candidates, unclear } =
    data.comparison;
  function figure(name: string, row: Figures, metric: Metric) {
    const value = row[metric];
    return value === null ? (
      '—'
    ) : (
      <Button
        variant="ghost"
        aria-label={`${name} · ${labels[metric]} ${hidden ? '••• €' : eur(value, { sign: metric === 'difference' })}`}
        onClick={() => select({ name, row, metric })}
      >
        <Money value={value} delta={metric === 'difference'} />
      </Button>
    );
  }
  function line(name: string, row: Figures, reason?: string, unmatched?: Figures) {
    return (
      <tr key={row.ids.join(':')}>
        <th scope="row">
          {name}
          {unmatched && (
            <small>
              {row.months} Monate · {monthShort(year.at(-row.months)!)} bis {monthShort(year[11]!)}
            </small>
          )}
          {unmatched && unmatched.bookings.length > 0 && (
            <small>
              Nicht eindeutig zugeordnet{' '}
              {figure(name + ' · Nicht eindeutig zugeordnet', unmatched, 'paid')}
            </small>
          )}
          {reason && <small>{reason}</small>}
        </th>
        {(['planned', 'actual', 'difference'] as const).map((metric) => (
          <td className="n" key={metric}>
            {metric === 'actual' && row.actual === null
              ? 'nicht ermittelbar'
              : figure(name, row, metric)}
          </td>
        ))}
      </tr>
    );
  }
  const sum = 'Alle Verträge';
  const max = Math.max(1, total.planned ?? 0, total.actual ?? 0);
  const first = rows.find((r) => r.difference !== null);
  return (
    <>
      <section className="sr-card sr-wide" aria-labelledby="co-actual">
        <div className="tbd-head">
          <SectionNumber />
          <h2 id="co-actual">Erfasst und bezahlt je Monat</h2>
        </div>
        {!rows.length && <p>Ohne erfasste Verträge ist kein Vergleich möglich.</p>}
        {rows.length > 0 && (
          <>
            <p>
              {total.difference !== null ? (
                <>
                  Im Monat hast du im Schnitt {figure(sum, total, 'actual')} bezahlt und{' '}
                  {figure(sum, total, 'planned')} erfasst.
                </>
              ) : first ? (
                <>
                  Die größte messbare Abweichung hat {first.name} mit{' '}
                  {figure(first.name, first, 'difference')} im Monat.
                </>
              ) : (
                'Für den Vergleich fehlen Angaben.'
              )}
            </p>
            <p className="sr-note">
              Der laufende Monat bleibt außen vor. Alle Zahlungen an denselben Empfänger in den
              Vertragskategorien zählen gemeinsam, auch Zusatzkäufe und Aufstockungen. Gutschriften
              werden abgezogen.
            </p>
            {missing.length > 0 && (
              <p role="status">
                Keine Buchungsdaten für {missing.map((m) => monthShort(m)).join(', ')}.
              </p>
            )}
            {data.unconvertedCount > 0 && <p>Ohne Wechselkurs fehlt der erfasste Eurobetrag.</p>}
            {total.actual !== null && total.planned !== null && !hidden && (
              <div role="group" aria-label="Monatsbeträge im Vergleich">
                {(['planned', 'actual'] as const).map((metric) => (
                  <div key={metric} className="r11-bullet">
                    <span>{labels[metric]}</span>
                    <span className="r11-bullet-track" aria-hidden="true">
                      <i style={{ width: `${(100 * Math.max(0, total[metric]!)) / max}%` }} />
                    </span>
                    {figure(sum, total, metric)}
                  </div>
                ))}
              </div>
            )}
            <ReportTable
              className="sr-table"
              caption="Monatsbeträge nach absoluter Abweichung"
              regionLabel="Vertragsvergleich, bei Bedarf horizontal verschiebbar"
            >
              <thead>
                <tr>
                  <th scope="col">Vertrag</th>
                  {(['planned', 'actual', 'difference'] as const).map((metric) => (
                    <th key={metric} className="n" scope="col">
                      {labels[metric]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) =>
                  line(
                    r.name,
                    r,
                    !r.linked
                      ? 'Empfänger oder Kategorie fehlt'
                      : r.planned === null
                        ? 'Kurs fehlt'
                        : undefined,
                    r.unclear,
                  ),
                )}
              </tbody>
              <tfoot>{line(sum, total)}</tfoot>
            </ReportTable>
          </>
        )}
        {unclear.bookings.length > 0 && (
          <p>
            Nicht eindeutig zugeordnet · {monthShort(months[0]!)} bis {monthShort(months[2]!)}{' '}
            {figure('Nicht eindeutig zugeordnet', unclear, 'paid')}
          </p>
        )}
      </section>
      <section className="sr-card sr-wide" aria-labelledby="co-candidates">
        <div className="tbd-head">
          <SectionNumber />
          <h2 id="co-candidates">Regelmäßig bezahlt, aber nicht erfasst</h2>
        </div>
        <p className="sr-note">
          Wir zeigen Empfänger ohne Vertrag mit genau einer Zahlung in jedem der letzten drei
          abgeschlossenen Monate in derselben fixen oder periodischen Kategorie. So bleiben laufende
          Einkäufe in variablen Kategorien außen vor.
        </p>
        {candidates.length === 0 ? (
          <p>Keine passenden Zahlungen gefunden.</p>
        ) : (
          candidates.map((r) => (
            <p key={r.id}>
              {r.name} · im Monat {figure(r.name ?? 'Unbekannt', r, 'actual')}
            </p>
          ))
        )}
        <AppLink className="r11-source-link" to="/plan/erwartet">
          Wiederkehrende Zahlungen pflegen
        </AppLink>
      </section>
      <WideDialog
        open={selected !== null}
        onClose={() => select(null)}
        title={selected ? `${selected.name} · ${labels[selected.metric]}` : 'Buchungen'}
        focusableBody
      >
        {selected && (
          <>
            {data.items
              .filter((i) => selected.row.ids.includes(i.id))
              .map((i) => (
                <p key={i.id}>
                  {i.name} · erfasst je Monat{' '}
                  {i.monthlyCents === null ? 'Kurs fehlt' : <Money value={i.monthlyCents} />}
                </p>
              ))}
            {selected.row === total && data.periodicAnnualCents > 0 && (
              <p>
                Fixe Monatsbeträge plus ein Zwölftel der jährlichen periodischen Kosten ·{' '}
                <Money value={data.fixedMonthlyCents} /> +{' '}
                <Money value={data.periodicAnnualCents} /> ÷ 12
              </p>
            )}
            {selected.row.bookings.length === 0 ? (
              <p>Keine zugeordneten Zahlungen im Zeitraum.</p>
            ) : (
              <ReportTable
                caption="Gebuchte Anteile in Euro"
                regionLabel="Zugeordnete Buchungen"
                className="sr-table"
              >
                <thead>
                  <tr>
                    <th scope="col">Buchung</th>
                    <th className="n" scope="col">
                      Anteil
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {selected.row.bookings.map((b, i) => (
                    <tr key={`${b.bookingId}:${i}`}>
                      <th scope="row">
                        <AppLink to="/konten/buchungen" search={{ buchung: b.bookingId }}>
                          {longDay(b.date)} · {b.payeeName ?? 'Ohne Empfänger'}
                        </AppLink>
                      </th>
                      <td className="n">
                        <Money value={b.amountCents} />
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row">Bezahlt im Zeitraum</th>
                    <td className="n">
                      <Money value={selected.row.paid} />
                    </td>
                  </tr>
                </tfoot>
              </ReportTable>
            )}
            {selected.row.actual !== null && selected.metric !== 'paid' && (
              <p>
                Monatsschnitt ·{' '}
                {selected.row === total &&
                total.months === 12 &&
                rows.some((r) => r.months === 3) ? (
                  <>
                    <Money value={threeMonthPaid} /> ÷ 3 +{' '}
                    <Money value={total.paid - threeMonthPaid} /> ÷ 12
                  </>
                ) : (
                  <>
                    <Money value={selected.row.paid} /> ÷ {selected.row.months}
                  </>
                )}{' '}
                = <Money value={selected.row.actual} />
              </p>
            )}
            {selected.row.planned !== null && (
              <p>
                Erfasst je Monat · <Money value={selected.row.planned} />
              </p>
            )}
            {selected.row.difference !== null && (
              <p>
                Unterschied · <Money value={selected.row.actual!} /> −{' '}
                <Money value={selected.row.planned!} /> ={' '}
                <Money value={selected.row.difference} delta />
              </p>
            )}
          </>
        )}
      </WideDialog>
    </>
  );
}
