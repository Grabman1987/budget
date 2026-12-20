import {
  cents,
  compareLiquidity,
  parseAmount,
  type LiquidityPlan,
  type LiquidityHorizon,
} from '@budget/domain';
import {
  Amount,
  AmountInput,
  Button,
  Field,
  Select,
  TextInput,
  WideDialog,
  maskMoneyText,
  useAmountPrivacy,
  ChartSvg,
  AxisLine,
  Graticule,
  StepLine,
  XTicks,
  LineLegend,
  type Point,
} from '@budget/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { chartPoints } from '../charts/tooltip-data';
import { useElementWidth } from '../charts/use-element-width';
import { longDay, shortDay } from '../ledger/format';
import { ErrorNote, LoadingNote, EmptyNote } from '../ledger/states';
import { AppLink } from '../shell/app-link';
import { kfmt, yTicks } from '../wealth/networth-model';
import { whatIfQuery } from './liquidity-api';
import { ReportTable } from './report-table';

export function LiquidityWhatIf({ horizon }: { horizon: LiquidityHorizon }) {
  const [open, setOpen] = useState(false);
  const query = useQuery({ ...whatIfQuery(horizon), enabled: open });
  const plan = query.data?.plan;
  return (
    <details className="card repay-invest rf-wide" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Was wäre, wenn?</summary>
      {open && (
        <div className="rf-tools-content">
          <div className="rf-card">
            {query.isPending ? (
              <LoadingNote what="Plandaten" />
            ) : query.isError ? (
              <ErrorNote
                what="Plandaten"
                error={query.error}
                onRetry={() => void query.refetch()}
              />
            ) : plan ? (
              <Comparison key={horizon + plan.points[0]!.day} plan={plan} />
            ) : (
              <EmptyNote>
                Die Prognosedaten sind unvollständig. Prüfe den Zeitraum, die Wechselkurse und die
                Zuordnung der Buchungen.
              </EmptyNote>
            )}
          </div>
        </div>
      )}
    </details>
  );
}

function readCents(text: string) {
  const parsed = parseAmount(text);
  return parsed.ok ? parsed.cents : NaN;
}

type Result = NonNullable<ReturnType<typeof compareLiquidity>>;
type Balance = Result['plan']['end'];
type Series = 'Plan' | 'Annahme' | 'Unterschied';

