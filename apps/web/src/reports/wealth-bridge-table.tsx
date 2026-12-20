import { useState, type ReactNode } from 'react';
import { Amount, WideDialog } from '@budget/ui';
import { cents, type BridgeSource } from '@budget/domain';
import type { AssetsDebtsBridge } from '@budget/db';
import { AppLink } from '../shell/app-link';
import { longDay } from '../ledger/format';
import { ReportTable } from './report-table';
import { WealthChangeAnswer } from './year-wealth-change';

const labels = {
  start: 'Anfangsstand',
  saved: 'Erspartes',
  market: 'Marktergebnis',
  capital: 'Kapitalerträge',
  corrections: 'Korrekturen',
  difference: 'Differenz',
  end: 'Endstand',
  delta: 'Veränderung',
  loans: 'Langfristige Kredite',
  short: 'Kurzfristige Schulden',
  assets: 'Vermögenswerte',
};
type Key = keyof typeof labels;
const kinds: Record<BridgeSource['kind'], string> = {
  saved: 'Haushalt',
  capital: 'Kapitalertrag',
  manual: 'Manuelle Korrektur',
  reconciliation: 'Kontoabgleich',
  transfer: 'Umbuchung',
  booking: 'Buchung',
  valuation: 'Bewertungsdifferenz',
  opening: 'Eröffnungssaldo',
  trade: 'Wertpapiergeschäft',
  flow: 'Externer Anlagefluss',
  difference: 'Nicht zugeordnete Differenz',
  start: 'Anfangsstand',
  end: 'Endstand',
};

export function BridgeTable({
  bridge,
  children,
}: {
  bridge: AssetsDebtsBridge;
  children: ReactNode;
}) {
  const { rows } = bridge;
  const estimate = bridge.estimated && <p className="vnote">Bewertung teilweise geschätzt.</p>;
  const [selected, select] = useState<Key | null>(null);
  const amount = (key: Key) => (
    <button
      type="button"
      className="rf-month-btn"
      aria-haspopup="dialog"
      onClick={() => select(key)}
    >
      <span className="sr-only">{labels[key]} · </span>
      <Amount
        cents={cents(rows[key].cents)}
        tone={key === 'start' || key === 'end' ? 'auto' : 'delta'}
      />
    </button>
  );
  const group = (title: string, keys: Key[]) => (
    <tbody>
      <tr className="rf-grp">
        <th scope="rowgroup" colSpan={2}>
          {title}
        </th>
      </tr>
      {keys.map((key) => (
        <tr key={key} className={key === 'delta' || key === 'end' ? 'is-total' : undefined}>
          <th scope="row">{labels[key]}</th>
          <td className="n">{amount(key)}</td>
        </tr>
      ))}
    </tbody>
  );
  return (
    <>
      <WealthChangeAnswer
        delta={amount('delta')}
        saved={amount('saved')}
        market={amount('market')}
      />
      {estimate}
      {rows.warning && (
        <p role="status">
          Die Kreditschuld ist gesunken, gleichzeitig sind die kurzfristigen Schulden gestiegen.
        </p>
      )}
      {children}
      <h3>Was hat das Nettovermögen verändert?</h3>
      <p className="vnote">
        Vom Stand am {longDay(bridge.from)} bis {longDay(bridge.to)}.
      </p>
      <ReportTable
        className="rf-table rf-table-whole"
        caption="Veränderung des Nettovermögens in zwei Sichten"
        regionLabel="Veränderung des Nettovermögens"
      >
        <thead>
          <tr>
            <th scope="col">Position</th>
            <th className="n" scope="col">
              Betrag
            </th>
          </tr>
        </thead>
        {group('Vom Anfang zum Ende', [
          'start',
          'saved',
          'market',
          'capital',
          'corrections',
          ...(rows.hasDifference ? ['difference' as const] : []),
          'end',
        ])}
        {group('Nach Konten', ['loans', 'short', 'assets', 'delta'])}
      </ReportTable>
      <p className="vnote">
        Erspartes sind Haushaltseinnahmen abzüglich Konsum ohne Tilgung. Kapitalerträge sind aus dem
        Marktergebnis herausgerechnet. Tilgung und Umschuldung verschieben Beträge zwischen Konten.
        Ein Plus bei Schulden bedeutet weniger Schulden.
      </p>
      {selected && (
        <WideDialog open title={labels[selected]} onClose={() => select(null)}>
          <p>
            Summe der Beiträge <Amount cents={cents(rows[selected].cents)} />
          </p>
          {estimate}
          {rows[selected].sources.length === 0 ? (
            <p>Keine Beiträge im Zeitraum.</p>
          ) : (
            <ReportTable
              className="rf-table"
              caption="Buchungen und Bewertungen"
              regionLabel="Buchungen und Bewertungen"
            >
              <thead>
                <tr>
                  <th scope="col">Quelle</th>
                  <th scope="col" className="n">
                    Beitrag
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows[selected].sources.map((s, i) => {
                  const text = [
                    s.date && longDay(s.date),
                    s.accountId && bridge.names[s.accountId],
                    kinds[s.kind],
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <tr key={i}>
                      <th scope="row">
                        {s.bookingId ? (
                          <AppLink to="/konten/buchungen" search={{ buchung: s.bookingId }}>
                            {text}
                          </AppLink>
                        ) : s.accountId ? (
                          <AppLink to={`/konten/${encodeURIComponent(s.accountId)}`}>
                            {text}
                          </AppLink>
                        ) : (
                          text
                        )}
                      </th>
                      <td className="n">
                        <Amount cents={cents(s.cents)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </ReportTable>
          )}
        </WideDialog>
      )}
    </>
  );
}
