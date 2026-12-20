import { checkedReportPeriod, reportPeriodSchema } from './report-period';
import {
  wholePicture,
  explorerReport,
  periodComparisonReport,
  compareRaise,
  yearReportRead,
  type Db,
} from '@budget/db';
import {
  COMPARE_MODES,
  EXPLORER_CLASSES,
  EXPLORER_COLS,
  EXPLORER_DIMS,
  EXPLORER_MEASURES,
  explorerCsv,
  overviewRefMonth,
  type CompareMode,
  type ExplorerQuery,
} from '@budget/domain';
import { Hono } from 'hono';
import { z } from 'zod';
import { readQuery } from './http';

const ids = <T extends ReadonlyArray<{ id: string }>>(list: T) =>
  list.map((x) => x.id) as [T[number]['id'], ...T[number]['id'][]];

const yearQuery = z.object({ year: z.coerce.number().int().min(1990).max(2100).optional() });
const compareQuery = z.object({ mode: z.enum(ids(COMPARE_MODES)).default('vj') });
const explorerQuery = z.object({
  dim: z.enum(ids(EXPLORER_DIMS)),
  cls: z.enum(ids(EXPLORER_CLASSES)),
  cols: z.enum(ids(EXPLORER_COLS)),
  period: reportPeriodSchema,
  meas: z.enum(ids(EXPLORER_MEASURES)),
});

/**
 * Überblick reports (`/api/overview`): `year` (5.1 Jahresreport), `compare` (5.5 Zeitraumvergleich)
 * and `explorer` (5.3 pivot). All read the same classified splits (`overviewData`) and only the
 * full months before today.
 */
export function overviewReportRoutes(db: Db, today: () => string): Hono {
  const app = new Hono();

  app.get('/whole-picture', (c) => {
    const { period } = readQuery(c, z.object({ period: reportPeriodSchema.default('1J') }));
    return c.json(wholePicture(db, today(), checkedReportPeriod(period, today())));
  });

  app.get('/year', (c) => {
    const { year } = readQuery(c, yearQuery);
    const day = today();
    return c.json(yearReportRead(db, year ?? Number(overviewRefMonth(day).slice(0, 4)), day));
  });

  app.get('/compare/raise', (c) => c.json(compareRaise(db, today())));

  app.get('/compare', (c) => {
    const { mode } = readQuery(c, compareQuery);
    return c.json(periodComparisonReport(db, mode as CompareMode, today()));
  });

  app.get('/explorer', (c) => {
    const query = readQuery(c, explorerQuery) as ExplorerQuery;
    checkedReportPeriod(query.period, today());
    return c.json(explorerReport(db, query, today()));
  });

  app.get('/explorer.csv', (c) => {
    const query = readQuery(c, explorerQuery.strict()) as ExplorerQuery;
    const day = today();
    checkedReportPeriod(query.period, day);
    const { result } = explorerReport(db, query, day);
    const first = result.months[0] ?? 'empty';
    const last = result.months.at(-1) ?? 'empty';
    return c.body(explorerCsv(result), 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="explorer-${first}-${last}.csv"`,
      'Cache-Control': 'no-store',
    });
  });

  return app;
}
