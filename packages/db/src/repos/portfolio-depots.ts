import { bankTransitReconciliation } from './bank-transfer-transit';
import { portfolioBenchmarks, type PortfolioBenchmarkSeries } from './portfolio-benchmarks';
import { cashValuer } from './cash-valuation';
import {
  ExchangeRateUnavailableError,
  benchmarkQuotesInEur,
  performanceReportSeries,
  depotIndexLine,
  periodWindow,
  shareBps,
  sumSeries,
  windowPerformance,
  type ReportQuote,
  type IndexPoint,
  type Period,
  type PerformanceInput,
  type Valuation,
  type WindowPerformance,
} from '@budget/domain';
import { and, asc, eq, isNull, lte } from 'drizzle-orm';
import { account, institution, price, security, valuation } from '../schema';
import { cashSeries, portfolioFlows, valuationSeries } from './portfolio';
import { firstDay, positionLines, ratesAsOf } from './portfolio-summary';
import type { Executor } from './types';

export interface DepotProduct {
  securityId: string;
  name: string;
  valueCents: number;
}

export interface DepotColumn {
  /** The investment account; `null` for the total over all depots. */
  accountId: string | null;
  name: string;
  /** Broker, crypto or P2P platform names of the account(s), alphabetical. */
  platforms: string[];
  valueCents: number;
  /** Share of the total value in basis points; the depot shares add up to 10 000. */
  shareBp: number;
  /** The window figures of this depot; `null` when the depot has no valued day in the window. */
  performance: WindowPerformance | null;
  /** Chained time-weighted level, 100 at the window start, at every month boundary. */
  index: IndexPoint[];
  products: DepotProduct[];
}

/** One day of a single depot: EUR value and the chained time-weighted level (100 at the start). */
export interface DepotHistoryPoint {
  date: string;
  valueCents: number;
  /** Paid in: value at the window start plus the net flows up to this day. */
  investedCents: number;
  /** Base 100; `null` where the depot has no positive capital to measure a return against. */
  index: number | null;
}

export interface DepotComparison {
  /** Daily value and return of the depot named in `options.historyFor`; omitted otherwise. */
  history?: DepotHistoryPoint[];
  cashReconciliation?: ReturnType<typeof bankTransitReconciliation>;
  asOf: string;
  period: Period;
  /** `null` while the portfolio has no history. */
  window: { from: string; to: string } | null;
  /** Comparison security: the largest position, as in `portfolioSummary`. */
  benchmark: { securityId: string; name: string } | null;
  /** The comparison security's level at the same boundaries; `null` without prices. */
  benchmarkIndex: IndexPoint[] | null;
  benchmarks: PortfolioBenchmarkSeries[];
  depots: DepotColumn[];
  total: DepotColumn | null;
}

/**
 * Depots side by side (report 4.1): one column per investment account holding securities in the
 * period, and the total. Each column reuses `valuationSeries`, `portfolioFlows` (securities-only
 * view) and `windowPerformance`, so the total equals `portfolioSummary(...).performance` of the
 * same period; nothing about returns is computed a second time.
 */
