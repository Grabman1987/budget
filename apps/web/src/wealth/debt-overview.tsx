import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import { cents, debtOverview, formatDecimal, lastDayOfMonth, parseAmount } from '@budget/domain';
import { TextInput, useAmountPrivacy, SectionNumber } from '@budget/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { longDay, nativeCurrency } from '../ledger/format';
import { ErrorNote, LoadingNote } from '../ledger/states';
import { AppLink } from '../shell/app-link';
import type { DebtAccount, DebtsView } from './debts-api';
import { strategyCandidatesQuery } from './loan-planning-api';
import { DebtLiquidityCheck } from './debt-liquidity-check';

const text = (v: number | null) => (v === null ? '' : formatDecimal(cents(v)));
const amount = (v: string) => {
  const parsed = parseAmount(v);
  return parsed.ok && parsed.cents >= 0 ? parsed.cents : null;
};
type OverviewAccount = DebtAccount & { storedInterestRateBp: number | null };

export function DebtOverview({ view }: { view: DebtsView }) {
  const query = useQuery(strategyCandidatesQuery(view.asOf));
  if (query.isPending) return <LoadingNote what="Tilgungsübersicht" />;
  if (query.isError)
    return (
      <ErrorNote
        what="Tilgungsübersicht"
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    );
  const accounts = view.accounts.map((a) => ({
    ...a,
    storedInterestRateBp: a.interestRateBp,
    interestRateBp: query.data.debts.find((d) => d.accountId === a.id)?.rateBp ?? a.interestRateBp,
  }));
  return <Overview key={JSON.stringify(accounts)} accounts={accounts} asOf={view.asOf} />;
}

