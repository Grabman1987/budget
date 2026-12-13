import { useAmountPrivacy, ClassSwatch, Button, Segmented, cx, maskMoneyText } from '@budget/ui';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { TriangleAlert, Check, CircleCheck, ChevronDown, Plus } from 'lucide-react';
import { useState } from 'react';
import { eur, longDay } from '../ledger/format';
import { accountsQuery } from '../ledger/queries';
import { EmptyNote, ErrorNote, LoadingNote } from '../ledger/states';
import { PLAN_SPARZIELE } from '../nav/pages';
import { PageFrame } from '../pages/placeholder-page';
import { useMonth } from '../shell/use-month';
import { AppLink } from '../shell/app-link';
import { categoriesQuery, useBudgetWrite } from './use-category-writes';
import type { CategoryRow } from './api';
import { budgetQuery } from './budget-api';
import { CategoryIcon } from './category-icon';
import { fundGoalRate, type GoalView } from './goals-api';
import { GoalsProgress, goalsProgressReportQuery } from '../pages/goals-progress-report';
import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import type { GoalReportRow } from '../pages/goals-progress-model';
import {
  goalBar,
  goalGroups,
  goalLine,
  goalForecastLine,
  planSummary,
  type GoalGroup,
} from './goals-model';
import { GoalPanel, type GoalPanelState } from './goals-panel';
import { GoalsRedesign } from './goals-redesign';
import { CLASS_TEXT } from './plan-model';

/**
 * Plan › Sparziele: the goals as a parts list in two assemblies, "Offen" and "Erreicht". Under each
 * name a 6 px bar: the fill is what is saved (in the class hatch of the envelope), the ink tick the
 * target. Every figure comes from `/api/goals` (domain `goalProgress`); names link to shared history.
 */
export function GoalsPage() {
  useAmountPrivacy();
  const [month] = useMonth();
  const search = useSearch({ strict: false }) as { ansicht?: string };
  const navigate = useNavigate();
  const progress = REDESIGN_ENABLED && search.ansicht === 'fortschritt';
  const goals = useQuery(goalsProgressReportQuery(month));
  const budget = useQuery(budgetQuery(month));
  const income = budget.data ? eur(budget.data.summary.incomeCents) : '–';
  if (REDESIGN_ENABLED)
    return (
      <GoalsRedesign
        month={month}
        progress={progress}
        goals={goals.data?.goals}
        rows={goals.data?.rows}
        categories={goals.data?.categories.categories}
        accounts={goals.data?.accounts}
        pending={goals.isPending}
        fetching={goals.isFetching}
        error={goals.error}
        onRetry={() => void goals.refetch()}
      />
    );
  return (
    <PageFrame meta={PLAN_SPARZIELE} income={income}>
      <div className={cx('plan goals', REDESIGN_ENABLED && 'goals-v2')}>
        {REDESIGN_ENABLED && (
          <Segmented
            label="Zielansicht"
            options={[
              { value: 'ziele', label: 'Ziele' },
              { value: 'fortschritt', label: 'Fortschritt' },
            ]}
            value={progress ? 'fortschritt' : 'ziele'}
            onChange={(ansicht) =>
              void navigate({
                to: '.',
                search: ((previous: Record<string, unknown>) => ({
                  ...previous,
                  ansicht: ansicht === 'fortschritt' ? ansicht : undefined,
                })) as never,
              })
            }
          />
        )}
        {progress ? (
          <GoalsProgress month={month} />
        ) : (
          <>
            {(goals.isPending || goals.isFetching) && <LoadingNote what="Sparziele und Quellen" />}
            {goals.isError && (
              <ErrorNote
                what="Sparziele"
                error={goals.error}
                onRetry={() => void goals.refetch()}
              />
            )}
          </>
        )}
        {!progress && goals.data && (
          <GoalsBody
            key={month}
            month={month}
            goals={goals.data.goals}
            rows={goals.data.rows}
            sourceCategories={goals.data.categories.categories}
            sourceAccounts={goals.data.accounts}
            ready={!goals.isFetching && !goals.isError}
          />
        )}
      </div>
    </PageFrame>
  );
}

