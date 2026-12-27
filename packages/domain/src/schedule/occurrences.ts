import { addDays, monthOf } from '../date';
import {
  dayDistance,
  dueDates,
  monthInterval,
  weekInterval,
  type Rhythm,
  type ScheduleRule,
} from './due-dates';
import { mulDivRound, roundDivCents } from '../wealth/int';

/**
 * `missed` (ausgefallen) is a warning: it should have come. `skipped` (gestrichen) is a deliberate
 * plan change: the occurrence is out of the forecast and is never matched, without a warning.
 */
export type OccurrenceStatus = 'expected' | 'received' | 'deviating' | 'missed' | 'skipped';
export type ExpectedKind = 'outflow' | 'inflow';

/** An expected payment as far as the schedule is concerned. */
export interface SchedulePayment extends ScheduleRule {
  kind: ExpectedKind;
  /** Basis points of each amount that is paid for the payment's contact (receivable). */
  contactShareBp: number;
  /** Fixed share in positive cents (capped at the amount); wins over `contactShareBp`. */
  contactShareCents?: number | null;
}

/** Amount of a payment from `validFrom` on (positive cents; the kind gives the sign). */
export interface ScheduleVersion {
  validFrom: string;
  amountCents: number;
  amountMaxCents: number | null;
}

/** One due date with its amounts. Signed: outflows negative; `amountMaxCents` has the larger size. */
export interface Occurrence {
  dueDate: string;
  amountCents: number;
  amountMaxCents: number | null;
  /** The part paid for the contact, same sign as the amount. */
  contactShareCents: number;
}

/** The version in force on `day`: the latest one that has started. Undefined before the first. */
export function versionOn<V extends { validFrom: string }>(
  versions: readonly V[],
  day: string,
): V | undefined {
  let best: V | undefined;
  for (const v of versions) {
    if (v.validFrom <= day && (!best || v.validFrom > best.validFrom)) best = v;
  }
  return best;
}

/**
 * The contact's part of `amountCents`: `bp` basis points, rounded to whole cents half away from
 * zero (so a share never depends on the sign), with the sign of the amount. BigInt keeps the
 * product exact. Shares are rounded per occurrence, not per total.
 */
export function shareOf(amountCents: number, bp: number): number {
  const size = BigInt(Math.abs(amountCents)) * BigInt(bp);
  const rounded = Number((size + 5000n) / 10000n);
  return amountCents < 0 && rounded !== 0 ? -rounded : rounded;
}

/** The occurrences of `payment` in `from`..`to`; due dates before its first version are skipped. */
export function occurrences(
  payment: SchedulePayment,
  versions: readonly ScheduleVersion[],
  from: string,
  to: string,
): Occurrence[] {
  const sign = payment.kind === 'outflow' ? -1 : 1;
  const out: Occurrence[] = [];
  for (const dueDate of dueDates(payment, from, to)) {
    const v = versionOn(versions, dueDate);
    if (!v) continue;
    const amountCents = sign * v.amountCents;
    out.push({
      dueDate,
      amountCents,
      amountMaxCents: v.amountMaxCents === null ? null : sign * v.amountMaxCents,
      contactShareCents:
        payment.contactShareCents != null
          ? sign * Math.min(payment.contactShareCents, v.amountCents)
          : shareOf(amountCents, payment.contactShareBp),
    });
  }
  return out;
}

const PER_YEAR: Record<Rhythm, number> = {
  weekly: 52,
  monthly: 12,
  quarterly: 4,
  semiannual: 2,
  yearly: 1,
};

/** `num / den` rounded to whole cents half away from zero (`den` > 0). */
const roundDiv = roundDivCents;

/**
 * Yearly equivalent of one payment of `amountCents` (keeps the sign). A weekly rhythm with
 * `intervalWeeks` n pays 52 / n times a year, rounded to whole cents when n does not divide 52.
 */
