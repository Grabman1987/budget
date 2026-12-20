import { addDays, addMonths, daysBetween, lastDayOfMonth, monthOf } from '../date';
import { isBusinessDayAT } from './holidays';

export type Rhythm = 'weekly' | 'monthly' | 'quarterly' | 'semiannual' | 'yearly';
/** What to do when the due day is no business day: keep it, move to the previous or next one. */
export type DateShift = 'none' | 'before' | 'after';

/** The part of an expected payment that decides when it falls due. */
export interface ScheduleRule {
  rhythm: Rhythm;
  /** 1–31; 31, or any day past the month end, means the last day of the month. */
  dueDay: number;
  /** Yearly: the month; quarterly and semiannual: the first month of the cycle. */
  dueMonth: number | null;
  dateShift: DateShift;
  startDate: string | null;
  endDate: string | null;
  /** Weekly only: one due date every n weeks (1-52); absent, null or 1 = every week. */
  intervalWeeks?: number | null;
  intervalMonths?: number | null;
  /** First occurrence or creation month for monthly plans without a start date. */
  anchorDate?: string;
  /** Inclusive pauses apply to the final shifted date; they never move the rhythm anchor. */
  pauses?: readonly { fromDate: string; throughDate: string }[];
}

/** Weeks between two due dates of a weekly rhythm (absent or invalid = 1). */
export const weekInterval = (n: number | null | undefined): number =>
  Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 52 ? (n as number) : 1;

export const monthInterval = (n: number | null | undefined): number =>
  n != null && Number.isInteger(n) && n >= 2 && n <= 11 ? n : 1;

const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));

const STEP: Record<Rhythm, number> = {
  weekly: 0,
  monthly: 1,
  quarterly: 3,
  semiannual: 6,
  yearly: 12,
};

/** `day` itself when it is a business day, else the previous (`before`) or next (`after`) one. */
export function shiftToBusinessDay(day: string, shift: DateShift): string {
  if (shift === 'none') return day;
  const step = shift === 'before' ? -1 : 1;
  let d = day;
  while (!isBusinessDayAT(d)) d = addDays(d, step);
  return d;
}

/** First month of the cycle (1–12): due month, else the start month, else January. */
const anchorMonth = (rule: ScheduleRule): number =>
  rule.dueMonth ?? (rule.startDate ? Number(rule.startDate.slice(5, 7)) : 1);

/**
 * Due dates in `from`..`to` (both included), ascending. The base day of a month is `dueDay`
 * clamped to the month; the shift is applied after that and may cross a month end, so the range
 * test runs on the shifted day. Start and end date bound the shifted day as well.
 */
export function dueDates(rule: ScheduleRule, from: string, to: string): string[] {
  if (to < from) return [];
  const paused = (day: string) =>
    rule.pauses?.some((p) => p.fromDate <= day && day <= p.throughDate) ?? false;
  if (rule.rhythm === 'weekly') {
    // Weekly schedules keep their weekday across month/year boundaries.
    if (!rule.startDate) throw new RangeError('Weekly schedules need a start date');
    const anchor = rule.startDate;
    const stepDays = 7 * weekInterval(rule.intervalWeeks);
    const first = Math.max(0, Math.floor(daysBetween(anchor, from) / stepDays) - 1);
    const out: string[] = [];
    for (
      let base = addDays(anchor, first * stepDays);
      base <= addDays(to, 7);
      base = addDays(base, stepDays)
    ) {
      const day = shiftToBusinessDay(base, rule.dateShift);
      if (
        day >= from &&
        day <= to &&
        (!rule.endDate || day <= rule.endDate) &&
        (!rule.startDate || day >= rule.startDate) &&
        !paused(day)
      )
        out.push(day);
    }
    return [...new Set(out)].sort();
  }
  const step = rule.rhythm === 'monthly' ? monthInterval(rule.intervalMonths) : STEP[rule.rhythm];
  const anchor =
    rule.rhythm === 'monthly'
      ? monthIndex(rule.startDate ?? rule.anchorDate ?? '1970-01')
      : anchorMonth(rule);
  const out: string[] = [];
  // One month of slack on both sides: a shift can move a day across the month end.
  for (let m = addMonths(monthOf(from), -1); m <= addMonths(monthOf(to), 1); m = addMonths(m, 1)) {
    if (step > 1 && (monthIndex(m) - anchor) % step !== 0) continue;
    const last = lastDayOfMonth(m);
    const base =
      Number(last.slice(8)) < rule.dueDay ? last : `${m}-${String(rule.dueDay).padStart(2, '0')}`;
    const day = shiftToBusinessDay(base, rule.dateShift);
    if (day < from || day > to) continue;
    if (rule.startDate && day < rule.startDate) continue;
    if (rule.endDate && day > rule.endDate) continue;
    if (paused(day)) continue;
    out.push(day);
  }
  return out;
}

/**
 * One rhythm after a booking, clamped at month end without changing its original due day.
 * `intervalWeeks` only applies to the weekly rhythm.
 */
export function nextRepeatDate(
  day: string,
  rhythm: Rhythm,
  intervalWeeks?: number | null,
  intervalMonths?: number | null,
): string {
  if (rhythm === 'weekly') return addDays(day, 7 * weekInterval(intervalWeeks));
  const month = addMonths(
    monthOf(day),
    rhythm === 'monthly' ? monthInterval(intervalMonths) : STEP[rhythm],
  );
  const last = lastDayOfMonth(month);
  return `${month}-${String(Math.min(Number(day.slice(8)), Number(last.slice(8)))).padStart(2, '0')}`;
}

/** Whole days between two days, absolute. */
export const dayDistance = (a: string, b: string): number => Math.abs(daysBetween(a, b));
