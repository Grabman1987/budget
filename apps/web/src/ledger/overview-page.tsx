import { ClosedAccountDisclosure } from './closed-account-disclosure';
import {
  Button,
  CircleNumber,
  cx,
  maskMoneyText,
  useAmountPrivacy,
  useIsPhone,
  StatHero,
} from '@budget/ui';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  TriangleAlert,
  Check,
  ChevronDown,
  ChevronUp,
  Pencil,
  Plus,
  MoreHorizontal,
  GripVertical,
} from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { KONTEN_META } from '../nav/pages';
import { AppLink } from '../shell/app-link';
import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import { KontenFrame } from './konten-frame';
import { AccountCheckMark } from './account-check-mark';
import { KontenMenu } from './konten-menu';
import { AccountFormPanel } from './account-form';
import { useOrderedAccounts, useReorder } from './account-order';
import { BankBalance } from './bank-balance';
import { eur, longDay, nativeCurrency, valuedCurrency } from './format';
import { ACCOUNT_TYPE_LABEL, accountValueEur, valuationMissingText } from './labels';
import { MiniLine } from './mini-line';
import {
  accountCheck,
  accountOverviewPresentation,
  overviewModel,
  seriesChange,
  utilisation,
  type GroupView,
} from './overview-model';
import { accountsQuery, seriesBatchQuery } from './queries';
import { EmptyNote, ErrorNote, LoadingNote } from './states';
import { treePositionsQuery, treeValues, type TreeValue } from './tree-values';
import { ValuationSourceHint, type ValuationSource } from './valuation-hint';
import type { AccountRow, AccountSeriesBatch, AccountSeriesDayQuality, SeriesPoint } from './types';
import { isManuallyValued, ValueTableDialog } from './value-table';
import './overview.css';

const WINDOW_DAYS = 30;
const CHECK_LABEL: Record<string, string> = {
  checked: 'geprüft',
  due: 'Fällig',
  unreviewed: 'Offen',
  inactive: 'Noch kein Prüfstand',
  unsupported: 'Prüfung nicht unterstützt',
  unavailable: 'Prüfstatus nicht verfügbar',
};

/** Match the existing tree's cash presentation; no money is recalculated here. */
export function overviewValuationSources(
  accounts: ReadonlyArray<
    Pick<AccountRow, 'id' | 'type' | 'closedAt' | 'referenceAccountId' | 'valuationSources'>
  >,
) {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const mapped = new Map(
    accounts.map((account) => [account.id, [...(account.valuationSources ?? [])]]),
  );
  for (const depot of accounts) {
    if (!['brokerage', 'crypto'].includes(depot.type) || depot.closedAt) continue;
    const own = depot.valuationSources ?? [];
    mapped.set(
      depot.id,
      own.filter((source) => source.securityId !== null),
    );
    const linked = depot.referenceAccountId ? byId.get(depot.referenceAccountId) : undefined;
    if (linked && !linked.closedAt && !['brokerage', 'crypto'].includes(linked.type))
      mapped.set(linked.id, [
        ...(mapped.get(linked.id) ?? []),
        ...own.filter((source) => source.securityId === null),
      ]);
  }
  return mapped;
}

/** Group sums also contain unlinked depot cash whose amount can be unknown. */
export function overviewGroupValuationSources(
  accounts: ReadonlyArray<Pick<AccountRow, 'id' | 'valuationSources'>>,
  sourcesByRow: ReadonlyMap<string, ValuationSource[]>,
) {
  const mappedCashAccounts = new Set(
    [...sourcesByRow.values()].flatMap((sources) =>
      sources.filter((source) => source.securityId === null).map((source) => source.accountId),
    ),
  );
  return accounts.flatMap((account) => [
    ...(sourcesByRow.get(account.id) ?? []),
    ...(mappedCashAccounts.has(account.id)
      ? []
      : (account.valuationSources?.filter((source) => source.securityId === null) ?? [])),
  ]);
}

