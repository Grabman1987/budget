import { useQuery } from '@tanstack/react-query';
import { assetsDebtsBridgeRowQuery } from './assets-debts-api';
import { ErrorNote, LoadingNote } from '../ledger/states';
import { useState, type ReactNode } from 'react';
import { Amount, WideDialog } from '@budget/ui';
import { cents, type BridgeSource, type BridgeKey as Key, type Period } from '@budget/domain';
import type { AssetsDebtsBridge } from '@budget/db';
import { AppLink } from '../shell/app-link';
import { ASTRA_PREVIEW } from '../shell/astra-preview';
import { longDay } from '../ledger/format';
import { ReportTable } from './report-table';
import { WealthChangeAnswer } from './year-wealth-change';

const labels = {
  start: 'Anfangsstand',
  saved: 'Erspartes',
  market: 'Marktergebnis',
  capital: 'Kapitalerträge',
  refinancing: 'Umschuldung und Kreditaufnahme',
  contacts: 'Auslagen für Kontakte',
  otherIncome: 'Erstattungen und sonstige Einnahmen',
  consumption: 'Konsum außerhalb des Sparbetrags',
  future: 'Buchungen für die Zukunft',
  transfers: 'Saldo der Umbuchungen',
  manual: 'Manuelle Saldoänderungen',
  corrections: 'Korrekturen',
  difference: 'Differenz',
  end: 'Endstand',
  delta: 'Veränderung',
  loans: 'Langfristige Kredite',
  short: 'Kurzfristige Schulden',
  assets: 'Vermögenswerte',
};
const kinds: Record<BridgeSource['kind'], string> = {
  saved: 'Haushalt',
  contact: 'Kontaktanteil',
  otherIncome: 'Erstattung oder sonstige Einnahme',
  consumption: 'Konsum',
  future: 'Zukunft',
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
  period,
  bridge,
  children,
}: {
  period: Period;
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
  const group = (title: string, keys: Key[]) => {
    const visible = keys.filter((key) => rows[key].cents || rows[key].count);
    if (!visible.length) return null;
    return (
      <tbody>
        <tr className="rf-grp">
          <th scope="rowgroup" colSpan={2}>
            {title}
          </th>
        </tr>
        {visible.map((key) => (
          <tr key={key} className={key === 'delta' || key === 'end' ? 'is-total' : undefined}>
            <th scope="row" title={ASTRA_PREVIEW ? labels[key] : undefined}>
              {labels[key]}
            </th>
            <td className="n">{amount(key)}</td>
          </tr>
        ))}
      </tbody>
    );
  };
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
          'refinancing',
          'contacts',
          'otherIncome',
          'consumption',
          'future',
          'transfers',
          'manual',
          'corrections',
          'difference',
          'end',
        ])}
        {group('Nach Konten', ['loans', 'short', 'assets', 'delta'])}
      </ReportTable>
      <p className="vnote">
        Erspartes sind Haushaltseinnahmen abzüglich Konsum ohne Tilgung. Kapitalerträge im Depot
        sind aus dem Marktergebnis herausgerechnet. Der Saldo der Umbuchungen zeigt die Beträge,
        deren Gegenbuchung außerhalb des Zeitraums liegt oder schon im Ersparten steckt. Ein Plus
        bei Schulden bedeutet weniger Schulden.
      </p>
      {selected && (
        <WideDialog open title={labels[selected]} onClose={() => select(null)}>
          <p>
            Summe der Beiträge <Amount cents={cents(rows[selected].cents)} />
          </p>
          {estimate}
          <BridgeSources period={period} selected={selected} bridge={bridge} />
        </WideDialog>
      )}
    </>
  );
}

function BridgeSources({
  period,
  selected,
  bridge,
}: {
  period: Period;
  selected: Key;
  bridge: AssetsDebtsBridge;
}) {
  const query = useQuery(assetsDebtsBridgeRowQuery(period, selected));
  if (query.isPending) return <LoadingNote what="Beiträge" />;
  if (query.isError)
    return <ErrorNote what="Beiträge" error={query.error} onRetry={() => void query.refetch()} />;
  const detail = query.data;
  if (
    !detail ||
    detail.from !== bridge.from ||
    detail.to !== bridge.to ||
    detail.cents !== bridge.rows[selected].cents ||
    detail.count !== bridge.rows[selected].count
  )
    return <p>Die Beiträge stimmen nicht mit der Übersicht überein. Bitte neu laden.</p>;
  if (!detail.count) return <p>Keine Beiträge im Zeitraum.</p>;
  return (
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
        {detail.sources.map((s, i) => {
          const text = [
            s.date && longDay(s.date),
            s.accountId && detail.names[s.accountId],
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
                  <AppLink to={`/konten/${encodeURIComponent(s.accountId)}`}>{text}</AppLink>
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
  );
}