export function depotComparison(
  db: Executor,
  options: { today: string; period?: Period; historyFor?: string },
): DepotComparison {
  const today = periodWindow(options.period ?? '1J', options.today).to;
  const period = options.period ?? '1J';
  const accounts = db
    .select()
    .from(account)
    .where(
      and(
        isNull(account.deletedAt),
        eq(account.role, 'investment'),
        lte(account.openingDate, today),
      ),
    )
    .all();
  const historyStart = firstDay(db, today);
  const start =
    [historyStart, ...accounts.map((a) => a.openingDate)]
      .filter((d): d is string => d !== null)
      .sort()[0] ?? null;
  const lines = positionLines(db, today);
  const empty: DepotComparison = {
    cashReconciliation: bankTransitReconciliation(
      db,
      today,
      accounts.map((a) => a.id),
    ),
    asOf: today,
    period,
    window: null,
    benchmark: null,
    benchmarkIndex: null,
    benchmarks: [],
    depots: [],
    total: null,
  };
  if (start === null) return empty;

  const series = valuationSeries(db, { from: start, to: today });
  if (series.days.length === 0) return empty;
  const investmentAccounts = db
    .select({ id: account.id })
    .from(account)
    .where(and(isNull(account.deletedAt), eq(account.role, 'investment')))
    .all()
    .map((a) => a.id);

  const accountRows = new Map(
    db
      .select({
        id: account.id,
        name: account.name,
        institutionId: account.institutionId,
        type: account.type,
        closedAt: account.closedAt,
      })
      .from(account)
      .all()
      .map((a) => [a.id, a]),
  );
  const institutionNames = new Map(
    db
      .select({ id: institution.id, name: institution.name })
      .from(institution)
      .all()
      .map((i) => [i.id, i.name]),
  );

  const inputOf = (values: number[], accounts: ReadonlyArray<string>): PerformanceInput => {
    const valuations: Valuation[] = series.days.map((date, i) => ({
      date,
      valueCents: values[i] as number,
    }));
    const flowsOf = (taxBasis: 'after-tax' | 'before-tax' | 'pp-irr') => [
      ...portfolioFlows(db, {
        from: start,
        to: today,
        view: 'securities',
        taxBasis,
        includedCashAccounts: accounts.filter(
          (id) => !['brokerage', 'crypto'].includes(accountRows.get(id)?.type ?? ''),
        ),
        accounts: accounts.filter((id) =>
          ['brokerage', 'crypto'].includes(accountRows.get(id)?.type ?? ''),
        ),
      }),
      ...portfolioFlows(db, {
        from: start,
        to: today,
        view: 'depot',
        includedSecuritiesAccounts: accounts.filter((id) =>
          ['brokerage', 'crypto'].includes(accountRows.get(id)?.type ?? ''),
        ),
        accounts: accounts.filter(
          (id) => !['brokerage', 'crypto'].includes(accountRows.get(id)?.type ?? ''),
        ),
        referenceAccounts: accounts.filter(
          (id) => !['brokerage', 'crypto'].includes(accountRows.get(id)?.type ?? ''),
        ),
      }),
    ];
    return {
      series: valuations,
      flows: flowsOf('after-tax'),
      returnFlows: flowsOf('before-tax'),
      irrFlows: flowsOf('pp-irr'),
    };
  };

  // Benchmark: the largest position's price series, like `portfolioSummary`.
  const benchmarkSecurityId = lines[0]?.securityId;
  const benchmarkSecurity = benchmarkSecurityId
    ? db.select().from(security).where(eq(security.id, benchmarkSecurityId)).get()
    : undefined;
  let levels: ReportQuote[] = [];
  if (benchmarkSecurity) {
    const rows = db
      .select()
      .from(price)
      .where(and(eq(price.securityId, benchmarkSecurity.id), lte(price.date, today)))
      .orderBy(asc(price.date))
      .all();
    levels = benchmarkQuotesInEur(rows, ratesAsOf(db, today), benchmarkSecurity.kind);
  }
  const withBenchmark = (input: PerformanceInput): PerformanceInput =>
    levels.length > 0 ? { ...input, benchmark: levels } : input;

  const values = new Map<string, number[]>();
  for (const a of accounts) {
    const mine = series.positions.filter((p) => p.accountId === a.id);
    const held = sumSeries(...mine.map((p) => p.valueCents));
    const cash =
      a.type === 'brokerage' || a.type === 'crypto'
        ? series.days.map(() => 0)
        : cashSeries(db, series.days, [a.id]).get(a.id)!;
    const manual = db
      .select()
      .from(valuation)
      .where(
        and(eq(valuation.accountId, a.id), isNull(valuation.deletedAt), lte(valuation.date, today)),
      )
      .orderBy(asc(valuation.date))
      .all();
    const value = cashValuer(db);
    let cursor = 0;
    let latest: (typeof manual)[number] | undefined;
    values.set(
      a.id,
      series.days.map((day, i) => {
        while (cursor < manual.length && manual[cursor]!.date <= day) latest = manual[cursor++];
        if (a.type === 'brokerage' || a.type === 'crypto') return held[i] ?? 0;
        const manualCents =
          latest && day >= a.openingDate && !(held[i] ?? 0)
            ? value(latest.valueCents, a.currency, day)
            : null;
        if (manualCents && manualCents.eurCents === null)
          throw new ExchangeRateUnavailableError(a.currency, day);
        return manualCents?.eurCents ?? (held[i] ?? 0) + cash[i]!;
      }),
    );
  }
  const allValues = sumSeries(...values.values());
  const totalInput = inputOf(allValues, investmentAccounts);
  const totalPerformance = windowPerformance(
    withBenchmark(totalInput),
    periodWindow(period, today, totalInput.series[0]?.date),
  );
  const effective = { from: totalPerformance.from, to: totalPerformance.to };

  const performanceOf = (input: PerformanceInput): WindowPerformance | null => {
    const first = input.series.find((v) => v.valueCents > 0);
    if (!first || first.date > effective.to) return null;
    return windowPerformance(withBenchmark(input), effective);
  };

  const totalLine = depotIndexLine(totalInput, effective);
  const benchmarkByDate = new Map(
    performanceReportSeries(totalInput, effective, levels).dailyBenchmark.map((point) => [
      point.date,
      point.benchmark,
    ]),
  );
  const benchmarkIndex =
    levels.length > 0
      ? totalLine.map(({ date }) => ({ date, level: benchmarkByDate.get(date) ?? null }))
      : null;

  // Closed zero-value accounts remain visible only when this period contains value or flows.
  const accountIds = accounts
    .filter(
      (a) =>
        !a.closedAt ||
        series.days.some(
          (day, i) => day >= effective.from && day <= effective.to && values.get(a.id)![i] !== 0,
        ) ||
        inputOf(values.get(a.id)!, [a.id]).flows.some(
          (f) => f.date > effective.from && f.date <= effective.to && f.cents !== 0,
        ),
    )
    .map((a) => a.id);
  const lastIndex = series.days.length - 1;
  const endValue = (id: string) => (values.get(id) as number[])[lastIndex] as number;
  const totalValue = allValues[lastIndex] as number;
  const shares = shareBps(
    accountIds.map(endValue),
    accountIds.reduce((sum, id) => sum + endValue(id), 0),
  );

  const productsOf = (id: string | null): DepotProduct[] =>
    lines
      .flatMap((line) =>
        line.accounts
          .filter((a) => id === null || a.accountId === id)
          .map((a) => ({ securityId: line.securityId, name: line.name, valueCents: a.valueCents })),
      )
      .reduce<DepotProduct[]>((merged, row) => {
        const existing = merged.find((m) => m.securityId === row.securityId);
        if (existing) existing.valueCents += row.valueCents;
        else merged.push({ ...row });
        return merged;
      }, [])
      .sort((a, b) => b.valueCents - a.valueCents || a.securityId.localeCompare(b.securityId));

  const platformsOf = (ids: ReadonlyArray<string>): string[] =>
    [
      ...new Set(
        ids.flatMap((id) => {
          const institutionId = accountRows.get(id)?.institutionId;
          return institutionId ? [institutionNames.get(institutionId) ?? institutionId] : [];
        }),
      ),
    ].sort((a, b) => a.localeCompare(b));

  const depots: DepotColumn[] = accountIds
    .map((id, i): DepotColumn => {
      const input = inputOf(values.get(id) as number[], [id]);
      return {
        accountId: id,
        name: accountRows.get(id)?.name ?? id,
        platforms: platformsOf([id]),
        valueCents: endValue(id),
        shareBp: shares[i] as number,
        performance: performanceOf(input),
        index: depotIndexLine(input, effective),
        products: productsOf(id),
      };
    })
    .sort(
      (a, b) => b.valueCents - a.valueCents || (a.accountId ?? '').localeCompare(b.accountId ?? ''),
    );

  const total: DepotColumn = {
    accountId: null,
    name: 'Alle Depots',
    platforms: platformsOf(accountIds),
    valueCents: totalValue,
    shareBp: totalValue > 0 ? 10_000 : 0,
    performance: totalPerformance,
    index: totalLine,
    products: productsOf(null),
  };
  const historyValues = options.historyFor ? values.get(options.historyFor) : undefined;
  const history =
    options.historyFor === undefined
      ? undefined
      : historyValues
        ? historyOf(
            performanceReportSeries(inputOf(historyValues, [options.historyFor]), effective),
          )
        : [];
  return {
    ...(history ? { history } : {}),
    cashReconciliation: bankTransitReconciliation(
      db,
      today,
      accounts.map((a) => a.id),
    ),
    asOf: today,
    period,
    window: effective,
    benchmark: benchmarkSecurity
      ? { securityId: benchmarkSecurity.id, name: benchmarkSecurity.name }
      : null,
    benchmarkIndex,
    benchmarks: portfolioBenchmarks(db, totalInput, effective),
    depots,
    total,
  };
}

function historyOf({
  dailyValues,
  dailyIndex,
}: ReturnType<typeof performanceReportSeries>): DepotHistoryPoint[] {
  const level = new Map(dailyIndex.map((point) => [point.date, point.portfolio]));
  let investedCents = dailyValues[0]?.valueCents ?? 0;
  return dailyValues.map(({ date, valueCents, depositsCents, withdrawalsCents }) => {
    investedCents += depositsCents - withdrawalsCents;
    return { date, valueCents, investedCents, index: level.get(date) ?? null };
  });
}
