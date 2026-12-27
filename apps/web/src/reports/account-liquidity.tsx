import {
  accountLimitNote,
  cents,
  formatDecimal,
  type AccountLiquidityResult,
} from '@budget/domain';
import { Button, SectionCard, maskMoneyText, useAmountPrivacy } from '@budget/ui';
import { Fragment, useState } from 'react';
import { ReportTable } from './report-table';
import type { BookingPanelState } from '../ledger/booking-panel';
import { LazyBookingPanel } from '../ledger/booking-panel-lazy';
import { eur, shortDay } from '../ledger/format';
import { AppLink } from '../shell/app-link';
import { AccountLimitLine } from './account-limit-line';
import './account-liquidity.css';

/** The paths of the budget accounts and, apart, of outside accounts with a credit line. */
export type AccountLiquidityView = AccountLiquidityResult & { offBudget?: AccountLiquidityResult };

/** Conservative cash paths drive actions; expected receipts remain a labelled forecast. */
export function AccountLiquidityAlerts({
  result,
  today,
}: {
  result: AccountLiquidityView | null | undefined;
  today: string;
}) {
  useAmountPrivacy();
  const [draft, setDraft] = useState<BookingPanelState>(null);
  if (result?.incomplete)
    return (
      <p className="account-liquidity-alerts" role="alert">
        Kontoliquidität unvollständig: Wechselkurs fehlt.
      </p>
    );
  const accounts = result?.withoutExpectedInflows.accounts.filter((a) => a.paymentAccount) ?? [];
  const outside = result?.offBudget?.incomplete
    ? []
    : (result?.offBudget?.withoutExpectedInflows.accounts ?? []);
  // The most urgent line of the budget accounts and, apart from it, of the accounts outside.
  const noted = [accounts, outside].flatMap(
    (group) =>
      group
        .flatMap((account) => {
          const note = accountLimitNote(account);
          return note ? [{ account, note: { ...note, limitCents: account.limitCents } }] : [];
        })
        .sort(
          (a, b) =>
            a.note.kind.localeCompare(b.note.kind) ||
            (a.note.kind === 'breach'
              ? a.note.day.localeCompare(b.note.day)
              : a.note.cents - b.note.cents) ||
            a.account.accountId.localeCompare(b.account.accountId),
        )[0] ?? [],
  );
  if (noted.length === 0) return null;
  // Below zero inside the agreed line is no shortfall, but it stays visible.
  const calm = noted
    .filter(({ note }) => note.kind === 'overdraft')
    .map(({ account, note }) => (
      <AccountLimitLine key={account.accountId} name={account.name} note={note} />
    ));
  const breaches = noted.filter(({ note }) => note.kind === 'breach');
  if (breaches.length === 0) return <div>{calm}</div>;
  return (
    <section className="account-liquidity-alerts" aria-label="Konten mit Engpass">
      {breaches.map(({ account, note }) => {
        const source = accounts
          .filter((other) => other.accountId !== account.accountId)
          .map((other) => ({
            ...other,
            free: Math.max(0, other.low.cents - (other.bufferCents ?? 0)),
          }))
          .sort((a, b) => b.free - a.free || a.accountId.localeCompare(b.accountId))[0];
        return (
          <div className="account-liquidity-alert" key={account.accountId}>
            <AccountLimitLine
              name={account.name}
              note={note}
              suffix={
                account.nextSafeInflowDay
                  ? ` · bis zum nächsten sicheren Eingang am ${shortDay(account.nextSafeInflowDay)}`
                  : ` · ohne sicheren Eingang bis ${shortDay(account.days.at(-1)!.day)}`
              }
            />
            <Button
              variant="ghost"
              disabled={!source || source.free <= 0}
              onClick={() =>
                source &&
                setDraft({
                  mode: 'create',
                  prefill: {
                    kind: 'transfer',
                    accountId: source.accountId,
                    toAccountId: account.accountId,
                    amount: formatDecimal(
                      cents(Math.min(source.free, -account.worstUntilSafeInflow.cents)),
                    ),
                    date: today,
                  },
                })
              }
            >
              Umbuchung vorbereiten
            </Button>
          </div>
        );
      })}
      {calm}
      <LazyBookingPanel state={draft} onClose={() => setDraft(null)} />
    </section>
  );
}

