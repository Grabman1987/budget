import { useAmountPrivacy, privateAmount, Button, Field, Select } from '@budget/ui';
import { useQuery } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  cents,
  lastDayOfMonth,
  parseAmount,
  formatDecimal,
  freedomMonths,
  MINUS,
  freedomGoalRate,
} from '@budget/domain';
import { ASTRA_PREVIEW } from '../shell/astra-preview';
import { PageMenu } from '../nav/page-menu';
import { areaById } from '../nav/areas';
import { VermoegenStand } from './frame';
import { VERMOEGEN_FREIHEIT_META } from '../nav/pages';
import { PageFrame } from '../pages/placeholder-page';
import { eur, longDay } from '../ledger/format';
import { ErrorNote, LoadingNote } from '../ledger/states';
import { AppLink } from '../shell/app-link';
import { freedomQuery, freedomGoalQuery, type FreedomView } from './freedom-api';
import { FreedomGoalForm, type FreedomGoalRequest } from './freedom-goal-form';
import { freedomScenario, monthText, percent } from './freedom-model';
import { FreedomChart } from './freedom-chart';
import './freedom.css';
import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import '../reports/freedom-report.css';

/** The ⓘ button of a heading; the text it opens is an `InfoText` with the same id. */
function InfoButton({
  id,
  label,
  open,
  onToggle,
}: {
  id: string;
  label: string;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className="icon-btn freedom-info"
      aria-label={`Erklärung: ${label}`}
      aria-expanded={open}
      aria-controls={id}
      onClick={onToggle}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) onToggle();
      }}
    >
      <Info className="icon" size={16} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}

function InfoText({ id, open, children }: { id: string; open: boolean; children: ReactNode }) {
  return (
    <div id={id} className="vnote freedom-info-text" hidden={!open}>
      {children}
    </div>
  );
}

export function FreedomPage() {
  useAmountPrivacy();
  const query = useQuery(freedomQuery());
  const goal = useQuery(freedomGoalQuery());
  const content = (
    <div className={`kview vview freedom-view${REDESIGN_ENABLED ? ' freedom-report' : ''}`}>
      {query.isPending && <LoadingNote what="Freiheitszahl" />}
      {query.isError && (
        <ErrorNote what="Freiheitszahl" error={query.error} onRetry={() => void query.refetch()} />
      )}
      {query.data && (
        <FreedomContent
          view={query.data}
          goalRequest={{
            state: goal.data,
            pending: goal.isPending,
            error: goal.isError,
            refresh: async () => {
              const fresh = await goal.refetch();
              return fresh.isError ? undefined : fresh.data;
            },
          }}
        />
      )}
    </div>
  );
  if (!ASTRA_PREVIEW)
    return (
      <PageFrame meta={VERMOEGEN_FREIHEIT_META} revealCurrentRegister>
        {content}
      </PageFrame>
    );
  return (
    <div className="wealth-redesign">
      <h1 className="sr-only">Vermögen</h1>
      <div className="wealth-toolbar">
        <PageMenu area={areaById('vermoegen')} current={VERMOEGEN_FREIHEIT_META.register ?? ''} />
        <div className="wealth-toolbar-spacer" />
        <span className="wealth-stand">
          <VermoegenStand />
        </span>
      </div>
      {content}
    </div>
  );
}