/** Operational account figures; valuation/group producers and all write controllers stay shared. */
export function OverviewPage() {
  useAmountPrivacy();
  const phone = useIsPhone();
  const accounts = useQuery(accountsQuery());
  const [creating, setCreating] = useState(false);
  const [ordering, setOrdering] = useState(false);
  const [valuing, setValuing] = useState(false);
  const ordered = useOrderedAccounts(accounts.data?.accounts);
  const positions = useQuery(treePositionsQuery(ordered.accounts));
  const valuesLoading = positions.isPending && treePositionsQuery(ordered.accounts).enabled;
  const values =
    ordered.accounts && !positions.isError
      ? treeValues(ordered.accounts, positions.data)
      : undefined;
  const model = ordered.accounts ? overviewModel(ordered.accounts, values) : undefined;
  const presentation = model ? accountOverviewPresentation(model) : undefined;
  const sourcesByRow = overviewValuationSources(presentation?.visible ?? []);
  const asOf = accounts.data?.asOf;
  const series = useQuery({
    ...seriesBatchQuery(WINDOW_DAYS, { ...(asOf ? { asOf } : {}), quality: true }),
    enabled: Boolean(asOf && presentation?.visible.length),
  });
  const actions = (
    <div className="overview-actions">
      {REDESIGN_ENABLED && (
        <AppLink className="btn btn-ghost overview-bookings-link" to="/konten/buchungen">
          Alle Buchungen
        </AppLink>
      )}
      {presentation && presentation.visible.length > 0 && (
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={ordering}
          onClick={() => setOrdering(!ordering)}
        >
          {ordering ? (
            <Check size={16} strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Pencil size={16} strokeWidth={1.75} aria-hidden="true" />
          )}
          {ordering ? 'Fertig' : 'Reihenfolge ändern'}
        </Button>
      )}
      {asOf &&
        presentation &&
        presentation.visible.filter((account) => isManuallyValued(account, asOf)).length > 1 && (
          <Button size="sm" variant="ghost" onClick={() => setValuing(true)}>
            Werte aktualisieren
          </Button>
        )}
      <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
        <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
        Konto anlegen
      </Button>
      {REDESIGN_ENABLED && <Link to="/vermoegen/nettovermoegen">Vermögen ansehen</Link>}
      {REDESIGN_ENABLED && asOf && <span className="kmeta">Stand {longDay(asOf)}</span>}
    </div>
  );
  return (
    <KontenFrame meta={KONTEN_META} view="overview" sourceDay={asOf}>
      <div
        className={cx(
          'kview account-overview-577',
          REDESIGN_ENABLED && 'account-overview-redesign',
        )}
        data-redesign={REDESIGN_ENABLED ? 'account-overview' : undefined}
      >
        {REDESIGN_ENABLED && !ordering ? (
          <KontenMenu
            className={cx('overview-actions-menu', !phone && 'has-label')}
            label="Kontenaktionen"
            icon={<MoreHorizontal size={20} aria-hidden="true" />}
            iconOnly={phone}
          >
            {actions}
          </KontenMenu>
        ) : (
          actions
        )}
        {accounts.isPending && <LoadingNote what="Konten" />}
        {accounts.isError && (
          <ErrorNote what="Konten" error={accounts.error} onRetry={() => void accounts.refetch()} />
        )}
        {REDESIGN_ENABLED && positions.isError && (
          <ErrorNote
            what="Depotwerte"
            error={positions.error}
            onRetry={() => void positions.refetch()}
          />
        )}
        {model && presentation && (
          <>
            <OverviewLead
              presentation={presentation}
              asOf={asOf}
              sourcesByRow={sourcesByRow}
              loading={valuesLoading}
            />
            {!REDESIGN_ENABLED && ordered.accounts && asOf && (
              <ClosedAccountDisclosure accounts={ordered.accounts} asOf={asOf} />
            )}
            {presentation.visible.length === 0 ? (
              <EmptyNote>
                Keine offenen Konten. Lege ein Konto an, um hier Saldo und Prüfstand zu sehen.
              </EmptyNote>
            ) : (
              <>
                {series.isError && (
                  <ErrorNote
                    what="Kontoverläufe"
                    error={series.error}
                    onRetry={() => void series.refetch()}
                  />
                )}
                <section className="overview-accounts" aria-labelledby="accts-title">
                  <h2 id="accts-title" className="sr-only">
                    Offene Konten nach Gruppe
                  </h2>
                  <table className={cx('ktable', 'overview-table', ordering && 'is-ordering')}>
                    <caption className="sr-only">
                      Offene Konten mit Prüfstand, Verlauf der letzten 30 Tage und EUR-Wert
                    </caption>
                    <colgroup>
                      {REDESIGN_ENABLED && <col className="overview-col-details" />}
                      <col />
                      <col className="overview-col-check" />
                      <col className="overview-col-line" />
                      <col className="overview-col-value" />
                      {!REDESIGN_ENABLED && <col className="overview-col-details" />}
                      {ordering && <col className="overview-col-order" />}
                    </colgroup>
                    <thead>
                      <tr>
                        {REDESIGN_ENABLED && (
                          <th scope="col">
                            <span className="sr-only">Details</span>
                          </th>
                        )}
                        <th scope="col">Konto</th>
                        <th scope="col">{REDESIGN_ENABLED ? 'Prüfung' : 'Prüfstand'}</th>
                        <th scope="col">30 Tage</th>
                        <th scope="col" className="overview-row-value">
                          {REDESIGN_ENABLED ? 'Saldo' : 'Wert in EUR'}
                        </th>
                        {!REDESIGN_ENABLED && (
                          <th scope="col">
                            <span className="sr-only">Details</span>
                          </th>
                        )}
                        {ordering && (
                          <th scope="col">
                            <span className="sr-only">Reihenfolge</span>
                          </th>
                        )}
                      </tr>
                    </thead>
                    {model.groups.map((group, index) => (
                      <tbody key={group.group.id}>
                        <OverviewGroup
                          group={group}
                          index={index + 1}
                          values={values}
                          loading={valuesLoading}
                          series={series.data}
                          seriesLoading={series.isPending}
                          ordering={ordering}
                          related={presentation.related}
                          sourcesByRow={sourcesByRow}
                          onReorder={(ids) => ordered.save(group.group.id, ids)}
                        />
                      </tbody>
                    ))}
                  </table>
                </section>
              </>
            )}
            {REDESIGN_ENABLED && ordered.accounts && asOf && (
              <ClosedAccountDisclosure accounts={ordered.accounts} asOf={asOf} />
            )}
          </>
        )}
      </div>
      {valuing && accounts.data && (
        <ValueTableDialog
          accounts={accounts.data.accounts}
          today={accounts.data.asOf}
          onClose={() => setValuing(false)}
        />
      )}
      <AccountFormPanel open={creating} onClose={() => setCreating(false)} />
    </KontenFrame>
  );
}

