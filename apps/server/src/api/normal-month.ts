import { NORMAL_MONTH_SCOPES, normalMonthBookings, normalMonthData, type Db } from '@budget/db';
import { Hono } from 'hono';
import { z } from 'zod';
import { ApiError, readQuery } from './http';

const scope = z.union([
  z.enum(NORMAL_MONTH_SCOPES),
  z.string().regex(/^(category|income):[^\s:]{1,64}$/),
]);

/** Presentation "Normaler Monat" of the report "Einnahmen und Cashflow" (read-only). */
export function normalMonthRoutes(db: Db, today: () => string): Hono {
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
    readQuery(c, z.strictObject({}));
    return c.json(guarded(() => normalMonthData(db, today())));
  });
  app.get('/bookings', (c) => {
    const q = readQuery(
      c,
      z
        .strictObject({
          scope,
          month: z
            .string()
            .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
            .optional(),
          prior: z.enum(['1']).optional(),
        })
        // The twelve months before exist for the category comparison only, and as a whole.
        .refine((v) => !v.prior || (v.scope.startsWith('category:') && v.month === undefined)),
    );
    const items = guarded(() =>
      normalMonthBookings(db, today(), q.scope, { month: q.month, prior: q.prior === '1' }),
    );
    if (items === null)
      throw new ApiError(422, 'outside_period', 'Dieser Monat gehört nicht zur Auswertung.');
    return c.json({ items });
  });
  return app;
}
