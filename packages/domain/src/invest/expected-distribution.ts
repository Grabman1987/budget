import { addDays, daysBetween } from '../date/date';
import { sameDayInMonths } from '../forecast/report';

/** Months between two distributions, with the days a payment may be off. */
const RHYTHMS = [
  { months: 1, label: 'monatlich', toleranceDays: 10 },
  { months: 3, label: 'vierteljährlich', toleranceDays: 10 },
  { months: 6, label: 'halbjährlich', toleranceDays: 20 },
  { months: 12, label: 'jährlich', toleranceDays: 20 },
] as const;

export type DistributionMonths = (typeof RHYTHMS)[number]['months'];

export const distributionRhythmLabel = (months: DistributionMonths): string =>
  RHYTHMS.find((rhythm) => rhythm.months === months)!.label;

/** Shown from the fifth day after the expected one until the 45th. */
const SHOW_FROM_DAYS = 5;
const SHOW_UNTIL_DAYS = 45;
/** The rhythm must hold for the latest payments; an old change of it does not matter. */
const PAYMENTS_COMPARED = 4;

export interface ExpectedDistribution {
  lastDay: string;
  expectedDay: string;
  months: DistributionMonths;
}

/**
 * A distribution of a held security that should have arrived by now but is not recorded (F26).
 * Only a hint: without a regular rhythm, a holding or a doubt-free gap the answer is `null`.
 */
export function expectedDistribution(
  input: {
    securityKind: string;
    /** Units in this depot today; asked only when everything else fits. */
    unitsE8: () => number;
    /** Days of the distributions of this security in this depot, any order. */
    dividendDays: readonly string[];
    /** Days of its distributions in any depot: one near the expected day settles the matter. */
    arrivedDays: readonly string[];
    /** Days of other capital income on the depot or its settlement account. */
    incomeDays: readonly string[];
  },
  today: string,
): ExpectedDistribution | null {
  if (input.securityKind === 'crypto') return null;
  const days = [...new Set(input.dividendDays)]
    .filter((day) => day <= today)
    .sort()
    .slice(-PAYMENTS_COMPARED);
  if (days.length < 3) return null;
  const rhythm = RHYTHMS.find(({ months, toleranceDays }) =>
    days
      .slice(1)
      .every(
        (day, i) => Math.abs(daysBetween(sameDayInMonths(days[i]!, months), day)) <= toleranceDays,
      ),
  );
  if (!rhythm) return null;
  const lastDay = days.at(-1)!;
  const expectedDay = sameDayInMonths(lastDay, rhythm.months);
  if (today < addDays(expectedDay, SHOW_FROM_DAYS) || today > addDays(expectedDay, SHOW_UNTIL_DAYS))
    return null;
  if (
    input.arrivedDays.some((day) => daysBetween(expectedDay, day) >= -rhythm.toleranceDays) ||
    input.incomeDays.some(
      (day) => Math.abs(daysBetween(expectedDay, day)) <= rhythm.toleranceDays,
    ) ||
    input.unitsE8() <= 0
  )
    return null;
  return { lastDay, expectedDay, months: rhythm.months };
}