/** The shared hint is reused with presentation-only masking of every editable source label. */
function OverviewValueSource({
  sources,
  label,
}: {
  sources: ReadonlyArray<ValuationSource> | undefined;
  label: string;
}) {
  useAmountPrivacy();
  return (
    <ValuationSourceHint
      label={maskMoneyText(label)}
      sources={sources?.map((source) => ({
        ...source,
        name: source.name === null ? null : maskMoneyText(source.name),
        source: source.source === null ? null : maskMoneyText(source.source),
        fx: {
          ...source.fx,
          source: source.fx.source === null ? null : maskMoneyText(source.fx.source),
        },
      }))}
    />
  );
}

function OverviewLead({
  presentation,
  asOf,
  sourcesByRow,
  loading,
}: {
  presentation: ReturnType<typeof accountOverviewPresentation>;
  asOf: string | undefined;
  sourcesByRow: ReadonlyMap<string, ValuationSource[]>;
  loading: boolean;
}) {
  const budget = presentation.budget;
  const value = budget ? budget.sumCents : 0;
  return (
    <section className="overview-lead" aria-labelledby="overview-lead-title">
      <StatHero label="Saldo Budget-Konten" headingId="overview-lead-title">
        <span
          className="overview-lead-value"
          data-testid="budget-accounts-balance"
          aria-busy={value === null && loading}
        >
          {value === null
            ? loading
              ? 'Wird geladen …'
              : 'Nicht verfügbar'
            : `${budget?.sumApprox ? '≈ ' : ''}${eur(value)}`}
          <OverviewValueSource
            sources={budget ? overviewGroupValuationSources(budget.accounts, sourcesByRow) : []}
            label="Saldo Budget-Konten"
          />
        </span>
      </StatHero>
      <div className="overview-lead-links">
        <Link to="/konten/pruefen">
          {presentation.checked} von {presentation.visible.length}
          {REDESIGN_ENABLED ? ' geprüft' : ' Konten geprüft'}
          {REDESIGN_ENABLED && presentation.visible.length > 0 && (
            <span className="overview-review-track" aria-hidden="true">
              {presentation.visible.map((account) => (
                <span key={account.id} data-review-state={accountCheck(account).state} />
              ))}
            </span>
          )}
        </Link>
        <AppLink to="/konten/abgleichen">Alle Konten abgleichen</AppLink>
        {!REDESIGN_ENABLED && <Link to="/vermoegen/nettovermoegen">Vermögen ansehen</Link>}
        {!REDESIGN_ENABLED && asOf && <span>Stand {longDay(asOf)}</span>}
      </div>
      {presentation.reviewUnavailable > 0 && (
        <p role="status">
          Prüfstatus für {presentation.reviewUnavailable}{' '}
          {presentation.reviewUnavailable === 1 ? 'Konto' : 'Konten'} nicht verfügbar.
        </p>
      )}
      {value === null && budget && (
        <p role="status">
          {valuationMissingText({
            missingFxCurrencies: [
              ...new Set(budget.accounts.flatMap((a) => a.missingFxCurrencies)),
            ],
            missingPriceSecurityIds: [
              ...new Set(budget.accounts.flatMap((a) => a.missingPriceSecurityIds)),
            ],
          })}
        </p>
      )}
    </section>
  );
}

