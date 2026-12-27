import { spritmonitorRoutes } from './spritmonitor';
import { inflationBasketRoutes } from './inflation-basket';
import { displaySettingsRoutes } from './display-settings';
import { explorerViewsRoutes } from './explorer-views';
import { payrollRoutes, projectRoutes } from './payroll-projects';
import { assignmentRoutes } from './assignment-rules';
import { documentIntakeRoutes } from './document-intake';
import { payslipIntakeRoutes } from './payslip-intake';
import { incomeMonthRoutes } from './income-month';
import { bankSyncFromEnv } from '../bank-sync/config';
import type { BankSync } from '../bank-sync/service';
import { bankSyncRoutes } from './bank-sync';
import { cryptoReadSource } from '../sources/crypto-api';
import { readSourceRoutes } from './read-source';
import { searchRoutes } from './search';
import { inboxRoutes } from './inbox';
import { contactRoutes } from './contacts';
import {
  namedNotes,
  runWithValuationNotes,
  sqliteOf,
  storedStrategyEvidenceProvider,
  type Db,
} from '@budget/db';
import { receiptDirectory } from '../receipts/files';
import { receiptRoutes } from './receipts';
import { readModelCache } from './response-cache';
import type { ReadModelOffload } from './read-model-offload';
import { todayInVienna } from '@budget/domain';
import type { MarketSources } from '@budget/market';
import { Hono, type MiddlewareHandler } from 'hono';
import { ImportJobs } from '../imports/jobs';
import { importRoutes } from '../imports/routes';
import { importHttpEnabled } from '../imports/config';
import { accountRoutes } from './accounts';
import { bookingRoutes } from './bookings';
import { bookingViewsRoutes } from './booking-views';
import { budgetRoutes, categoryRoutes } from './budget';
import { cashflowRoutes } from './cashflow-report';
import { expectedRoutes } from './expected';
import { matchAfterWrite } from './match-after-write';
import { exportRoutes } from './export';
import { goalRoutes } from './goals';
import { heuteRoutes } from './heute';
import { planningAccuracyRoutes } from './planning-accuracy';
import {
  assetClassRoutes,
  portfolioRoutes,
  savingsPlanRoutes,
  securityRoutes,
  tradeRoutes,
} from './invest';
import { createMarketSources, marketModeFromEnv } from '../market/sources';
import { errorResponse } from './http';
import { liquidityRoutes } from './liquidity';
import { lookupRoutes, payeeRoutes, undoRoutes } from './lookups';
import { profileRoutes } from './profile';
import { marketRoutes } from './market';
import { monthCloseRoutes } from './month-close';
import { assetsDebtsHistoryRoutes } from './assets-debts-history';
import { networthHistoryRoutes } from './networth-history';
import { wealthRoutes } from './wealth';
import { ruleRoutes } from './rules';
import { monthReportRoutes } from './reports-month';
import { overviewReportRoutes } from './overview-reports';
import { spendingReportRoutes } from './spending-reports';
import { costSalaryRoutes } from './cost-salary';
import { normalMonthRoutes } from './normal-month';
import { reportTableRoutes } from './report-tables';
import { payeeReportRoutes } from './payee-report';
import { portfolioStrategyRoutes, type StrategyEvidenceProvider } from './portfolio-strategy';

/** The ledger API, plus the start-up warm-up of the read-model cache (`warmReadModels`). */
export type LedgerApi = Hono & { warm: () => Promise<number> };

/**
 * The read models every visit opens, in the exact form the pages ask for them: Heute in both
 * balance periods, the account list, the budget of this and the next month, the 35-day liquidity
 * forecast and the inbox badge. Asked in process after start and after each ledger change
 * (`startReadModelRefresh`) so the next visit is answered from the cache.
 */
export function warmPaths(day: string): string[] {
  const month = day.slice(0, 7);
  const next = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1))
    .toISOString()
    .slice(0, 7);
  return [
    `/heute?period=month&month=${month}`,
    `/heute?period=payday&month=${month}`,
    '/accounts',
    `/budget/${month}`,
    `/budget/${next}`,
    '/liquidity?horizon=35d',
    '/inbox/count',
  ];
}

