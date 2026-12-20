import { checkedReportPeriod, reportPeriodSchema } from './report-period';
import {
  bankCostsReport,
  budgetAdherence,
  contractsReport,
  fundCostsReport,
  inflationReport,
  spendingReport,
  overviewData,
  linkedPeriodicPayment,
  spendCategories,
  type Db,
} from '@budget/db';
import type { SPENDING_PERIODS } from '@budget/domain';
import { creepingCosts, monthOf } from '@budget/domain';
import { Hono } from 'hono';
import { z } from 'zod';
import { ApiError, readQuery } from './http';

/**
 * Reports of group 2, "Ausgaben und Plan" (2.1, 2.2, 2.3, 2.4, 2.6). Read-only: every figure
 * comes from the same ledger read models as Heute and Plan, and nothing is written or refreshed.
 */

const periodQuery = z.object({
  period: reportPeriodSchema.default('1J'),
  basis: z.enum(['previous-period', 'previous-year', 'custom']).default('previous-period'),
  comparisonFrom: z.iso.date().optional(),
  comparisonTo: z.iso.date().optional(),
});

const monthQuery = z.object({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
});

/** The one place that turns "the sum left the safe integer range" into a clear answer. */
function guarded<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof RangeError && /safe integer cents|safe integer/i.test(error.message))
      throw new ApiError(
        422,
        'calculation_limit',
        'Die Summe überschreitet den sicheren Centbereich.',
      );
    throw error;
  }
}

export function spendingReportRoutes(db: Db, today: () => string): Hono {
  const app = new Hono();

  // 2.1 Ausgabenanalyse
  app.get('/analysis', (c) => {
    const { period: rawPeriod, basis, comparisonFrom, comparisonTo } = readQuery(c, periodQuery);
    const asOf = today();
    const period = checkedReportPeriod(rawPeriod, asOf);
    if (basis === 'custom') {
      if (!comparisonFrom || !comparisonTo || comparisonFrom > comparisonTo || comparisonTo > asOf)
        throw new ApiError(
          400,
          'invalid_query',
          'Der Vergleichszeitraum braucht zwei gültige, aufsteigende Daten bis heute.',
        );
      return c.json(
        guarded(() =>
          spendingReport(db, asOf, period as (typeof SPENDING_PERIODS)[number], {
            from: comparisonFrom,
            to: comparisonTo,
          }),
        ),
      );
    }
    if (comparisonFrom !== undefined || comparisonTo !== undefined)
      throw new ApiError(
        400,
        'invalid_query',
        'Vergleichsdaten sind nur beim eigenen Zeitraum möglich.',
      );
    return c.json(
      guarded(() => spendingReport(db, asOf, period as (typeof SPENDING_PERIODS)[number], basis)),
    );
  });

  // Fixed closed months, independent of the selected period in the main analysis.
  app.get('/analysis/creeping-costs', (c) =>
    c.json(
      guarded(() => {
        const { splits } = overviewData(db);
        return creepingCosts(
          monthOf(today()),
          spendCategories(db),
          splits,
          linkedPeriodicPayment(db, splits),
        );
      }),
    ),
  );

  // 2.2 Budgettreue inkl. 50/30/20
  app.get('/adherence', (c) => {
    const { month } = readQuery(c, monthQuery);
    return c.json(guarded(() => budgetAdherence(db, today(), month ?? monthOf(today()))));
  });

  // 2.3 Verträge und Abos
  app.get('/contracts', (c) => c.json(guarded(() => contractsReport(db, today()))));

  // 2.4 Persönliche Inflation
  app.get('/inflation', (c) => c.json(guarded(() => inflationReport(db, today()))));

  // 2.6 Bank- und Zinskosten
  app.get('/costs', (c) => c.json(guarded(() => bankCostsReport(db, today()))));

  app.get('/costs/fund', (c) => c.json(guarded(() => fundCostsReport(db, today()))));

  return app;
}
