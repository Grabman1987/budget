import { Button, amountsHidden, useAmountPrivacy } from '@budget/ui';
import { useId, useState } from 'react';
import { eur, longDay } from '../ledger/format';
import { exportAmount, exportText, merchantGroups, type ExportItem } from './contact-export';
import type { Statement } from './contacts-page';
import { statementRows } from './contact-statement-rows';

const money = (cents: number) => (amountsHidden() ? '•••' : exportAmount(cents));

/** Merchant view: one expandable line per payee, sums from the same row model as the table. */
export function ContactMerchantGroups({ items }: { items: readonly ExportItem[] }) {
  useAmountPrivacy();
  const groups = merchantGroups(items);
  if (groups.length === 0) return <p>Keine Buchungen.</p>;
  return (
    <div className="contact-merchants">
      {groups.map((group) => (
        <details key={group.label} className="contact-merchant" data-merchant={group.label}>
          <summary>
            <span className="contact-merchant-name">{group.label}</span>
            <span className="contact-merchant-count">{group.items.length}</span>
            <span className="n">{group.ausgelegtCents ? eur(group.ausgelegtCents) : ''}</span>
            <span className="n">{group.zurueckCents ? eur(group.zurueckCents) : ''}</span>
            <span className="n">{group.geschenkCents ? eur(group.geschenkCents) : ''}</span>
          </summary>
          <table className="contacts-table contact-merchant-rows">
            <caption className="sr-only">{`Buchungen: ${group.label}`}</caption>
            <thead>
              <tr>
                <th scope="col">Datum</th>
                <th scope="col">Notiz</th>
                <th scope="col" className="n">
                  Ausgelegt
                </th>
                <th scope="col" className="n">
                  Zurück
                </th>
                <th scope="col" className="n">
                  Geschenk
                </th>
              </tr>
            </thead>
            <tbody>
              {group.items.map((item) => (
                <tr key={item.splitId}>
                  <td>{longDay(item.date)}</td>
                  <td>{item.note}</td>
                  <td className="n">{item.ausgelegtCents ? eur(item.ausgelegtCents) : ''}</td>
                  <td className="n">{item.zurueckCents ? eur(item.zurueckCents) : ''}</td>
                  <td className="n">{item.geschenkCents ? eur(item.geschenkCents) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ))}
    </div>
  );
}

/** Footer of the detail view: totals as of the Stichtag and the clipboard export. */
export function ContactSummary({
  statement,
  items,
}: {
  statement: Statement;
  /** Rows currently shown (settled rows hidden by the toggle are not in it). */
  items: readonly ExportItem[];
}) {
  useAmountPrivacy();
  const [copy, setCopy] = useState<'idle' | 'copied' | 'manual'>('idle');
  const fallbackId = useId();
  // Totals cover the whole statement up to the Stichtag; hidden settled rows net to zero anyway.
  const rows = statementRows(statement).rows;
  const sum = (pick: (row: (typeof rows)[number]) => number) =>
    rows.reduce((total, row) => total + pick(row), 0);
  const outlays = sum((row) => row.ausgelegtCents);
  const back = sum((row) => row.zurueckCents);
  const given = sum((row) => (row.geschenkKind === 'given' ? row.geschenkCents : 0));
  const received = sum((row) => (row.geschenkKind === 'received' ? row.geschenkCents : 0));
  const open = statement.outlays.reduce((total, o) => total + Math.max(0, o.remainingCents), 0);
  const prepaid = (statement.credits ?? [])
    .filter((credit) => credit.categoryId === null && credit.remainingCents > 0)
    .reduce((total, c) => total + Math.min(c.prepaidCents ?? 0, c.remainingCents), 0);
  const lines: { key: string; label: string; cents: number }[] = [
    { key: 'out', label: 'Σ Ausgelegt', cents: outlays },
    { key: 'back', label: 'Σ Zurück', cents: back },
    { key: 'open', label: 'Σ offene Forderungen', cents: open },
    { key: 'prepaid', label: 'Vorauszahlungen', cents: prepaid },
    ...(given ? [{ key: 'given', label: 'Geschenkt', cents: given }] : []),
    ...(received ? [{ key: 'received', label: 'Geschenk erhalten', cents: received }] : []),
    { key: 'balance', label: 'Saldo', cents: statement.balanceCents },
  ];
  const text = () => exportText(items, money);
  const run = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text());
      setCopy('copied');
    } catch {
      setCopy('manual');
    }
  };
  return (
    <section className="contact-summary" aria-label="Summen">
      <dl className="contact-summary-lines">
        {lines.map((line) => (
          <div key={line.key} className={`contact-summary-line is-${line.key}`}>
            <dt>{line.label}</dt>
            <dd className="n">{eur(line.cents)}</dd>
          </div>
        ))}
      </dl>
      <div className="contact-section-tools">
        <Button variant="ghost" onClick={() => void run()}>
          In Zwischenablage kopieren
        </Button>
        {copy === 'copied' && <span role="status">Kopiert.</span>}
      </div>
      {copy === 'manual' && (
        <div className="contact-copy-fallback">
          <label htmlFor={fallbackId}>Text zum Kopieren</label>
          <textarea
            id={fallbackId}
            readOnly
            rows={Math.min(items.length + 2, 10)}
            value={text()}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
      )}
    </section>
  );
}
