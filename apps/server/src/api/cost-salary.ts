import { COST_SALARY_HINTS, costSalaryBookings, costSalaryData, type Db } from '@budget/db';
import { Hono } from 'hono';
import { z } from 'zod';
import { ApiError, readQuery } from './http';
import { checkedReportPeriod, reportPeriodSchema } from './report-period';

const MAX_CATEGORIES = 50;
const selection = {
  period: reportPeriodSchema.default('Alles'),
  /** Comma-separated category ids; ids that no longer exist are counted, not refused. */
  categories: z
    .string()
    .max(MAX_CATEGORIES * 65)
    .default('')
    .transform((v) => v.split(',').filter(Boolean))
    .refine((ids) => ids.length <= MAX_CATEGORIES && ids.every((id) => id.length <= 64)),
};
const scope = z.union([z.string().regex(/^\d{4}(-(0[1-9]|1[0-2]))?$/), z.enum(COST_SALARY_HINTS)]);

/** Report "Kosten im Verhältnis zum Gehalt" (read-only). */
export function costSalaryRoutes(db: Db, today: () => string): Hono {
  const app = new Hono();
  const guarded = <T>(run: () => T): T => {
    try {
      return run();
    } catch (error) {
      if (error instanceof RangeError && /safe integer/i.test(error.message))
        throw new ApiError(
          422,
          'calculation_limit',
          'Die Summe überschreitet den sicheren Centbereich.',
        );
      throw error;
    }
  };
  app.get('/', (c) => {
    const q = readQuery(c, z.strictObject(selection));
    const day = today();
    const period = checkedReportPeriod(q.period, day);
    return c.json(guarded(() => costSalaryData(db, day, period, q.categories)));
  });
  app.get('/bookings', (c) => {
    const q = readQuery(c, z.strictObject({ ...selection, scope }));
    const day = today();
    const period = checkedReportPeriod(q.period, day);
    return c.json({
      items: guarded(() => costSalaryBookings(db, day, period, q.categories, q.scope)),
    });
  });
  return app;
}
