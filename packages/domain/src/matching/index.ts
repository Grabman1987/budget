import { daysBetween } from '../date';

export const TRANSFER_WINDOW_DAYS = 7;
export const PLAN_WINDOW_DAYS = 7;
export const PLAN_TOLERANCE_PCT = 5;

export interface MatchingTarget {
  accountId: string;
  amountCents: number;
  /** Calendar date in YYYY-MM-DD format. */
  date: string;
  currency: string;
  counterAccountId?: string | null;
}

export interface MatchingCandidate extends MatchingTarget {
  id: string;
}

export interface MatchOptions {
  amountToleranceCents: number;
  /** Percentage of the target magnitude, expressed as 5 for 5 percent. */
  amountTolerancePct: number;
  dateWindowDays: number;
  mode: 'same' | 'mirror';
  /** Independent allowance for the absolute difference between mirror legs. */
  allowFeeCents?: number;
}

export interface RankedMatch {
  id: string;
  dayDistance: number;
  amountDiff: number;
  exact: boolean;
}

export interface MatchResult {
  candidates: RankedMatch[];
  /** True when multiple candidates share the best rank before the ID tiebreaker. */
  ambiguous: boolean;
}

function compareRank(a: RankedMatch, b: RankedMatch): number {
  return (
    Number(b.exact) - Number(a.exact) ||
    a.dayDistance - b.dayDistance ||
    a.amountDiff - b.amountDiff
  );
}

function matchesAccountAndSign(
  target: MatchingTarget,
  candidate: MatchingCandidate,
  mode: MatchOptions['mode'],
): boolean {
  const sign = Math.sign(target.amountCents);
  const candidateSign = Math.sign(candidate.amountCents);
  if (mode === 'same') {
    return target.accountId === candidate.accountId && sign === candidateSign;
  }
  return (
    target.accountId !== candidate.accountId &&
    sign !== 0 &&
    sign === -candidateSign &&
    (target.counterAccountId == null || target.counterAccountId === candidate.accountId) &&
    (candidate.counterAccountId == null || candidate.counterAccountId === target.accountId)
  );
}

/** Apply inclusive windows and the largest applicable amount allowance. */
export function matchCandidates(
  target: MatchingTarget,
  rows: readonly MatchingCandidate[],
  options: MatchOptions,
): MatchResult {
  const targetMagnitude = Math.abs(target.amountCents);
  const absoluteTolerance = Math.max(
    options.amountToleranceCents,
    options.mode === 'mirror' ? (options.allowFeeCents ?? 0) : 0,
  );

  const candidates: RankedMatch[] = [];
  for (const row of rows) {
    if (row.currency !== target.currency || !matchesAccountAndSign(target, row, options.mode)) {
      continue;
    }
    const dayDistance = Math.abs(daysBetween(target.date, row.date));
    const amountDiff = Math.abs(targetMagnitude - Math.abs(row.amountCents));
    // Compare percentages directly to avoid rounding an inclusive cent boundary down.
    const withinTolerance =
      amountDiff <= absoluteTolerance ||
      (targetMagnitude > 0 && (amountDiff * 100) / targetMagnitude <= options.amountTolerancePct);
    if (dayDistance <= options.dateWindowDays && withinTolerance) {
      candidates.push({ id: row.id, dayDistance, amountDiff, exact: amountDiff === 0 });
    }
  }

  candidates.sort((a, b) => compareRank(a, b) || (a.id < b.id ? -1 : Number(a.id > b.id)));
  const [best, second] = candidates;
  return { candidates, ambiguous: !!best && !!second && compareRank(best, second) === 0 };
}
