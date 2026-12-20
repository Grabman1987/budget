import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { todayInVienna } from '@budget/domain';
import { Button, Field, maskMoneyText, Select } from '@budget/ui';
import type { UnassignedContactReceipt } from '@budget/db';
import { request } from '../api/http';
import { eur, longDay } from '../ledger/format';
import { accountsQuery, lookupsQuery, LEDGER_KEY } from '../ledger/queries';
import { settleState, type SettleStatement } from './contact-settle-model';

type Write = (run: () => Promise<{ groupId: string }>, message: string) => Promise<boolean>;

const contactUrl = (id: string) => `/api/contacts/${encodeURIComponent(id)}`;

/**
 * "Ausgleich": where the contact stands after its last payment, with the decisions that are left,
 * directly in the report: assign a payment that arrived, gift what is missing or leave it open,
 * keep a surplus as credit or take it as a gift.
 */
export function ContactSettle({ statement, write }: { statement: SettleStatement; write: Write }) {
  const headingId = useId();
  const name = maskMoneyText(statement.contact.name);
  const state = settleState(statement);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [categoryId, setCategoryId] = useState('');
  const [busy, setBusy] = useState(false);
  const unassigned = useQuery({
    queryKey: [...LEDGER_KEY, 'contact-unassigned', statement.contact.id],
    retry: false,
    queryFn: () =>
      request<{ items: UnassignedContactReceipt[] }>(
        'GET',
        `${contactUrl(statement.contact.id)}/unassigned-receipts`,
      ),
  });
  const lookups = useQuery(lookupsQuery());
  const accounts = useQuery(accountsQuery());
  const expenses =
    lookups.data?.categories.filter(
      (c) => c.class !== null && !['advance', 'income', 'card_payment'].includes(c.kind),
    ) ?? [];
  const giftCategory = categoryId || expenses.find((c) => /geschenk/i.test(c.name))?.id || '';
  const cash = accounts.data?.accounts.find(
    (a) =>
      !a.closedAt &&
      a.onBudget &&
      a.currency === 'EUR' &&
      ['checking', 'savings', 'cash'].includes(a.type),
  );
  const chosen = state.open.filter((o) => picked.has(o.splitId));
  const chosenCents = chosen.reduce((sum, o) => sum + o.remainingCents, 0);
  // An outlay that sits in its own expense category keeps it; only advances need a category.
  const needsCategory = chosen.some((o) => !o.categoryId);
  const run = (action: () => Promise<{ groupId: string }>, message: string) => {
    if (busy) return;
    setBusy(true);
    void write(action, message).then((ok) => {
      setBusy(false);
      if (ok) setPicked(new Set());
    });
  };
  const toggle = (id: string) =>
    setPicked((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const offered = unassigned.data?.items ?? [];
  const settled = state.openCents === 0 && state.creditCents === 0 && offered.length === 0;
  return (
    <section className="contact-ausgleich" aria-labelledby={headingId} data-testid="contact-settle">
      <h3 id={headingId}>Ausgleich</h3>
      {offered.map((payment) => (
        <div key={payment.bookingId} className="contact-ausgleich-step">
          <p>
            Zahlung vom {longDay(payment.date)} über {eur(payment.amountCents)} ist noch keinem
            Kontakt zugeordnet.
          </p>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() =>
              run(
                () =>
                  request(
                    'POST',
                    `${contactUrl(statement.contact.id)}/unassigned-receipts/${encodeURIComponent(payment.bookingId)}/assign`,
                  ),
                'Zahlung als Rückzahlung zugeordnet.',
              )
            }
          >
            Als Rückzahlung von {name} zuordnen
          </Button>
        </div>
      ))}
      {settled && (
        <p className="contact-ausgleich-done">
          Alles ausgeglichen
          {state.lastPayment ? ` seit der Zahlung vom ${longDay(state.lastPayment.date)}` : ''}.
        </p>
      )}
      {state.openCents > 0 && (
        <>
          <p className="contact-ausgleich-lead">
            {state.short && state.lastPayment
              ? `Nach der Zahlung vom ${longDay(state.lastPayment.date)} fehlen ${eur(state.openCents)}.`
              : `Offene Auslagen von ${name}: ${eur(state.openCents)}.`}
          </p>
          <div className="contact-ausgleich-scroll">
            <table className="contacts-table contact-ausgleich-table">
              <caption className="sr-only">
                Offene Auslagen, neueste zuerst: auswählen, was du schenkst
              </caption>
              <thead>
                <tr>
                  <th scope="col">
                    <span className="sr-only">Schenken</span>
                  </th>
                  <th scope="col">Datum</th>
                  <th scope="col">Auslage</th>
                  <th scope="col" className="num">
                    Offen
                  </th>
                </tr>
              </thead>
              <tbody>
                {state.open.map((o) => {
                  const what =
                    [o.payeeName, o.memo ?? o.bookingMemo]
                      .filter((text): text is string => !!text?.trim())
                      .join(' · ') || 'Auslage';
                  return (
                    <tr key={o.splitId}>
                      <td>
                        <input
                          type="checkbox"
                          checked={picked.has(o.splitId)}
                          disabled={busy}
                          onChange={() => toggle(o.splitId)}
                          aria-label={`${maskMoneyText(what)} vom ${longDay(o.date)} schenken`}
                        />
                      </td>
                      <td>{longDay(o.date)}</td>
                      <td>{maskMoneyText(what)}</td>
                      <td className="num">{eur(o.remainingCents)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td />
                  <th scope="row" colSpan={2}>
                    Gesamt offen
                  </th>
                  <td className="num">{eur(state.openCents)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          {needsCategory && (
            <Field label="Kategorie für das Geschenk">
              {({ id }) => (
                <Select
                  id={id}
                  value={giftCategory}
                  onChange={(e) => setCategoryId(e.target.value)}
                >
                  <option value="">Kategorie wählen</option>
                  {expenses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <div className="contacts-actions">
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() =>
                setPicked(
                  picked.size === state.open.length
                    ? new Set()
                    : new Set(state.open.map((o) => o.splitId)),
                )
              }
            >
              {picked.size === state.open.length ? 'Auswahl aufheben' : 'Alle auswählen'}
            </Button>
            <Button
              variant="primary"
              disabled={busy || chosen.length === 0 || (needsCategory && !giftCategory)}
              onClick={() =>
                run(
                  () =>
                    request('POST', `${contactUrl(statement.contact.id)}/outlays/gifts`, {
                      items: chosen.map((o) => ({
                        outlaySplitId: o.splitId,
                        amountCents: o.remainingCents,
                      })),
                      ...(needsCategory ? { categoryId: giftCategory } : {}),
                    }),
                  chosenCents === state.openCents
                    ? 'Schuld erlassen und als Geschenk gebucht.'
                    : 'Auswahl als Geschenk gebucht.',
                )
              }
            >
              {chosen.length === 0
                ? 'Auswahl schenken'
                : chosenCents === state.openCents
                  ? `Alles erlassen · ${eur(chosenCents)}`
                  : `Auswahl schenken · ${eur(chosenCents)}`}
            </Button>
          </div>
          <p className="contacts-note">
            Was du nicht schenkst, bleibt offen, bis {name} zahlt. Ein Geschenk wird als Ausgabe in
            deiner Kategorie gebucht; Kontostände ändern sich nicht.
          </p>
        </>
      )}
      {state.credits.map((credit) => (
        <div key={credit.receiptSplitId} className="contact-ausgleich-step">
          <p className="contact-ausgleich-lead">
            {name} hat {eur(credit.remainingCents)} mehr gezahlt, als offen war.
          </p>
          <p className="contacts-note">
            Der Betrag bleibt als Guthaben stehen und wird mit der nächsten Auslage verrechnet.
          </p>
          <Button
            variant="ghost"
            disabled={busy || !cash}
            onClick={() =>
              run(
                () =>
                  request(
                    'POST',
                    `${contactUrl(statement.contact.id)}/credits/${encodeURIComponent(credit.receiptSplitId)}`,
                    {
                      date: todayInVienna(),
                      amountCents: credit.remainingCents,
                      choice: 'gift',
                      accountId: cash!.id,
                    },
                  ),
                'Guthaben als Geschenk angenommen.',
              )
            }
          >
            Stattdessen als Geschenk von {name} annehmen
          </Button>
        </div>
      ))}
    </section>
  );
}