function Overview({ accounts, asOf }: { accounts: OverviewAccount[]; asOf: string }) {
  useAmountPrivacy();
  const [terms, setTerms] = useState(() =>
    accounts.map((a) => ({
      rate: text(a.interestRateBp),
      payment: text(a.installmentCents),
      fee: text(a.monthlyFeeCents),
    })),
  );
  const [selected, setSelected] = useState(
    accounts.find((a) => a.type === 'loan')?.id ?? accounts[0]?.id ?? '',
  );
  const [extra, setExtra] = useState('0');
  const extraCents = amount(extra);
  const overview = debtOverview(
    accounts.map((a, i) => ({
      ...a,
      interestRateBp: amount(terms[i]!.rate),
      installmentCents: amount(terms[i]!.payment),
      monthlyFeeCents: amount(terms[i]!.fee),
      settledMonthly: a.type !== 'loan',
    })),
    asOf.slice(0, 7),
    selected,
    extraCents ?? 0,
  );
  const money = (v: number | null) =>
    v === null || overview.currency === null ? '—' : nativeCurrency(v, overview.currency);
  const valid = extraCents !== null;
  const selectedAccount = accounts.find((a) => a.id === selected);
  const selectedPlan = overview.rows.find((r) => r.id === selected)?.plan;
  const adjust = (i: number, key: keyof (typeof terms)[number], value: string) =>
    setTerms((old) => old.map((t, index) => (index === i ? { ...t, [key]: value } : t)));
  const legacy = (
    <section className="debt-overview debt-full" aria-labelledby="payoff-title">
      <div className="debt-result" aria-live="polite">
        <h2 id="payoff-title">
          {accounts.length === 0
            ? 'Schuldenfrei'
            : overview.payoffDate && valid
              ? `Schuldenfrei am ${longDay(overview.payoffDate)}`
              : 'Tilgungsplan'}
        </h2>
        {overview.interestCents !== null && (
          <p className="debt-result-interest">
            Noch zu zahlende Zinsen <strong>{valid ? money(overview.interestCents) : '—'}</strong>
          </p>
        )}
        {overview.termsOpen && !overview.payoffDate && (
          <p className="vnote">
            <a
              href="#debt-adjustments"
              onClick={() => document.getElementById('debt-adjustments')?.setAttribute('open', '')}
            >
              Konditionen ergänzen
            </a>
          </p>
        )}
        <details className="wealth-details">
          <summary>Wie wird gerechnet?</summary>
          {overview.currency === null && accounts.length > 0 && (
            <p className="vnote">Zinsen werden nicht über verschiedene Währungen summiert.</p>
          )}
          {overview.progress ? (
            <div className="debt-progress">
              <progress
                aria-label="Tilgungsfortschritt"
                max={overview.progress.originalCents}
                value={overview.progress.paidCents}
              />
              <div>
                <span>Getilgt {money(overview.progress.paidCents)}</span>
                <span>Restschuld {money(overview.progress.remainingCents)}</span>
              </div>
            </div>
          ) : (
            accounts.length > 0 && (
              <p className="vnote">
                {overview.currency === null
                  ? 'Tilgungsfortschritt kann über verschiedene Währungen nicht zusammengefasst werden.'
                  : 'Fortschritt unbekannt: ursprüngliche Kreditbeträge fehlen oder passen nicht zur Restschuld.'}{' '}
                <AppLink to="/einstellungen/konten">Konditionen pflegen</AppLink>
              </p>
            )
          )}
          {overview.rows.some((r) => r.status === 'settled_monthly') && (
            <p className="vnote">
              Kreditkarten und überzogene Konten werden laufend ausgeglichen: Ohne eigene
              Konditionen gehen sie nicht in das Datum und die Zinsen ein, ihre Restschuld zählt
              aber zur Summe.
            </p>
          )}
          <p className="vnote">
            Modell ab {longDay(asOf)} · Datum = Monatsende der letzten Modellzahlung.
          </p>
          <p className="vnote">
            Tilgungsübersicht und Schuldensumme zeigen Konten mit negativem Nettowert. Bei Depots
            zählen Wertpapiere und Kassa gemeinsam. Die Tilgungsstrategien betrachten dagegen
            negative Kassasalden in der jeweiligen Kontowährung. Ein Depot mit positivem Nettowert
            und negativer Kassa fehlt deshalb hier, kann aber Strategiekandidat sein. Anzahl und
            Summen können abweichen; die Betrachtungen werden nicht ineinander umgerechnet.
          </p>
          <DebtLiquidityCheck />
        </details>
      </div>
      {accounts.length > 0 && (
        <>
          <details className="wealth-details" open={undefined}>
            <summary>Sondertilgung berechnen</summary>
            <div className="debt-quick-scenario">
              <label>
                Zusätzliche Tilgung für
                <select value={selected} onChange={(e) => setSelected(e.target.value)}>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                + Sondertilgung/Monat ({accounts.find((a) => a.id === selected)?.currency})
                <TextInput
                  money
                  inputMode="decimal"
                  value={extra}
                  onChange={(e) => setExtra(e.target.value)}
                />
              </label>
              <p aria-live="polite">
                {valid ? (
                  <strong>
                    {selectedPlan && selectedAccount
                      ? nativeCurrency(selectedPlan.interestSavedCents, selectedAccount.currency)
                      : '—'}{' '}
                    Zinsen gespart
                  </strong>
                ) : (
                  <span role="alert" className="field-error">
                    Bitte einen Betrag ab 0 eingeben.
                  </span>
                )}
              </p>
            </div>
          </details>
          <table className="ktable vtable debt-table">
            <caption className="sr-only">Tilgung je Kredit und Kreditkarte</caption>
            <thead>
              <tr>
                {[
                  'Konto',
                  'Restschuld',
                  'Modellrate',
                  'Modellzins',
                  'Schuldenfrei am',
                  'Noch Zinsen',
                ].map((s) => (
                  <th scope="col" className="tech" key={s}>
                    {s}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {accounts.map((a, i) => {
                const row = overview.rows[i]!;
                const plan = valid ? row.plan?.withExtra : null;
                return (
                  <tr key={a.id}>
                    <th scope="row">
                      <AppLink to={`/konten/${encodeURIComponent(a.id)}`}>{a.name}</AppLink>
                      <small>
                        {a.type === 'loan'
                          ? 'Kredit'
                          : a.type === 'credit_card'
                            ? 'Kreditkarte'
                            : 'Negativer Kontowert'}
                      </small>
                      <details
                        className="debt-stored-terms"
                        data-testid={`debt-terms-${a.id}`}
                        aria-label={`Gespeicherte Konditionen ${a.name}`}
                      >
                        <summary>Gespeicherte Konditionen</summary>
                        <dl>
                          <div>
                            <dt>Zinssatz</dt>
                            <dd>
                              {a.storedInterestRateBp === null
                                ? 'unbekannt'
                                : `${text(a.storedInterestRateBp)} %`}
                            </dd>
                          </div>
                          {a.type === 'loan' && (
                            <div>
                              <dt>Zinsart</dt>
                              <dd>
                                {a.interestKind === null
                                  ? 'unbekannt'
                                  : a.interestKind === 'fixed'
                                    ? 'fix'
                                    : 'variabel'}
                              </dd>
                            </div>
                          )}
                          <div>
                            <dt>Monatsrate</dt>
                            <dd>
                              {a.installmentCents === null
                                ? 'unbekannt'
                                : nativeCurrency(a.installmentCents, a.currency)}
                            </dd>
                          </div>
                          <div>
                            <dt>Gebühr</dt>
                            <dd>
                              {a.monthlyFeeCents === null
                                ? 'unbekannt'
                                : nativeCurrency(a.monthlyFeeCents, a.currency)}
                            </dd>
                          </div>
                          {a.type === 'credit_card' && (
                            <div>
                              <dt>Kartenlimit</dt>
                              <dd>
                                {a.creditLimitCents === null
                                  ? 'unbekannt'
                                  : nativeCurrency(a.creditLimitCents, a.currency)}
                              </dd>
                            </div>
                          )}
                          {a.type === 'checking' && (
                            <div>
                              <dt>Überziehungsrahmen</dt>
                              <dd>
                                {a.overdraftLimitCents === null
                                  ? 'unbekannt'
                                  : nativeCurrency(a.overdraftLimitCents, a.currency)}
                              </dd>
                            </div>
                          )}
                          <div>
                            <dt>Konditionen-Datenstand</dt>
                            <dd>unbekannt</dd>
                          </div>
                        </dl>
                        <AppLink to="/einstellungen/konten">Konditionen pflegen</AppLink>
                      </details>
                    </th>
                    <td data-label="Restschuld">{nativeCurrency(-a.balanceCents, a.currency)}</td>
                    <td data-label="Modellrate">
                      {amount(terms[i]!.payment) === null
                        ? '—'
                        : nativeCurrency(amount(terms[i]!.payment)!, a.currency)}
                    </td>
                    <td data-label="Modellzins">
                      {amount(terms[i]!.rate) === null ? '—' : `${text(amount(terms[i]!.rate))} %`}
                    </td>
                    <td data-label="Schuldenfrei am">
                      {plan?.payoffMonth ? longDay(lastDayOfMonth(plan.payoffMonth)) : '—'}
                      {!row.plan && (
                        <small>
                          {row.status === 'settled_monthly'
                            ? 'laufend ausgeglichen'
                            : row.status === 'missing_terms'
                              ? 'Konditionen fehlen'
                              : 'Rate muss Zinsen und Gebühren decken; Rechengrenzen prüfen'}
                        </small>
                      )}
                    </td>
                    <td data-label="Noch Zinsen">
                      {plan ? nativeCurrency(plan.totalInterestCents, a.currency) : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <details className="debt-adjustments" id="debt-adjustments">
            <summary>Konditionen anpassen</summary>
            <p className="vnote">
              Aus den Konten vorausgefüllt. Änderungen gelten nur für diese Vorschau; fehlende
              Gebühren bitte ausdrücklich eingeben, auch 0.
            </p>
            {accounts.map((a, i) => (
              <fieldset key={a.id}>
                <legend>{a.name}</legend>
                <div className="debt-inputs">
                  {(
                    [
                      ['payment', `Monatsrate (${a.currency})`],
                      ['rate', 'Nominaler Jahreszins (%)'],
                      ['fee', `Monatliche Gebühr (${a.currency})`],
                    ] as const
                  ).map(([key, label]) => (
                    <label key={key}>
                      {label}
                      <TextInput
                        money={key !== 'rate'}
                        aria-label={`${label} – ${a.name}`}
                        inputMode="decimal"
                        value={terms[i]![key]}
                        onChange={(e) => adjust(i, key, e.target.value)}
                        aria-invalid={amount(terms[i]![key]) === null}
                      />
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </details>
        </>
      )}
    </section>
  );
  return REDESIGN_ENABLED ? (
    <>
      <section
        className="wealth-sheet wealth-debt-accounts"
        aria-label="Aktuelle Schulden nach Konto"
      >
        <div className="wealth-section-head">
          <SectionNumber />
          <h2 id="wealth-debt-accounts-title">Schulden nach Konto</h2>
          <span className="vnote">Stand {longDay(asOf)}</span>
        </div>
        <table className="wealth-table">
          <thead>
            <tr>
              {[
                'Konto',
                'Restschuld',
                'Rate',
                'Zins',
                'Schuldenfrei am',
                'Noch Zinsen',
                'Status',
              ].map((label) => (
                <th key={label}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {accounts.map((account, index) => {
              const row = overview.rows[index]!;
              const plan = row.plan?.withExtra;
              return (
                <tr key={account.id}>
                  <th scope="row">
                    <AppLink to={`/konten/${encodeURIComponent(account.id)}`}>
                      {account.name}
                    </AppLink>
                  </th>
                  <td data-label="Restschuld" className="num">
                    {account.owedEurCents === null
                      ? '—'
                      : nativeCurrency(account.owedEurCents, 'EUR')}
                  </td>
                  <td data-label="Rate" className="num">
                    {account.installmentCents === null
                      ? '—'
                      : nativeCurrency(account.installmentCents, account.currency)}
                  </td>
                  <td data-label="Zins" className="num">
                    {account.interestRateBp === null ? '—' : `${text(account.interestRateBp)} %`}
                  </td>
                  <td data-label="Schuldenfrei am">
                    {plan?.payoffMonth ? longDay(lastDayOfMonth(plan.payoffMonth)) : '—'}
                  </td>
                  <td data-label="Noch Zinsen" className="num">
                    {plan ? nativeCurrency(plan.totalInterestCents, account.currency) : '—'}
                  </td>
                  <td>
                    <span className="wealth-pill">
                      {row.status === 'settled_monthly'
                        ? 'laufend ausgeglichen'
                        : plan
                          ? 'Tilgungsplan'
                          : 'Konditionen prüfen'}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {accounts.length === 0 && <p>Keine offenen Schulden.</p>}
      </section>
      <details className="wealth-details">
        <summary>Tilgungsübersicht und weitere Sondertilgungen</summary>
        {legacy}
      </details>
    </>
  ) : (
    legacy
  );
}