export const yearlyEquivalent = (
  rhythm: Rhythm,
  amountCents: number,
  intervalWeeks?: number | null,
  intervalMonths?: number | null,
): number =>
  rhythm === 'weekly'
    ? roundDiv(amountCents * 52, weekInterval(intervalWeeks))
    : rhythm === 'monthly'
      ? mulDivRound(amountCents, 12, monthInterval(intervalMonths))
      : amountCents * PER_YEAR[rhythm];

/**
 * Monthly equivalent: the yearly one over 12, rounded to whole cents half away from zero. Weekly
 * rhythms round once: amount * 52 / (12 * n).
 */
export function monthlyEquivalent(
  rhythm: Rhythm,
  amountCents: number,
  intervalWeeks?: number | null,
  intervalMonths?: number | null,
): number {
  if (rhythm === 'weekly') return roundDiv(amountCents * 52, 12 * weekInterval(intervalWeeks));
  if (rhythm === 'monthly') return roundDiv(amountCents, monthInterval(intervalMonths));
  return roundDiv(yearlyEquivalent(rhythm, amountCents), 12);
}

// ---------------------------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------------------------

/** What identifies a payment in the ledger. */
export interface MatchTarget {
  accountId: string | null;
  payeeId: string | null;
  contactId: string | null;
  categoryId: string | null;
  incomeTypeId: string | null;
  /** Only for a planned transfer: the own account that receives the money. */
  targetAccountId?: string | null;
}

/** What a booking shows of itself (its splits give the categories and income types). */
export interface BookingFacts {
  accountId: string;
  payeeId: string | null;
  payeeContactId: string | null;
  categoryIds: readonly string[];
  incomeTypeIds: readonly string[];
  /** The booking (or one of its splits) is one leg of a transfer (Umbuchung). */
  transferLeg?: boolean;
  /** The booking as a whole is that leg, not only one of its splits. */
  wholeTransfer?: boolean;
  /** Accounts of the other legs of that transfer. */
  transferAccountIds?: readonly string[];
}

/**
 * A booking can belong to a payment when it is on the payment's account and its payee (or the
 * payee's contact), a split category or a split income type is the payment's. A planned transfer
 * takes only a transfer into its own target account; a payment that names a payee or contact never
 * takes a transfer leg. A payment that names nothing takes any transfer leg of its account.
 */
export function candidateFits(target: MatchTarget, booking: BookingFacts): boolean {
  if (target.accountId !== null && booking.accountId !== target.accountId) return false;
  if (target.targetAccountId)
    return (
      booking.transferLeg === true &&
      (booking.transferAccountIds ?? []).includes(target.targetAccountId)
    );
  const named = target.payeeId !== null || target.contactId !== null;
  if (booking.wholeTransfer === true && named) return false;
  if (
    target.accountId !== null &&
    !named &&
    target.categoryId === null &&
    target.incomeTypeId === null
  )
    return booking.transferLeg === true;
  return (
    (target.payeeId !== null && booking.payeeId === target.payeeId) ||
    (target.contactId !== null && booking.payeeContactId === target.contactId) ||
    (target.categoryId !== null && booking.categoryIds.includes(target.categoryId)) ||
    (target.incomeTypeId !== null && booking.incomeTypeIds.includes(target.incomeTypeId))
  );
}

/**
 * Nothing on the booking contradicts the payment, but nothing names it either: an unclassified
 * booking (raw bank text, no payee, category or income type), or a transfer behind a plan that
 * names only a category. Good for a proposal at the exact amount, never for a link on its own.
 */
export function candidatePossible(target: MatchTarget, booking: BookingFacts): boolean {
  if (target.accountId === null || booking.accountId !== target.accountId) return false;
  if (booking.categoryIds.length > 0 || booking.incomeTypeIds.length > 0) return false;
  const named = target.payeeId !== null || target.contactId !== null;
  if (booking.transferLeg === true) return !named && !target.targetAccountId;
  return booking.payeeId === null || (!named && !target.targetAccountId);
}

/** A booking in the running for an occurrence. */
export interface MatchCandidate {
  id: string;
  date: string;
  /** Signed, in the currency of the payment's versions. */
  amountCents: number;
}