function OverviewGroup({
  group,
  index,
  values,
  loading,
  series,
  seriesLoading,
  related,
  sourcesByRow,
  ordering,
  onReorder,
}: {
  group: GroupView;
  index: number;
  values: ReadonlyMap<string, TreeValue> | undefined;
  loading: boolean;
  series: AccountSeriesBatch | undefined;
  seriesLoading: boolean;
  related: ReadonlyMap<string, AccountRow[]>;
  sourcesByRow: ReadonlyMap<string, ValuationSource[]>;
  ordering: boolean;
  onReorder: (ids: string[]) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const hidden = REDESIGN_ENABLED && collapsed && !ordering;
  const reviewCounts = new Map<string, number>();
  for (const account of group.accounts) {
    const state = accountCheck(account).state;
    reviewCounts.set(state, (reviewCounts.get(state) ?? 0) + 1);
  }
  const reviewSummary = [
    ['due', 'fällig'],
    ['unreviewed', 'offen'],
    ['inactive', 'noch nie'],
    ['unsupported', 'Prüfung nicht unterstützt'],
    ['unavailable', 'Prüfstatus nicht verfügbar'],
  ]
    .filter(([state]) => reviewCounts.has(state!))
    .map(([state, label]) => `${reviewCounts.get(state!)} ${label}`)
    .join(' · ');
  const policies = new Set(group.accounts.map((a) => a.reviewStatus?.policy));
  const policy =
    policies.size === 1 && policies.has('14-days')
      ? 'alle 14 Tage'
      : policies.size === 1 && policies.has('calendar-month')
        ? 'monatlich'
        : 'je Konto';
  const names = new Map(group.accounts.map((a) => [a.id, maskMoneyText(a.name)]));
  const reorder = useReorder(
    group.accounts.map((a) => a.id),
    onReorder,
    (id) => names.get(id) ?? '',
  );
  return (
    <>
      <tr className="kgroup overview-group" id={`kg-${group.group.id}`}>
        <th scope="rowgroup" colSpan={3} style={REDESIGN_ENABLED ? { height: 'auto' } : undefined}>
          {REDESIGN_ENABLED ? (
            <button
              type="button"
              className="overview-group-toggle"
              aria-expanded={!hidden}
              disabled={ordering}
              onClick={() => setCollapsed(!collapsed)}
            >
              {hidden ? (
                <ChevronUp size={16} aria-hidden="true" />
              ) : (
                <ChevronDown size={16} aria-hidden="true" />
              )}
              <span className="grp-title">{group.group.title}</span>{' '}
              <span className="overview-group-review">
                <span className="overview-group-policy">Prüfung {policy}</span>
                {reviewSummary && ` · ${reviewSummary}`}
              </span>
            </button>
          ) : (
            <>
              <CircleNumber n={index} size="sm" />
              <span className="grp-title">{group.group.title}</span>
            </>
          )}
          {ordering && reorder.status}
        </th>
        {REDESIGN_ENABLED && <td />}
        <td className="kc-num overview-row-value">
          <span className="overview-group-amount" data-testid="account-group-value">
            {group.sumCents === null ? '–' : `${group.sumApprox ? '≈ ' : ''}${eur(group.sumCents)}`}
          </span>
          <OverviewValueSource
            sources={overviewGroupValuationSources(group.accounts, sourcesByRow)}
            label={group.group.title}
          />
        </td>
        {!REDESIGN_ENABLED && <td />}
        {ordering && <td />}
      </tr>
      {!hidden &&
        group.accounts.map((a) => (
          <OverviewAccount
            key={a.id}
            account={a}
            value={values?.get(a.id)}
            useTreeValues={values !== undefined}
            loading={loading}
            sources={sourcesByRow.get(a.id)}
            related={related.get(a.id) ?? []}
            points={series?.series[a.id]?.points ?? []}
            quality={series?.quality?.[a.id]}
            seriesLoading={seriesLoading}
            ordering={ordering}
            rowProps={reorder.rowProps(a.id)}
            controls={reorder.controls(a.id)}
          />
        ))}
    </>
  );
}

function OverviewAccount({
  account: a,
  value: shown,
  useTreeValues,
  loading,
  sources,
  related,
  points,
  quality,
  seriesLoading,
  ordering,
  rowProps,
  controls,
}: {
  account: AccountRow;
  value: TreeValue | undefined;
  useTreeValues: boolean;
  loading: boolean;
  sources: ValuationSource[] | undefined;
  related: AccountRow[];
  points: ReadonlyArray<SeriesPoint>;
  quality: Readonly<Record<string, AccountSeriesDayQuality>> | undefined;
  seriesLoading: boolean;
  ordering: boolean;
  rowProps: ReturnType<ReturnType<typeof useReorder>['rowProps']>;
  controls: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailId = useId();
  const checkId = useId();
  const name = maskMoneyText(a.name);
  const value = useTreeValues ? (shown?.cents ?? null) : accountValueEur(a);
  const check = accountCheck(a);
  const delta =
    points.length > 1 && points.every((p) => quality?.[p.date]?.known === true)
      ? seriesChange(points)
      : null;
  const util = utilisation(a);
  const detailControl = (
    <td className="overview-row-details">
      <Button
        size="sm"
        variant="ghost"
        aria-controls={detailId}
        aria-expanded={expanded}
        aria-label={`Details zu ${name}`}
        title={`Details zu ${name}`}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? (
          <ChevronUp size={16} aria-hidden="true" />
        ) : REDESIGN_ENABLED ? (
          <GripVertical size={16} aria-hidden="true" />
        ) : (
          <ChevronDown size={16} aria-hidden="true" />
        )}
      </Button>
    </td>
  );
  return (
    <>
      <tr
        {...rowProps}
        className={cx(rowProps.className, 'krow', 'overview-account-row')}
        data-account-id={a.id}
      >
        {REDESIGN_ENABLED && detailControl}
        <th scope="row" colSpan={2} className="overview-row-name">
          <Link
            className="overview-account-link"
            to="/konten/$id"
            params={{ id: a.id }}
            aria-describedby={checkId}
          >
            <span>
              <span className="kname">{name}</span>
              {related.length > 0 && (
                <span
                  className="overview-platform-mark"
                  title="Depot und Verrechnungskonto sind verknüpft"
                >
                  Plattform
                </span>
              )}
            </span>{' '}
            <span
              id={checkId}
              data-review-state={check.state}
              className={cx('kcheck', 'overview-check', check.stale && 'is-due is-stale')}
            >
              {!REDESIGN_ENABLED && check.stale && (
                <TriangleAlert size={16} strokeWidth={1.75} aria-hidden="true" />
              )}
              {REDESIGN_ENABLED ? (
                <AccountCheckMark account={a} />
              ) : (
                (CHECK_LABEL[check.state] ?? CHECK_LABEL['unavailable'])
              )}
            </span>
          </Link>
        </th>
        <td className="overview-row-line">
          {seriesLoading ? (
            <span className="overview-line-empty">Verlauf lädt …</span>
          ) : (
            <MiniLine
              points={points}
              currency={a.currency}
              days={WINDOW_DAYS}
              requireQuality
              quality={quality}
              label={name}
            />
          )}
        </td>
        <td className={cx('kc-num', 'overview-row-value', value !== null && value < 0 && 'is-neg')}>
          <span data-testid="account-value">
            {value === null
              ? loading
                ? 'Wird geladen …'
                : 'Nicht verfügbar'
              : `${shown?.approx ? '≈ ' : ''}${eur(value)}`}
          </span>
        </td>
        {!REDESIGN_ENABLED && detailControl}
        {ordering && <td className="overview-row-order">{controls}</td>}
      </tr>
      {expanded && (
        <tr className="overview-detail">
          <td colSpan={ordering ? 6 : 5} id={detailId}>
            <dl className="overview-detail-facts">
              <div>
                <dt>Kontotyp</dt>
                <dd>
                  {ACCOUNT_TYPE_LABEL[a.type]} · {a.currency}
                </dd>
              </div>
              <div>
                <dt>Prüfstand</dt>
                <dd className={check.stale ? 'is-stale' : undefined}>{check.text}</dd>
              </div>
              {a.reviewStatus?.dueOn && (
                <div>
                  <dt>Nächste Prüffrist bei Aktivität</dt>
                  <dd>{longDay(a.reviewStatus.dueOn)}</dd>
                </div>
              )}
              <div>
                <dt>Buchungssaldo</dt>
                <dd>
                  {maskMoneyText(valuedCurrency(a.balanceCents, a.currency, a.cashValuation))}
                </dd>
              </div>
              <div>
                <dt>Vorgemerkt</dt>
                <dd>
                  {a.pendingCount} Buchungen ·{' '}
                  {maskMoneyText(valuedCurrency(a.unclearedCents, a.currency, a.pendingValuation))}
                </dd>
              </div>
              <div>
                <dt>Veränderung im Verlauf</dt>
                <dd>
                  {delta === null
                    ? seriesLoading
                      ? 'Wird geladen …'
                      : 'Nicht verfügbar'
                    : nativeCurrency(delta, a.currency, true)}
                </dd>
              </div>
              {shown?.cashCents != null && (
                <div>
                  <dt>Zusätzliches Cash im Depot (in Gruppensumme)</dt>
                  <dd>{eur(shown.cashCents)}</dd>
                </div>
              )}
              {value === null && (
                <div>
                  <dt>Bewertung</dt>
                  <dd>{valuationMissingText(a)}</dd>
                </div>
              )}
              {util !== null && a.creditLimitCents !== null && (
                <div>
                  <dt>Kreditrahmen</dt>
                  <dd>
                    {Math.round(util * 100)} % von {nativeCurrency(a.creditLimitCents, a.currency)}
                  </dd>
                </div>
              )}
            </dl>
            <OverviewValueSource sources={sources} label={name} />
            {related.length > 0 && (
              <p className="overview-platform-links">
                Plattformzuordnung:{' '}
                {related.map((other) => (
                  <Link key={other.id} to="/konten/$id" params={{ id: other.id }}>
                    {maskMoneyText(other.name)}
                  </Link>
                ))}
                <span>Jedes Konto bleibt einmal in seiner Gruppe enthalten.</span>
              </p>
            )}
            <BankBalance account={{ ...a, name }} />
            {seriesLoading ? (
              <span className="overview-line-empty">Verlauf lädt …</span>
            ) : (
              <MiniLine
                points={points}
                currency={a.currency}
                days={WINDOW_DAYS}
                requireQuality
                quality={quality}
                label={name}
                table
              />
            )}
          </td>
        </tr>
      )}
    </>
  );
}