/**
 * Asks `warmPaths` once, in process (no session needed, nothing is sent), so the first visit after
 * a deploy or restart can use the read-model cache. Returns the number of successful responses.
 */
export async function warmReadModels(api: Hono, today: () => string): Promise<number> {
  let warmed = 0;
  for (const path of warmPaths(today())) {
    try {
      const response = await api.request(path);
      if (response.status === 200) warmed++;
    } catch {
      // A failing page is for the first real visit to report.
    }
    // Cold models are synchronous CPU work when they run on the server thread. Give ready
    // HTTP/health I/O a turn between them; awaiting an already-computed response only drains
    // microtasks.
    await new Promise<void>((done) => setImmediate(done));
  }
  return warmed;
}

export interface LedgerApiOptions {
  db: Db;
  bankSync?: BankSync | null;
  /** "Today" as `YYYY-MM-DD` (Europe/Vienna by default); tests pass a fixed day. */
  today?: () => string;
  /** Price and rate sources for the market refresh; default per `BUDGET_MARKET_SOURCES`. */
  market?: MarketSources | undefined;
  /** Refuses a request without a fresh step-up (full export only). */
  stepUp: MiddlewareHandler;
  /** Refuses a session that was not opened with a passkey (data sources, imports); no freshness. Defaults to `stepUp` (stricter) when omitted, which only test setups do. */
  passkeySession?: MiddlewareHandler | undefined;
  /** Runner of the import tasks (worker threads); one per database. */
  jobs?: ImportJobs | undefined;
  receiptsDir?: string | undefined;
  strategyEvidence?: StrategyEvidenceProvider | undefined;
  /** Computes the Heute read model in a worker thread (`read-model-offload.ts`); server only. */
  offload?: ReadModelOffload | undefined;
  /** The read-model cache (default on); the worker thread has none of its own. */
  cache?: boolean;
}

/**
 * The ledger API (P2a): accounts with balances and Kontostand prüfen, bookings with filters and
 * bulk edits, payees, pick lists and undo. Mounted below `/api` behind the session guard. Every
 * write answers with the `groupId` of its audit group; `POST /undo` reverts that whole action.
 */