export function AccountLiquidityTable({
  result,
}: {
  result: AccountLiquidityView | null | undefined;
}) {
  useAmountPrivacy();
  const [expanded, setExpanded] = useState<string | null>(null);
  if (!result) return null;
  if (result.incomplete)
    return (
      <SectionCard
        no={2}
        title="Liquidität je Konto"
        headingId="account-liquidity-title"
        className="account-liquidity rf-wide"
      >
        <p role="alert">Kontoliquidität unvollständig: Wechselkurs fehlt.</p>
      </SectionCard>
    );
  const rows = [result, ...(result.offBudget ? [result.offBudget] : [])].flatMap((paths) =>
    paths.withoutExpectedInflows.accounts.map((account) => ({
      account,
      outside: paths !== result,
      // Debits before credits of a day, when that leads below zero.
      low:
        account.worst.cents < 0 && account.worst.cents < account.low.cents
          ? account.worst
          : account.low,
      forecast: paths.withExpectedInflows.accounts.find(
        (row) => row.accountId === account.accountId,
      ),
    })),
  );
  return (
    <SectionCard
      no={2}
      title="Liquidität je Konto"
      headingId="account-liquidity-title"
      className="account-liquidity rf-wide"
    >
      <p>
        Bis Gehalt + 30 Tage · ohne erwartete Eingänge · ohne Stellschrauben. Dispo ist kein
        Guthaben.
      </p>
      <ReportTable
        caption="Tagesendstände je Zahlungskonto ohne erwartete Eingänge"
        regionLabel="Kontoliquidität im Detail"
      >
        <thead>
          <tr>
            <th className="tech">Konto</th>
            <th className="tech">Stand heute</th>
            <th className="tech">Tiefster Stand ohne erwartete Eingänge</th>
            <th className="tech">Tiefpunkt am</th>
            <th className="tech">Engpass ab</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ account, outside, low, forecast }) => {
            const open = expanded === account.accountId;
            return (
              <Fragment key={account.accountId}>
                <tr>
                  <td data-label="Konto">
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-controls={`account-low-${account.accountId}`}
                      onClick={() => setExpanded(open ? null : account.accountId)}
                    >
                      {maskMoneyText(account.name)}
                      {!account.paymentAccount && ' (kein Zahlungskonto)'}
                      {outside && ' (außerhalb des Budgets)'}
                    </button>
                  </td>
                  <td data-label="Stand heute">{eur(account.balanceTodayCents)}</td>
                  <td data-label="Tiefster Stand ohne erwartete Eingänge">{eur(low.cents)}</td>
                  <td data-label="Tiefpunkt am">{shortDay(low.day)}</td>
                  {account.paymentAccount ? (
                    <td data-label="Engpass ab">
                      {account.firstBreach ? shortDay(account.firstBreach.day) : '–'}
                    </td>
                  ) : (
                    // A credit card is no payment account: no shortfall is reported for it.
                    <td className="account-liquidity-na">–</td>
                  )}
                </tr>
                <tr
                  id={`account-low-${account.accountId}`}
                  hidden={!open}
                  className="account-liquidity-detail"
                >
                  <td colSpan={5}>
                    <p>
                      Prognose mit erwarteten Eingängen: Tiefpunkt{' '}
                      {forecast
                        ? `${eur(forecast.low.cents)} am ${shortDay(forecast.low.day)}`
                        : 'nicht verfügbar'}
                      . Erwartete Einnahmen zählen nicht als verfügbar.
                    </p>
                    <h3>Zahlungen bis zum Tiefpunkt</h3>
                    {account.payments.length ? (
                      <ul>
                        {account.payments.map((payment, index) => (
                          <li key={`${payment.day}-${index}`}>
                            {shortDay(payment.day)} · {maskMoneyText(payment.label ?? 'Zahlung')} ·{' '}
                            {eur(payment.cents)}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>Keine zugeordneten Zahlungen bis zum Tiefpunkt.</p>
                    )}
                  </td>
                </tr>
              </Fragment>
            );
          })}
        </tbody>
      </ReportTable>
      <h3>Zahlungen ohne Konto</h3>
      <p>Im Haushalt enthalten, keinem Konto belastet.</p>
      {result.unassignedPayments.length ? (
        <ul className="account-liquidity-unassigned">
          {result.unassignedPayments.map((payment, index) => (
            <li key={`${payment.day}-${index}`}>
              <span>
                {shortDay(payment.day)} · {maskMoneyText(payment.label ?? 'Zahlung')} ·{' '}
                {eur(payment.cents)}
              </span>
              {payment.ref && (
                <AppLink to={`/plan/erwartet/${encodeURIComponent(payment.ref.paymentId)}`}>
                  Zahlung bearbeiten
                </AppLink>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>Keine Zahlungen ohne Konto.</p>
      )}
      {result.variableSpendingUnassigned && (
        <p>Die variable Monatsplanung ist keinem Konto zugeordnet und nur im Haushalt enthalten.</p>
      )}
    </SectionCard>
  );
}