function Comparison({ plan }: { plan: LiquidityPlan }) {
  useAmountPrivacy();
  const first = plan.points[1]!.day;
  const last = plan.points.at(-1)!.day;
  const incomes = new Map(
    plan.rows.flatMap((r) => (r.incomeId ? [[r.incomeId, r.label] as const] : [])),
  );
  const savings = new Map(
    plan.rows.flatMap((r) => (r.savingsId ? [[r.savingsId, r.label] as const] : [])),
  );
  const initial = {
    incomeId: '',
    income: '',
    from: first,
    to: last,
    cost: '',
    costFrom: first,
    savingId: '',
    saving: '',
    savingFrom: first,
    purchase: '',
    day: first,
  };
  const [draft, set] = useState(initial);
  const [detail, show] = useState<{ series: Series; day: string } | null>(null);
  const [selected, select] = useState(last);
  const result = compareLiquidity(plan, {
    ...(draft.income
      ? {
          income: {
            id: draft.incomeId,
            from: draft.from,
            to: draft.to,
            cents: readCents(draft.income),
          },
        }
      : {}),
    ...(draft.cost ? { costs: { from: draft.costFrom, cents: readCents(draft.cost) } } : {}),
    ...(draft.saving
      ? { savings: { id: draft.savingId, from: draft.savingFrom, cents: readCents(draft.saving) } }
      : {}),
    ...(draft.purchase ? { purchase: { day: draft.day, cents: readCents(draft.purchase) } } : {}),
  });
  const amount = (key: 'income' | 'cost' | 'saving' | 'purchase', label: string) => (
    <AmountInput
      label={label}
      value={draft[key]}
      onChange={(value) => set({ ...draft, [key]: value })}
      showOperators={false}
    />
  );
  const date = (key: 'from' | 'to' | 'day' | 'costFrom' | 'savingFrom', label: string) => (
    <Field label={label}>
      {({ id }) => (
        <TextInput
          id={id}
          type="date"
          min={first}
          max={last}
          value={draft[key]}
          onChange={(e) => set({ ...draft, [key]: e.target.value })}
        />
      )}
    </Field>
  );
  const source = (
    key: 'incomeId' | 'savingId',
    label: string,
    options: Map<string, string>,
    placeholder: string,
  ) => (
    <Field label={label}>
      {({ id }) => (
        <Select
          id={id}
          value={draft[key]}
          onChange={(e) => set({ ...draft, [key]: e.target.value })}
        >
          <option value="">{placeholder}</option>
          {[...options].map(([value, name]) => (
            <option key={value} value={value}>
              {maskMoneyText(name)}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
  const cell = (series: Series, point: Balance | undefined, dated = true) =>
    point ? (
      <Button variant="ghost" onClick={() => show({ series, day: point.day })}>
        <Amount cents={cents(point.balanceCents)} />
        {dated && ' · ' + longDay(point.day)}
      </Button>
    ) : (
      'Kein Minus'
    );
  const index = plan.points.findIndex((p) => p.day === selected);
  return (
    <div className="repay-inputs">
      <p className="vnote">
        Annahme für die Budget-Konten von {longDay(plan.points[0]!.day)} bis {longDay(last)}. Mit
        geplanten Ereignissen, ohne Stellschrauben, Puffer und Kreditrahmen. Es wird nichts
        gespeichert.
      </p>
      <div className="repay-grid">
        <div className="repay-inputs">
          {incomes.size ? (
            <>
              {source('incomeId', 'Einkommensquelle', incomes, 'Quelle wählen')}
              {amount('income', 'Neuer Nettobetrag je Zahlung')}
              {date('from', 'Einkommen ab')}
              {date('to', 'Einkommen bis einschließlich')}
            </>
          ) : (
            <p>Keine offenen Einkommenszahlungen in Euro im Zeitraum.</p>
          )}
          {amount('cost', 'Monatliche Kosten (+ mehr, − weniger)')}
          {date('costFrom', 'Kosten ab')}
        </div>
        <div className="repay-inputs">
          {source(
            'savingId',
            'Sparen außerhalb der Budget-Konten',
            savings,
            'Zusätzliche Sparrate',
          )}
          {amount('saving', 'Neue monatliche Sparrate')}
          {date('savingFrom', 'Sparrate ab')}
          {amount('purchase', 'Einmalige Ausgabe')}
          {date('day', 'Tag der Ausgabe')}
        </div>
      </div>
      <p className="vnote">
        Leere Beträge lassen den Plan unverändert. Bestehende Zahlungen behalten ihre Termine. Neue
        monatliche Beträge gelten ab dem gewählten Tag, in kürzeren Monaten am Monatsende.
      </p>
      <div>
        <Button
          onClick={() => {
            set(initial);
            select(last);
            show(null);
          }}
        >
          Zurücksetzen
        </Button>
      </div>
      {!result ? (
        <p role="alert">
          Prüfe Beträge und Termine. Wähle für eine Änderung eine Quelle mit Zahlung im Zeitraum.
          Nur die Kostenänderung darf negativ sein.
        </p>
      ) : (
        <>
          <p role="status">
            {result.difference === 0 ? (
              'Der Endstand bleibt gegenüber dem heutigen Plan gleich.'
            ) : (
              <>
                Mit dieser Annahme beträgt der Unterschied zum geplanten Endstand{' '}
                <Button
                  variant="ghost"
                  onClick={() =>
                    show({
                      series: 'Unterschied',
                      day: last,
                    })
                  }
                >
                  <Amount tone="delta" cents={cents(result.difference)} />
                </Button>
                .
              </>
            )}
          </p>
          <ComparisonChart result={result} />
          <ReportTable
            scrollClassName="what-if-balances"
            caption="Plan und Annahme"
            regionLabel="Kontostände im Vergleich"
          >
            <thead>
              <tr>
                <th scope="col">Kontostand</th>
                <th scope="col">Plan</th>
                <th scope="col">Annahme</th>
              </tr>
            </thead>
            <tbody>
              {(
                [
                  ['Tiefster Stand', 'low'],
                  ['Endstand', 'end'],
                  ['Erster Tag im Minus', 'firstNegative'],
                ] as const
              ).map(([label, key]) => (
                <tr key={key}>
                  <th scope="row">{label}</th>
                  <td data-label="Plan">{cell('Plan', result.plan[key])}</td>
                  <td data-label="Annahme">{cell('Annahme', result.scenario[key])}</td>
                </tr>
              ))}
              <tr>
                <th scope="row">
                  <Field label="Tagesstand">
                    {({ id }) => (
                      <Select id={id} value={selected} onChange={(e) => select(e.target.value)}>
                        {plan.points.map((p) => (
                          <option key={p.day} value={p.day}>
                            {longDay(p.day)}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                </th>
                <td data-label="Plan">{cell('Plan', result.plan.points[index], false)}</td>
                <td data-label="Annahme">
                  {cell('Annahme', result.scenario.points[index], false)}
                </td>
              </tr>
            </tbody>
          </ReportTable>
          {detail && <Breakdown plan={plan} result={result} {...detail} close={() => show(null)} />}
        </>
      )}
    </div>
  );
}

function Breakdown({
  plan,
  result,
  series,
  day,
  close,
}: {
  plan: LiquidityPlan;
  result: Result;
  series: Series;
  day: string;
  close: () => void;
}) {
  const point =
    series === 'Unterschied'
      ? { day, balanceCents: result.difference }
      : (series === 'Plan' ? result.plan : result.scenario).points.find((p) => p.day === day)!;
  const rows = [
    ...(series === 'Unterschied' ? [] : plan.rows),
    ...(series === 'Plan'
      ? []
      : result.changes.map((r) => ({ ...r, label: 'Annahme · ' + r.label }))),
  ]
    .filter((row) => row.day <= point.day)
    .sort((a, b) => a.day.localeCompare(b.day));
  return (
    <WideDialog open onClose={close} title={series + ' bis ' + longDay(point.day)} focusableBody>
      <p>
        Kontostände enthalten die bisherigen Buchungen. Geplante Zahlungen und Annahmen sind keine
        Buchungen.
      </p>
      <ReportTable caption="Berechnung des Betrags" regionLabel="Buchungen und Annahmen">
        <thead>
          <tr>
            <th>Tag</th>
            <th>Herkunft</th>
            <th>Betrag</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td>{longDay(r.day)}</td>
              <th scope="row">
                {r.accountId || r.bookingId ? (
                  <AppLink
                    to="/konten/buchungen"
                    search={
                      r.bookingId ? { buchung: r.bookingId } : { konto: r.accountId, bis: r.day }
                    }
                  >
                    {maskMoneyText(r.label)}
                  </AppLink>
                ) : (
                  maskMoneyText(r.label)
                )}
              </th>
              <td>
                <Amount cents={cents(r.cents)} />
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th colSpan={2}>Summe</th>
            <td>
              <Amount cents={cents(point.balanceCents)} />
            </td>
          </tr>
        </tfoot>
      </ReportTable>
    </WideDialog>
  );
}

function ComparisonChart({ result }: { result: Result }) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const { plan, scenario } = result;
  const values = [...plan.points, ...scenario.points].map((p) => p.balanceCents / 100);
  const min = Math.min(0, ...values),
    max = Math.max(0, ...values);
  const x = (i: number) => 56 + ((width - 84) * i) / (plan.points.length - 1);
  const y = (v: number) => 180 - (160 * (v - min)) / (max - min || 1);
  const draw = (points: Balance[]): Point[] =>
    points.map((p, i) => [x(i), y(p.balanceCents / 100)]);
  return (
    <div ref={ref} className="rf-chart">
      {width > 0 && (
        <ChartSvg
          width={width}
          height={212}
          points={chartPoints(
            plan.points.map((p) => p.day),
            x,
            [
              { name: 'Heutiger Plan', values: plan.points.map((p) => p.balanceCents) },
              { name: 'Annahme', values: scenario.points.map((p) => p.balanceCents) },
            ],
          )}
          label="Täglicher Kontostand im Plan und mit Annahme. Tageswerte in der Tabelle darunter."
        >
          <Graticule
            x1={56}
            x2={width - 28}
            lines={yTicks(min, max).map((v) => ({ y: y(v), label: kfmt(v) }))}
          />
          <AxisLine x1={56} x2={width - 28} y={y(0)} />
          <StepLine kind="previous" points={draw(plan.points)} />
          <StepLine kind="forecast" points={draw(scenario.points)} />
          <XTicks
            y={202}
            ticks={[0, Math.floor(plan.points.length / 2), plan.points.length - 1].map((i) => ({
              x: x(i),
              label: shortDay(plan.points[i]!.day),
            }))}
          />
        </ChartSvg>
      )}
      <LineLegend
        items={[
          { kind: 'previous', label: 'Heutiger Plan' },
          { kind: 'forecast', label: 'Annahme' },
        ]}
      />
    </div>
  );
}