export interface Match {
  status: 'received' | 'deviating';
  candidate: MatchCandidate;
  dayDelta: number;
  amountDelta: number;
}

/** Size of the gap between a booked amount and the occurrence's range, 0 inside it. */
export function amountGap(occ: Occurrence, amountCents: number): number {
  const a = Math.abs(occ.amountCents);
  const b = Math.abs(occ.amountMaxCents ?? occ.amountCents);
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const size = Math.abs(amountCents);
  if (size < lo) return lo - size;
  if (size > hi) return size - hi;
  return 0;
}

const sameSign = (a: number, b: number) => Math.sign(a) === Math.sign(b);

/** Candidates in the window with the same sign, nearest day first, then nearest amount, then id. */
function rank(occ: Occurrence, candidates: readonly MatchCandidate[], windowDays: number) {
  return candidates
    .filter(
      (c) =>
        sameSign(c.amountCents, occ.amountCents) && dayDistance(c.date, occ.dueDate) <= windowDays,
    )
    .map((c) => ({
      candidate: c,
      dayDelta: dayDistance(c.date, occ.dueDate),
      amountDelta: amountGap(occ, c.amountCents),
    }))
    .sort(
      (x, y) =>
        x.dayDelta - y.dayDelta ||
        x.amountDelta - y.amountDelta ||
        x.candidate.id.localeCompare(y.candidate.id),
    );
}

const statusOf = (amountDelta: number, toleranceCents: number): Match['status'] =>
  amountDelta <= toleranceCents ? 'received' : 'deviating';

/**
 * The best booking for an occurrence: same sign, at most `windowDays` from the due date, nearest
 * day first, then nearest amount. `received` when the amount is inside the range plus
 * `toleranceCents`, `deviating` when it is outside. Null when nothing is in the window.
 */
export function matchOccurrence(
  occ: Occurrence,
  candidates: readonly MatchCandidate[],
  toleranceCents: number,
  windowDays: number,
): Match | null {
  const best = rank(occ, candidates, windowDays)[0];
  if (!best) return null;
  return { ...best, status: statusOf(best.amountDelta, toleranceCents) };
}

export interface AssignInput {
  key: string;
  /** The payment the occurrence belongs to; occurrences of one payment never rival each other. */
  group?: string;
  /** A `skipped` (gestrichen) occurrence is never matched, not even by a booking that fits. */
  status?: OccurrenceStatus;
  occurrence: Occurrence;
  /** Bookings that fit the payment (see `candidateFits`). */
  candidates: readonly MatchCandidate[];
  toleranceCents: number;
  windowDays: number;
}

/**
 * Match many occurrences at once so that a booking belongs to at most one of them. Two passes:
 * first only fits inside the tolerance (`received`), then deviating ones from what is left. Inside
 * a pass the closest pairs go first (nearest day, then nearest amount, then due date and key), so
 * a booking goes to the occurrence it is closest to, not to the earliest one. `claimed` (bookings
 * that already belong to an occurrence) is respected and not changed.
 */
export function assignMatches(
  inputs: readonly AssignInput[],
  claimed: ReadonlySet<string>,
): Map<string, Match> {
  const taken = new Set(claimed);
  const result = new Map<string, Match>();
  const pairs = inputs
    .filter((input) => input.status !== 'skipped')
    .flatMap((input) =>
      rank(input.occurrence, input.candidates, input.windowDays).map((r) => ({
        input,
        match: { ...r, status: statusOf(r.amountDelta, input.toleranceCents) },
      })),
    );
  pairs.sort(
    (x, y) =>
      x.match.dayDelta - y.match.dayDelta ||
      x.match.amountDelta - y.match.amountDelta ||
      x.input.occurrence.dueDate.localeCompare(y.input.occurrence.dueDate) ||
      x.input.key.localeCompare(y.input.key) ||
      x.match.candidate.id.localeCompare(y.match.candidate.id),
  );
  for (const pass of ['received', 'deviating'] as const) {
    for (const { input, match } of pairs) {
      if (match.status !== pass || result.has(input.key) || taken.has(match.candidate.id)) continue;
      result.set(input.key, match);
      taken.add(match.candidate.id);
    }
  }
  return result;
}