export function createLedgerApi({
  db,
  today = () => todayInVienna(),
  market = createMarketSources(db, marketModeFromEnv()),
  stepUp,
  passkeySession: passkeyGate = stepUp,
  bankSync = bankSyncFromEnv(db),
  jobs,
  receiptsDir = receiptDirectory(sqliteOf(db).name),
  strategyEvidence = storedStrategyEvidenceProvider(db),
  offload,
  cache = true,
}: LedgerApiOptions): LedgerApi {
  const api = new Hono();
  if (cache) api.use('*', readModelCache(db, today));
  if (offload) api.use('*', offload.middleware);
  api.use('*', matchAfterWrite(db, today));
  // A valuation that had to estimate or skip a position (no quote) reports it while it runs; the
  // answer then carries them as `incomplete` and the page shows "Bewertung teilweise geschätzt".
  api.use('*', async (c, next) => {
    await runWithValuationNotes(async (notes) => {
      await next();
      const found = notes();
      if (found.length === 0 || c.res.status < 200 || c.res.status > 201) return;
      if (!c.res.headers.get('content-type')?.includes('application/json')) return;
      const body: unknown = await c.res
        .clone()
        .json()
        .catch(() => null);
      if (body === null || typeof body !== 'object' || Array.isArray(body) || 'incomplete' in body)
        return;
      const headers = new Headers(c.res.headers);
      headers.delete('content-length');
      const asOf =
        'asOf' in body && typeof body.asOf === 'string'
          ? body.asOf
          : 'to' in body && typeof body.to === 'string'
            ? body.to
            : today();
      c.res = new Response(JSON.stringify({ ...body, incomplete: namedNotes(db, found, asOf) }), {
        status: c.res.status,
        headers,
      });
    });
  });
  api.route('/sources/spritmonitor', spritmonitorRoutes(db, passkeyGate));
  api.route('/payslips', payrollRoutes(db, today));
  api.route('/payslip-intake', payslipIntakeRoutes(db, receiptsDir));
  api.route('/statement-intake', statementIntakeRoutes(db, receiptsDir));
  api.route('/document-intake', documentIntakeRoutes(db, receiptsDir));
  api.route('/statement-settlements', statementSettlementRoutes(db, receiptsDir));
  api.route('/projects', projectRoutes(db, today));
  api.route('/income-month-rules', incomeMonthRoutes(db));
  api.route('/assignment-rules', assignmentRoutes(db, today));
  api.route('/bank-sync', bankSyncRoutes(bankSync, passkeyGate, db, today));
  api.route('/sources/crypto', readSourceRoutes(db, today, passkeyGate, cryptoReadSource()));
  api.route('/search', searchRoutes(db));
  api.route('/accounts', accountRoutes(db, today));
  api.route('/inbox', inboxRoutes(db, today));
  api.route('/month-close', monthCloseRoutes(db, today));
  api.route('/bookings/saved-views', bookingViewsRoutes(db));
  api.route('/bookings', bookingRoutes(db, today));
  api.route('/receipts', receiptRoutes(db, receiptsDir));
  api.route('/payees', payeeRoutes(db));
  api.route('/categories', categoryRoutes(db));
  api.route('/inflation-basket', inflationBasketRoutes(db, today));
  api.route('/budget', budgetRoutes(db, today));
  api.route('/expected', expectedRoutes(db, today));
  api.route('/export', exportRoutes(db, today, stepUp));
  api.route('/wealth', wealthRoutes(db, today));
  api.route('/contacts', contactRoutes(db, today));
  api.route('/reports/payees', payeeReportRoutes(db, today));
  api.route('/goals', goalRoutes(db, today));
  api.route('/liquidity', liquidityRoutes(db, today));
  api.route('/cashflow', cashflowRoutes(db, today));
  api.route('/networth-history', networthHistoryRoutes(db, today));
  api.route('/assets-debts-history', assetsDebtsHistoryRoutes(db, today));
  api.route('/heute', heuteRoutes(db, today));
  api.route('/reports/planning-accuracy', planningAccuracyRoutes(db, today));
  api.route('/rules', ruleRoutes(db, today));
  api.route('/overview', overviewReportRoutes(db, today));
  api.route('/report-tables', reportTableRoutes(db, today));
  api.route('/securities', securityRoutes(db, today));
  api.route('/asset-classes', assetClassRoutes(db, today));
  api.route('/trades', tradeRoutes(db));
  api.route('/savings-plans', savingsPlanRoutes(db, today));
  api.route('/portfolio', portfolioRoutes(db, today));
  api.route('/portfolio-strategy', portfolioStrategyRoutes(db, undefined, strategyEvidence));
  api.route('/display-settings', displaySettingsRoutes(db));
  api.route('/reports/saved-queries', explorerViewsRoutes(db));
  api.route('/profile', profileRoutes(db, today));
  api.route('/reports/month', monthReportRoutes(db, today));
  api.route('/reports/spending', spendingReportRoutes(db, today));
  api.route('/reports/cost-salary', costSalaryRoutes(db, today));
  api.route('/reports/normal-month', normalMonthRoutes(db, today));
  api.route('/lookups', lookupRoutes(db));
  api.route('/undo', undoRoutes(db));
  api.route('/', marketRoutes(db, today, market));
  if (importHttpEnabled())
    api.route('/imports', importRoutes(db, today, passkeyGate, jobs ?? new ImportJobs(db)));
  api.onError(errorResponse);
  return Object.assign(api, { warm: () => warmReadModels(api, today) });
}
import { statementIntakeRoutes } from './statement-intake';
import { statementSettlementRoutes } from './statement-settlement';
