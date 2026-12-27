import { eq } from 'drizzle-orm';
import {
  accountLimitNote,
  accountLiquidityForecast,
  addDays,
  daysBetween,
  liquidityReport,
  horizonDays,
  monthOf,
  roundDivCents,
  plannedEventOccurrences,
  validFuturePreviewDays,
  type LiquidityHorizon,
  type LiquidityLeverId,
} from '@budget/domain';
import { account } from '../schema';
import { accountForecastInput, accountHorizonEnd } from './account-upcoming';
import type { Executor } from './types';
import {
  forecastInputs,
  isPlannedOccurrence,
  loadFacts,
  scheduled,
  variableOfMonth,
} from './rule-inputs';
import { CategoryRuleError } from './errors';

export * from './account-upcoming';

/** Read-only account projection: native cash, no household variable plan or automatic booking. */
export function accountPreview(
  db: Executor,
  accountId: string,
  currency: string,
  asOf: string,
  days: number,
  options?: { horizon: LiquidityHorizon; levers: ReadonlyArray<LiquidityLeverId> },
) {
  if (options) days = horizonDays(options.horizon, asOf);
  if (!options && !validFuturePreviewDays(days))
    throw new RangeError('Preview covers 0–365 whole days');
  if (days === 0) return { points: [], unavailableCurrencies: [] };
  const to = addDays(asOf, days);
  const facts = options ? loadFacts(db, asOf) : undefined;
  if (
    facts &&
    !facts.accounts.some(
      (a) =>
        a.id === accountId &&
        a.currency === 'EUR' &&
        a.onBudget &&
        a.role === 'budget' &&
        a.openingDate <= asOf,
    )
  )
    throw new CategoryRuleError('Der Liquiditätshorizont ist für EUR-Budget-Konten verfügbar.');
  const sharedDue = facts
    ? scheduled(facts, addDays(asOf, 1), to, asOf, { applyIncomePauses: true })
    : [];
  const own = db.select().from(account).where(eq(account.id, accountId)).get()!;
  // The warning looks as far as Heute does, whatever the length of the drawn preview.
  const end = [to, accountHorizonEnd(asOf)].sort().at(-1)!;
  const { unavailable, ...input } = accountForecastInput(
    db,
    [{ ...own, currency }],
    asOf,
    facts ? to : end,
  );
  const unavailableCurrencies = [
    ...new Set(unavailable.filter((row) => row.day <= to).map((row) => row.currency)),
  ];
  if (unavailableCurrencies.length) return { points: [], unavailableCurrencies };
  if (facts && options) {
    const report = liquidityReport({
      startDay: asOf,
      // Open obligations up to today leave the balance before the first projected day.
      startCents:
        input.accounts[0]!.balanceCents +
        (input.dayZeroItems ?? []).reduce((sum, item) => sum + item.cents, 0),
      items: input.items.filter((item) => item.kind !== 'event'),
      events: input.items.filter((item) => item.kind === 'event'),
      variableMonthlyCents: 0,
      horizon: options.horizon,
      levers: options.levers,
    });
    const variable = forecastInputs(facts, asOf, { byAccount: {} });
    const until = Object.keys(variable.variableByMonth).filter((month) => month <= monthOf(to));
    // Targets can change by month: the note names the average of the months shown.
    const variableMonthlyCents = roundDivCents(
      until.reduce((sum, month) => sum + variableOfMonth(variable, month), 0),
      until.length,
    );
    const unassignedEventCount = facts.plannedEvents.filter(
      (e) =>
        e.enabled &&
        e.accountId === null &&
        plannedEventOccurrences(e, addDays(asOf, 1), to).length > 0,
    ).length;
    const unassignedPaymentCount = new Set(
      sharedDue
        .filter(
          (row) =>
            row.payment.accountId === null &&
            // A payment already settled by a booking up to today is no open coverage gap.
            isPlannedOccurrence(facts!, row.payment.id, row.dueDate, { skipSettledBy: asOf }),
        )
        .map((row) => row.payment.id),
    ).size;
    return {
      points: report.points.map((p) => ({ date: p.day, balanceCents: p.balanceCents })),
      unavailableCurrencies,
      previewCoverage: {
        partial: variableMonthlyCents > 0 || unassignedEventCount > 0 || unassignedPaymentCount > 0,
        variableMonthlyCents,
        unassignedEventCount,
        unassignedPaymentCount,
        endDay: to,
        horizon: options.horizon,
      },
    };
  }
  const forecast = accountLiquidityForecast(input, daysBetween(asOf, end));
  const path = forecast.withExpectedInflows.accounts[0]!;
  const warned = accountLiquidityForecast(
    { ...input, through: accountHorizonEnd(asOf) },
    daysBetween(asOf, accountHorizonEnd(asOf)),
  ).withoutExpectedInflows.accounts[0]!;
  // No all-clear and no warning from a path with a missing rate, and none about a debt account.
  const debt = own.type === 'credit_card' || own.type === 'loan';
  const note = debt || unavailable.length > 0 ? null : accountLimitNote(warned);
  return {
    points: path.days.slice(0, days + 1).map((d) => ({
      date: d.day,
      balanceCents: d.balanceCents,
      // Debits before credits: only where the day dips below zero on the way.
      ...(!debt && d.worstCents !== undefined && d.worstCents < Math.min(0, d.balanceCents)
        ? { worstCents: d.worstCents }
        : {}),
    })),
    unavailableCurrencies,
    ...(note ? { limitNote: { ...note, limitCents: warned.limitCents } } : {}),
  };
}