/**
 * Why an assigned match is not safe to store without the owner: several pairings are possible
 * (`several`) or the amount is outside the tolerance (`amount`).
 */
export type MatchDoubt = 'several' | 'amount';

export interface SettledMatch extends Match {
  /** Null: the only possible pairing, amount inside the tolerance. Else the owner decides. */
  doubt: MatchDoubt | null;
}

/**
 * `assignMatches` plus a verdict per pairing (#1102): a pairing is unambiguous when no other free
 * booking could take its place and the booking could not settle an occurrence of another payment.
 * For a match inside the tolerance only rivals inside the tolerance count; for a deviating match
 * every booking or occurrence in the date window counts, and a deviating amount is never
 * unambiguous (`amount`): the owner confirms it. Occurrences of the same payment
 * (`group`) are no rivals: there the nearest due date decides, and a booking that was assigned to
 * a neighbouring occurrence of the same payment is no rival booking either.
 */
export function settleMatches(
  inputs: readonly AssignInput[],
  claimed: ReadonlySet<string>,
): Map<string, SettledMatch> {
  const assigned = assignMatches(inputs, claimed);
  const live = inputs.filter((input) => input.status !== 'skipped');
  const free = new Map(
    live.map((input) => [
      input.key,
      rank(input.occurrence, input.candidates, input.windowDays).filter(
        (r) => !claimed.has(r.candidate.id),
      ),
    ]),
  );
  const byKey = new Map(live.map((input) => [input.key, input]));
  const owner = new Map<string, AssignInput>();
  for (const [key, match] of assigned) owner.set(match.candidate.id, byKey.get(key)!);
  const samePayment = (a: AssignInput | undefined, b: AssignInput) =>
    a !== undefined && a.group !== undefined && a.group === b.group;

  const result = new Map<string, SettledMatch>();
  for (const [key, match] of assigned) {
    const input = byKey.get(key)!;
    const strict = match.status === 'received';
    const counts = (other: AssignInput, amountDelta: number) =>
      !strict || amountDelta <= other.toleranceCents;
    const rivalBooking = free
      .get(key)!
      .some(
        (r) =>
          r.candidate.id !== match.candidate.id &&
          counts(input, r.amountDelta) &&
          !samePayment(owner.get(r.candidate.id), input),
      );
    const rivalOccurrence = live.some(
      (other) =>
        other.key !== key &&
        !samePayment(other, input) &&
        free
          .get(other.key)!
          .some((r) => r.candidate.id === match.candidate.id && counts(other, r.amountDelta)),
    );
    result.set(key, {
      ...match,
      doubt: rivalBooking || rivalOccurrence ? 'several' : strict ? null : 'amount',
    });
  }
  return result;
}

/**
 * Status of an occurrence: from its match; else `missed` once the window has passed, `expected`
 * until then.
 */
export function occurrenceStatus(input: {
  dueDate: string;
  windowDays: number;
  today: string;
  match: { status: 'received' | 'deviating' } | null;
}): OccurrenceStatus {
  if (input.match) return input.match.status;
  return input.today > addDays(input.dueDate, input.windowDays) ? 'missed' : 'expected';
}

/** A price change the owner may accept: from `fromMonth` on the payment costs `amountCents`. */
export interface VersionSuggestion {
  paymentId: string;
  fromMonth: string;
  amountCents: number;
}

/** Suggestion for a deviating occurrence: the booked amount (positive), from the occurrence's month. */
export function versionSuggestion(
  paymentId: string,
  occ: Occurrence,
  booked: MatchCandidate,
): VersionSuggestion {
  return { paymentId, fromMonth: monthOf(occ.dueDate), amountCents: Math.abs(booked.amountCents) };
}
