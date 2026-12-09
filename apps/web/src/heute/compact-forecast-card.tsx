import { ActionLink, SectionCard, useAmountPrivacy } from '@budget/ui';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { expectedQuery } from '../expected/api';
import { eur, longDay } from '../ledger/format';
import { EmptyNote, ErrorNote, LoadingNote } from '../ledger/states';
import { LiquidityChart } from '../reports/liquidity-chart';
import { liquidityQuery } from '../reports/liquidity-api';
import { salaryDay } from '../reports/liquidity-selection';
import { AppLink } from '../shell/app-link';
import { HeuteForecastChart } from './compact-forecast-chart';
import { useMonth } from '../shell/use-month';
import { useBalancePeriod } from './use-balance-period';
import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import type { Heute } from './api';

/** Stand-today forecast: exactly the same read and unmodified series as the linked detail. */
export function CompactForecastCard({
  data,
  read,
  refreshing = false,
  overview = false,
  bare = false,
  returnTo,
}: {
  overview?: boolean;
  /** Detail page: the page already shows title and stand, the low point sits in the chart only. */
  bare?: boolean;
  returnTo?: string | undefined;
  data: Pick<Heute, 'forecast35d'> | undefined;
  /** Parent verified the selected month/period and rejected placeholder/error data. */
  refreshing?: boolean;
  read: Pick<UseQueryResult<Heute>, 'isPending' | 'isFetching' | 'isError'>;
}) {
  useAmountPrivacy();
  // A failed aggregate read must not suppress the independently usable canonical forecast.
  const savedSource = REDESIGN_ENABLED && !read.isError;
  const forecast = useQuery({ ...liquidityQuery('35d', []), enabled: !savedSource });
  const payments = useQuery(expectedQuery());
  const pending = savedSource
    ? read.isPending || (read.isFetching && !(refreshing && data))
    : forecast.isPending || forecast.isFetching;
  const view = pending
    ? undefined
    : savedSource
      ? data?.forecast35d
      : !forecast.isError
        ? forecast.data
        : undefined;
  const unavailable = view && 'unavailable' in view ? view.unavailable : undefined;
  const report = view && !('unavailable' in view) ? view.report : undefined;
  const salaryIds = new Set(
    (!payments.isFetching && !payments.isPending && !payments.isError ? (payments.data ?? []) : [])
      .filter((payment) => payment.incomeTypeId === 'income-salary')
      .map((payment) => payment.id),
  );
  const busy = pending || (savedSource && read.isFetching) || undefined;
  const body = (
    <>
      <p className={overview || bare ? 'sr-only' : 'heute-note'}>
        {view ? (
          <>Stand heute · {longDay(view.asOf)}</>
        ) : pending ? (
          'Stand wird noch geladen'
        ) : (
          'Stand nicht verfügbar'
        )}{' '}
        {savedSource && refreshing && view && '· wird aktualisiert '}· ohne Stellschrauben
        {' · Budget-Konten; Kreditkarten im Budget eingeschlossen, Reservekonten ausgeschlossen.'}
      </p>
      {report ? (
        overview ? (
          <HeuteForecastChart report={report} salaryDay={salaryDay(report, salaryIds)} />
        ) : (
          <LiquidityChart report={report} salaryDay={salaryDay(report, salaryIds)} compact />
        )
      ) : (
        <div className="rf-chart heute-forecast-state">
          {pending ? (
            <LoadingNote what="Kontoprognose" />
          ) : unavailable ? (
            <EmptyNote>{unavailable.message}</EmptyNote>
          ) : !savedSource && forecast.isError ? (
            <ErrorNote
              what="Kontoprognose"
              error={forecast.error}
              onRetry={() => void forecast.refetch()}
            />
          ) : savedSource && !view ? (
            <EmptyNote>Die gespeicherte 35-Tage-Prognose ist nicht verfügbar.</EmptyNote>
          ) : (
            <EmptyNote>Ohne Budget-Konto gibt es keine Kontoprognose.</EmptyNote>
          )}
        </div>
      )}
      <p
        className={`${report ? 'heute-forecast-low' : 'heute-forecast-low-state'}${overview || bare ? ' sr-only' : ''}`}
        data-day={report?.low?.day}
        data-cents={report?.low?.cents}
        aria-hidden={!report || undefined}
      >
        {report?.low ? (
          <>
            Tiefpunkt: <strong>{eur(report.low.cents)}</strong>
            {' · '}am {longDay(report.low.day)}
          </>
        ) : report ? (
          'Kein Tiefpunkt verfügbar.'
        ) : pending ? (
          'Tiefpunkt wird geladen.'
        ) : (
          'Tiefpunkt nicht verfügbar.'
        )}
      </p>
    </>
  );
  if (overview)
    return (
      <SectionCard
        no={2}
        title="Kontoprognose · Budget-Konten · 35 Tage"
        headingId="heute-forecast-title"
        link={<OverviewDetailsLink />}
        density="compact"
        className="hv-card hv-forecast"
        aria-busy={busy}
      >
        {body}
      </SectionCard>
    );
  return (
    <section
      className="heute-section heute-compact-forecast"
      aria-labelledby="heute-forecast-title"
      aria-busy={busy}
    >
      <div className="heute-compact-forecast-head">
        <h2 id="heute-forecast-title" className={bare ? 'sr-only' : undefined}>
          Kontoprognose · 35 Tage
        </h2>
        <DetailsLink von={returnTo} />
      </div>
      {body}
    </section>
  );
}

/** Straight to Plan › Prognose; the back button leads to where the user came from. */
function DetailsLink({ von, plain = false }: { von?: string | undefined; plain?: boolean }) {
  const target = {
    to: '/plan/prognose',
    search: { horizon: '35d', levers: '', ...(REDESIGN_ENABLED && von ? { von } : {}) },
    'aria-label': 'Details zur Kontoprognose für 35 Tage',
  };
  // On the overview the section card carries the link with its arrow; elsewhere it is a button.
  return plain ? (
    <ActionLink as={AppLink} {...target}>
      Details
    </ActionLink>
  ) : (
    <AppLink className="btn btn-ghost" {...target}>
      Details
    </AppLink>
  );
}

function OverviewDetailsLink() {
  const [month] = useMonth();
  const { period } = useBalancePeriod();
  return <DetailsLink plain von={`/?monat=${month}&period=${period}`} />;
}