function GoalsBody({
  month,
  goals,
  rows,
  sourceCategories,
  sourceAccounts,
  ready,
}: {
  month: string;
  goals: GoalView[];
  rows: GoalReportRow[];
  sourceCategories: CategoryRow[];
  sourceAccounts: { id: string; name: string }[];
  ready: boolean;
}) {
  useAmountPrivacy();
  const tree = useQuery(categoriesQuery()).data;
  const categories = tree?.categories ?? [];
  const accounts = useQuery(accountsQuery()).data?.accounts ?? [];
  const [panel, setPanel] = useState<GoalPanelState>({ mode: 'closed' });
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set(['completed']));
  const catById = new Map(sourceCategories.map((c) => [c.id, c]));
  // Raw goals remain editor data; only uniquely proven source rows contribute money and actions.
  const proven = rows.flatMap((row) => (row.progress ? [row.progress] : []));
  const unknown = rows.filter((row) => !row.progress);
  const groups = goalGroups(proven);
  const open = panel.mode === 'edit' ? goals.find((g) => g.id === panel.id) : undefined;

  return (
    <>
      <div className="ptoolbar goals-toolbar">
        {ready && (
          <span className="goals-summary" data-testid="goals-summary">
            {goals.length === 0
              ? 'Noch keine Sparziele'
              : proven.length
                ? planSummary(proven)
                : 'Keine eindeutig belegten Zielstände'}
            {unknown.length > 0 && ` · ${unknown.length} ungeklärt`}
          </span>
        )}
        <span className="spacer" />
        <Button variant="primary" size="sm" onClick={() => setPanel({ mode: 'create' })}>
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
          Neues Sparziel
        </Button>
      </div>
      {ready &&
        (goals.length === 0 ? (
          <EmptyNote
            action={
              <Button size="sm" variant="ghost" onClick={() => setPanel({ mode: 'create' })}>
                Sparziel anlegen
              </Button>
            }
          >
            Ein Sparziel ordnet einer Kategorie oder einem Konto einen Betrag und ein Datum zu. Die
            Seite zeigt, wie viel monatlich nötig ist.
          </EmptyNote>
        ) : (
          <section className="ptable-wrap" aria-labelledby="goals-title">
            <h2 className="sr-only" id="goals-title">
              Sparziele im Überblick
            </h2>
            <table className="ptable">
              <caption className="sr-only">
                Sparziele mit Ziel, Gespart, Fehlt, Zieldatum und nötiger Monatsrate
              </caption>
              <thead>
                <tr>
                  <th className="tech col-pos" scope="col">
                    Pos.
                  </th>
                  <th className="tech col-name" scope="col">
                    Name
                  </th>
                  <th className="tech col-cat" scope="col">
                    Kategorie
                  </th>
                  <th className="tech col-num" scope="col">
                    Ziel
                  </th>
                  <th className="tech col-num" scope="col">
                    Gespart
                  </th>
                  <th className="tech col-num" scope="col">
                    Fehlt
                  </th>
                  <th className="tech col-date" scope="col">
                    Zieldatum
                  </th>
                  <th className="tech col-num" scope="col">
                    Nötige Rate
                  </th>
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => {
                  const isCollapsed = collapsed.has(g.key);
                  return [
                    <GroupRow
                      key={g.key}
                      group={g}
                      collapsed={isCollapsed}
                      onToggle={() =>
                        setCollapsed((c) => {
                          const next = new Set(c);
                          if (next.has(g.key)) next.delete(g.key);
                          else next.add(g.key);
                          return next;
                        })
                      }
                    />,
                    ...(isCollapsed
                      ? []
                      : g.rows.map((r, i) => (
                          <GoalRow
                            key={r.id}
                            goal={r}
                            pos={`${g.no}.${i + 1}`}
                            month={month}
                            category={r.categoryId ? catById.get(r.categoryId) : undefined}
                            accountName={sourceAccounts.find((a) => a.id === r.accountId)?.name}
                          />
                        ))),
                  ];
                })}
                {unknown.map((row) => (
                  <tr className="prow grow" key={row.id} data-goal-unknown>
                    <td className="col-pos">–</td>
                    <td className="col-name">
                      <AppLink
                        className="pname"
                        to={`/plan/sparziele/${row.id}`}
                        search={{ monat: month }}
                        state={{ planPanelDetailOpenedInApp: true }}
                      >
                        {maskMoneyText(row.name)}
                      </AppLink>
                    </td>
                    <td colSpan={6}>Fortschritt und Status nicht verfügbar. {row.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="plegend" aria-hidden="true">
              <span>
                <i className="lg-bar">
                  <i className="lg-fill" />
                </i>
                gespart
              </span>
              <span>
                <i className="lg-bar">
                  <i className="lg-tick" style={{ left: '100%' }} />
                </i>
                Ziel
              </span>
            </div>
          </section>
        ))}
      <GoalPanel
        month={month}
        state={panel}
        goal={open}
        categories={categories}
        groups={tree?.groups ?? []}
        accounts={accounts}
        onClose={() => setPanel({ mode: 'closed' })}
      />
    </>
  );
}

function GroupRow({
  group: g,
  collapsed,
  onToggle,
}: {
  group: GoalGroup;
  collapsed: boolean;
  onToggle: () => void;
}) {
  useAmountPrivacy();
  return (
    <tr className={cx('pgroup', collapsed && 'is-collapsed')} id={`grp-${g.key}`}>
      <td className="col-pos">
        <span className="grp-no">{g.no}</span>
      </td>
      <td className="col-name" colSpan={2}>
        <button type="button" className="grp-toggle" aria-expanded={!collapsed} onClick={onToggle}>
          <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="grp-title">{g.title}</span>
          <span className="grp-sub">
            {g.rows.length} {g.rows.length === 1 ? 'Sparziel' : 'Sparziele'}
          </span>
        </button>
      </td>
      <td className="col-num col-target" data-label="Ziel">
        {eur(g.totals.targetCents)}
      </td>
      <td className="col-num col-saved" data-label="Gespart">
        {eur(g.totals.savedCents)}
      </td>
      <td className="col-num col-missing" data-label="Fehlt">
        {eur(g.totals.remainingCents)}
      </td>
      <td className="col-date" />
      <td className="col-num col-rate" data-label="Nötige Rate">
        {g.key !== 'open' ? (
          <span className="muted">–</span>
        ) : g.rateIncomplete ? (
          <span className="muted">nicht vollständig</span>
        ) : (
          eur(g.totals.neededMonthlyCents)
        )}
        {g.key === 'open' && (
          <span className="goal-future-projection">
            <span>Nötige künftige Rate</span>
            <span data-testid="goal-future-rate-total">{eur(g.futureRateCents)}</span>
          </span>
        )}
      </td>
    </tr>
  );
}

function GoalRow({
  goal: g,
  pos,
  month,
  category,
  accountName,
}: {
  goal: GoalView;
  pos: string;
  month: string;
  category: CategoryRow | undefined;
  accountName: string | undefined;
}) {
  useAmountPrivacy();
  const write = useBudgetWrite();
  const bar = goalBar(g);
  const line = goalLine(g, month);
  const cls = category?.class ?? null;
  return (
    <tr
      className={cx('prow', 'grow', g.status === 'reached' && 'is-reached')}
      data-goal-tone={REDESIGN_ENABLED ? line.tone : undefined}
    >
      <td className="col-pos">
        <span className="pos">{pos}</span>
      </td>
      <td className="col-name">
        <AppLink
          className="pname"
          to={`/plan/sparziele/${g.id}`}
          search={{ monat: month }}
          state={{ planPanelDetailOpenedInApp: true }}
        >
          <span className="goal-name">{g.name}</span>
        </AppLink>
        <span className="pbar" aria-hidden="true">
          <i
            className={cx('pbar-fill', cls ? `hatch-${cls}` : 'hatch-bound')}
            style={{ width: `${bar.fill * 100}%` }}
          />
          <i className="pbar-tick" style={{ left: `${bar.tick * 100}%` }} />
        </span>
        <span className="pmeta" data-testid="goal-line">
          {line.tone === 'done' && <Check size={16} strokeWidth={1.75} aria-hidden="true" />}
          {line.tone === 'ok' && <CircleCheck size={16} strokeWidth={1.75} aria-hidden="true" />}
          {line.tone === 'warn' && (
            <TriangleAlert size={16} strokeWidth={1.75} aria-hidden="true" />
          )}
          {line.text}
        </span>
      </td>
      <td className="col-cat" data-label="Kategorie">
        {category ? (
          <span className="goal-cat">
            {!REDESIGN_ENABLED && <ClassSwatch kind={cls ?? 'bound'} />}
            <span>
              <CategoryIcon icon={category.icon} name={category.name} />
              {category.name}
            </span>
            {cls && <span className="env-class">{CLASS_TEXT[cls]}</span>}
          </span>
        ) : (
          <span className="goal-cat">
            <ClassSwatch kind="bound" />
            {accountName ? `Konto ${accountName}` : <span className="muted">nicht verknüpft</span>}
          </span>
        )}
      </td>
      <td className="col-num col-target" data-label="Ziel">
        {eur(g.targetCents)}
      </td>
      <td className="col-num col-saved" data-label="Gespart">
        {eur(g.savedCents)}
      </td>
      <td className="col-num col-missing" data-label="Fehlt">
        {g.remainingCents > 0 ? eur(g.remainingCents) : <span className="muted">{eur(0)}</span>}
      </td>
      <td className="col-date" data-label="Zieldatum">
        {g.targetDate ? longDay(g.targetDate) : <span className="muted">ohne Datum</span>}
      </td>
      <td className="col-num col-rate" data-label="Nötige Rate">
        {g.funding?.conflict ? (
          <span className="muted">Ziel abstimmen</span>
        ) : g.funding ? (
          eur(g.funding.monthlyCents)
        ) : g.neededMonthlyCents === null ? (
          <span className="muted">–</span>
        ) : (
          <span>{eur(g.neededMonthlyCents)} · künftig</span>
        )}
        <span className="goal-future-projection">
          <span>Nötige künftige Rate</span>
          <span data-testid="goal-future-rate">
            {g.neededMonthlyCents === null ? '–' : eur(g.neededMonthlyCents)}
          </span>
          <span data-testid="goal-future-line">{goalForecastLine(g, month).text}</span>
        </span>
        {g.funding && g.lifecycle?.state !== 'completed' && (
          <Button
            size="sm"
            variant="ghost"
            disabled={!!g.funding.conflict || g.funding.remainingCents <= 0}
            onClick={() =>
              void write(
                () => fundGoalRate(g.id, month, g.funding!.reviewToken),
                (result) =>
                  result.changedCount === 0
                    ? 'Die Rate ist bereits zugewiesen.'
                    : `${eur(result.assignedCents)} zugewiesen`,
              )
            }
          >
            Rate zuweisen
          </Button>
        )}
      </td>
    </tr>
  );
}