export function FreedomContent({
  view,
  goalRequest,
}: {
  view: FreedomView;
  goalRequest?: FreedomGoalRequest;
}) {
  const hidden = useAmountPrivacy();
  const defaultSaving =
    view.defaultSavingCents === null ? '' : formatDecimal(cents(view.defaultSavingCents));
  const [saving, setSaving] = useState(defaultSaving);
  const [returnBp, setReturnBp] = useState(view.defaultRealReturnBp);
  const [info, setInfo] = useState<'figure' | 'assumptions' | null>(null);
  const toggle = (key: 'figure' | 'assumptions') => setInfo((now) => (now === key ? null : key));
  const monthsFreedom =
    view.investedCents !== null && view.annualSpendCents !== null
      ? freedomMonths(view.investedCents, view.annualSpendCents)
      : null;
  const { projection, error } = freedomScenario(view, saving, returnBp);
  const goalYear =
    goalRequest?.state && !goalRequest.state.unavailable ? goalRequest.state.goalYear : null;
  const goalRate = freedomGoalRate({
    goalYear,
    asOf: view.asOf,
    investedCents: view.investedCents,
    targetCents: view.targetCents,
    realReturnBp: returnBp,
  });
  const commitSaving = () => {
    const parsed = parseAmount(saving);
    if (parsed.ok && parsed.cents >= 0) setSaving(formatDecimal(parsed.cents));
  };
  const reason = view.expensesUnsafe
    ? 'Die Ausgabenbasis überschreitet den sicheren Rechenbereich.'
    : !view.months.length
      ? 'Noch keine abgeschlossenen Budgetmonate. Die Ausgabenbasis fehlt.'
      : view.targetCents !== null && view.targetCents <= 0
        ? 'Die erfassten Nettoausgaben ergeben kein positives Ziel. Daraus lässt sich keine Freiheitszahl ableiten.'
        : view.investedCents === null
          ? view.accounts.every((a) => a.valueCents !== null)
            ? 'Die Summe des investierten Vermögens überschreitet den sicheren Rechenbereich.'
            : 'Investiertes Vermögen nicht vollständig bewertbar. Einzelne Bewertungen fehlen oder überschreiten den sicheren Rechenbereich; die Gründe stehen bei den Quellkonten.'
          : view.progressBp === null
            ? 'Der Fortschritt überschreitet den sicheren Rechenbereich.'
            : '';
  return (
    <>
      <section className="vnw" aria-labelledby="freedom-title">
        <div className="tbd-head">
          <h2 id="freedom-title">Freiheitszahl</h2>
          <span className="freedom-head-end">
            <span className="tbd-state ink">Ziel 100 %</span>
            <InfoButton
              id="freedom-info-figure"
              label="Freiheitszahl"
              open={info === 'figure'}
              onToggle={() => toggle('figure')}
            />
          </span>
        </div>
        <InfoText id="freedom-info-figure" open={info === 'figure'}>
          <p>
            Bedarf und Wunsch, ohne Zukunft.{' '}
            {view.multiple === 25
              ? 'Bei 100 % entsprechen 4 % Entnahme im Jahr dieser Ausgabenbasis.'
              : `Ziel: ${view.multiple} Jahresausgaben.`}
          </p>
          <p>
            Bewertung am {longDay(view.asOf)}. Ausgaben bis {monthText(view.refMonth)}.
          </p>
        </InfoText>
        <div className="tbd-fig" data-testid="freedom-figure">
          {view.progressBp === null ? '—' : percent(view.progressBp)}
          <span className="cents"> %</span>
        </div>
        <div className="chain-inline" role="group" aria-label="Maßkette Freiheitszahl">
          <span className="ct-pair">
            <a className="ct-term" href="#freedom-accounts">
              <span className="ct-label tech">Investiert</span>
              <span className="ct-val">
                {view.investedCents === null ? 'unbekannt' : eur(view.investedCents)}
              </span>
            </a>
          </span>
          <span className="ct-pair">
            <span className="ct-op" aria-hidden="true">
              ÷
            </span>
            <a className="ct-term" href="#freedom-expenses">
              <span className="ct-label tech">{view.multiple} Jahresausgaben</span>
              <span className="ct-val">
                {view.targetCents === null ? 'unbekannt' : eur(view.targetCents)}
              </span>
            </a>
          </span>
          <span className="ct-pair">
            <span className="ct-op" aria-hidden="true">
              =
            </span>
            <span className="ct-term is-result">
              <span className="ct-label tech">Freiheitszahl</span>
              <span className="ct-val">
                {view.progressBp === null ? '—' : `${percent(view.progressBp)} %`}
              </span>
            </span>
          </span>
        </div>
        {view.progressBp !== null && (
          <div className="vprog" aria-hidden="true">
            <i style={{ width: `${Math.max(0, Math.min(100, view.progressBp / 100))}%` }} />
            {[25, 50, 75].map((p) => (
              <span key={p} style={{ left: `${p}%` }} />
            ))}
          </div>
        )}
        <p className="vnote" data-testid="freedom-months">
          Monate Freiheit:{' '}
          {monthsFreedom === null
            ? 'nicht bewertbar'
            : `${monthsFreedom < 0 ? MINUS : ''}${Math.trunc(Math.abs(monthsFreedom) / 10)},${Math.abs(monthsFreedom) % 10}`}
          . Meilensteine:{' '}
          {[12, 24, 60]
            .map(
              (m) =>
                `${m} Monate ${monthsFreedom !== null && monthsFreedom >= m * 10 ? 'erreicht' : 'offen'}`,
            )
            .join(' · ')}
          .
        </p>
        {reason && (
          <p className="vnote" role="status">
            {reason}
          </p>
        )}
        <p className="vnote" data-testid="freedom-annual-spend">
          {view.annualSpendCents === null
            ? 'Jahresausgaben unbekannt'
            : `${eur(view.annualSpendCents)} Jahresausgaben`}
        </p>
        {view.months.length > 0 && view.months.length < 12 && (
          <p className="vnote">
            Erst {view.months.length} abgeschlossene Monate: ihr Durchschnitt wurde auf zwölf Monate
            hochgerechnet.
          </p>
        )}
      </section>
      <section className="vcomp" aria-labelledby="freedom-assumptions">
        <div className="tbd-head">
          <h2 id="freedom-assumptions">Annahmen</h2>
          <InfoButton
            id="freedom-info-assumptions"
            label="Annahmen"
            open={info === 'assumptions'}
            onToggle={() => toggle('assumptions')}
          />
        </div>
        <InfoText id="freedom-info-assumptions" open={info === 'assumptions'}>
          <p>
            Sparrate vorbelegt: Ø {view.savingMonths} abgeschlossene Monate für Zukunft,
            Erstattungen gegengerechnet. Ungespeicherte Annahme; Rechnen erlaubt.
          </p>
          <p>
            Diese Annahmen werden nicht gespeichert und ändern keine Sparpläne. Der historische
            Soll-Pfad ist noch nicht eingerichtet. Das persönliche Zieljahr wird getrennt
            gespeichert.
          </p>
        </InfoText>
        <Field label="Sparrate pro Monat" error={error || undefined}>
          {({ id, describedBy, invalid }) => (
            <div className="amount-field amount-field-sm">
              <input
                type={hidden ? 'password' : 'text'}
                id={id}
                className="amount-input"
                inputMode="decimal"
                autoComplete="off"
                value={saving}
                onChange={(e) => setSaving(e.target.value)}
                onBlur={commitSaving}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitSaving();
                  }
                }}
                aria-describedby={describedBy}
                aria-invalid={invalid}
              />
              <span className="amount-cur" aria-hidden="true">
                €
              </span>
            </div>
          )}
        </Field>
        <Field label="Rendite nach Inflation">
          {({ id }) => (
            <Select
              id={id}
              value={String(returnBp)}
              onChange={(e) => setReturnBp(Number(e.target.value))}
            >
              {[0, 300, 400, 500, 600].map((bp) => (
                <option key={bp} value={bp}>
                  {bp / 100} % p. a.
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="kv">
          <span>Ziel erreicht</span>
          <strong data-testid="freedom-done">
            {projection
              ? projection.doneMonth
                ? monthText(projection.doneMonth)
                : 'Nicht innerhalb von 60 Jahren'
              : '—'}
          </strong>
        </div>
        {projection && (
          <>
            <div className="kv">
              <span>in</span>
              <strong>
                {projection.months === null ? 'mehr als 60 Jahren' : `${projection.months} Monaten`}
              </strong>
            </div>
            <div className="kv">
              <span>{privateAmount('+100')} € Sparrate pro Monat</span>
              <strong>
                {projection.monthsEarlier !== null
                  ? `${projection.monthsEarlier} Monate früher`
                  : projection.monthsWithExtra !== null
                    ? `Ziel in ${projection.monthsWithExtra} Monaten`
                    : 'Nicht innerhalb von 60 Jahren'}
              </strong>
            </div>
          </>
        )}
        {!saving.trim() && (
          <p className="vnote">
            Gib deine angenommene Sparrate ein, um ab heute zu rechnen. Auch 0 ist möglich.
          </p>
        )}
        {goalRequest && <FreedomGoalForm request={goalRequest} rate={goalRate} />}
      </section>
      <section className="freedom-wide" aria-labelledby="freedom-way">
        <div className="head">
          <h2 id="freedom-way">Weg zum Ziel</h2>
          <span className="aside">
            {view.investedHistory ? 'Ist seit Okt. 2023 · ' : ''}Prognose ab heute · keine Garantie
          </span>
        </div>
        <p className="vnote">Kontenauswahl Stand heute · gilt auch für historische Bewertungen.</p>
        {(projection && view.targetCents !== null) || view.investedHistory ? (
          <FreedomChart
            projection={projection}
            target={view.targetCents !== null && view.targetCents > 0 ? view.targetCents : null}
            startMonth={view.asOf.slice(0, 7)}
            history={view.investedHistory}
            goalYear={goalYear}
          />
        ) : (
          <p className="vnote">
            {reason || error || 'Die Prognose beginnt nach Eingabe einer Sparrate.'}
          </p>
        )}
        {!projection && view.investedHistory && (
          <p className="vnote">
            {reason || error || 'Die Prognose beginnt nach Eingabe einer Sparrate.'}
          </p>
        )}
      </section>
      <details className="freedom-wide freedom-data" id="freedom-expenses">
        <summary>Woher die Jahresausgaben kommen</summary>
        {view.months.length ? (
          <table className="kv-table">
            <caption>Bedarf und Wunsch · abgeschlossene Budgetmonate</caption>
            <thead>
              <tr>
                <th>Monat</th>
                <th>Nettoausgaben</th>
                <th>Quelle</th>
              </tr>
            </thead>
            <tbody>
              {view.months.map((m) => (
                <tr key={m.month}>
                  <td>{monthText(m.month)}</td>
                  <td>
                    {m.consumptionCents !== null && Number.isSafeInteger(m.consumptionCents)
                      ? eur(m.consumptionCents)
                      : 'unbekannt'}
                  </td>
                  <td>
                    <AppLink to="/plan/monat" search={{ monat: m.month }}>
                      Budget öffnen
                    </AppLink>
                    <AppLink
                      to="/konten/buchungen"
                      search={{ von: `${m.month}-01`, bis: lastDayOfMonth(m.month) }}
                    >
                      Buchungen öffnen
                    </AppLink>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="vnote">Noch keine abgeschlossenen Budgetmonate.</p>
        )}
      </details>
      <section
        className="freedom-wide"
        id="freedom-accounts"
        aria-labelledby="freedom-account-title"
      >
        <div className="head">
          <h2 id="freedom-account-title">Investiert: Quellkonten</h2>
          <span className="aside">Ausgewählte Anlagebasis · in Euro</span>
        </div>
        {view.accounts.length ? (
          <table className="kv-table">
            <caption>Anlagekonten am {longDay(view.asOf)}</caption>
            <thead>
              <tr>
                <th>Konto</th>
                <th>Wert</th>
                <th>Bewertung</th>
              </tr>
            </thead>
            <tbody>
              {view.accounts.map((a) => (
                <tr key={a.id}>
                  <td>
                    <AppLink to={`/konten/${encodeURIComponent(a.id)}`}>{a.name}</AppLink>
                  </td>
                  <td>{a.valueCents === null ? 'unbekannt' : eur(a.valueCents)}</td>
                  <td>
                    {a.missingPrice ? 'Kurs fehlt' : ''}
                    {a.missingFxCurrencies.length
                      ? ` Wechselkurs fehlt: ${a.missingFxCurrencies.join(', ')}`
                      : ''}
                    {a.valueCents !== null
                      ? 'bekannt'
                      : !a.missingPrice && !a.missingFxCurrencies.length
                        ? 'Sicherer Rechenbereich überschritten'
                        : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="vnote">Noch keine Anlagekonten.</p>
        )}
        <Button
          variant="ghost"
          onClick={() => {
            setSaving(defaultSaving);
            setReturnBp(view.defaultRealReturnBp);
          }}
        >
          Annahmen zurücksetzen
        </Button>
      </section>
    </>
  );
}
