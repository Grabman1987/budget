import { variableDaily, type VariableSpending } from './liquidity';
import { sameDayInMonths, type LiquidityPoint } from './report';

export interface CashRow {
  day: string;
  label: string;
  cents: number;
  accountId?: string;
  bookingId?: string;
  incomeId?: string;
  savingsId?: string;
}

export interface LiquidityPlan {
  points: LiquidityPoint[];
  rows: CashRow[];
}

/** Keep the same variable schedule and reject any incomplete source breakdown. */
export function liquidityPlan(
  points: LiquidityPoint[],
  fixed: CashRow[],
  spending: VariableSpending,
): LiquidityPlan | null {
  const variable = variableDaily(spending);
  const rows = [...fixed];
  for (const { day } of points.slice(1)) {
    const cents = -Math.max(0, variable(day));
    if (cents) rows.push({ day, cents, label: 'Variable Ausgaben' });
  }
  rows.sort((a, b) => a.day.localeCompare(b.day));
  let balance = 0;
  let i = 0;
  for (const point of points) {
    while (rows[i]?.day === point.day) balance += rows[i++]!.cents;
    if (!Number.isSafeInteger(balance) || balance !== point.balanceCents) return null;
  }
  return i === rows.length ? { points, rows } : null;
}

export interface LiquidityChanges {
  income?: { id: string; from: string; to: string; cents: number };
  costs?: { from: string; cents: number };
  purchase?: { day: string; cents: number };
  /** Replace an external payment, or add a new transfer out of budget cash. */
  savings?: { id: string; from: string; cents: number };
}

type Balance = Pick<LiquidityPoint, 'day' | 'balanceCents'>;

function summarize(points: Balance[]) {
  return {
    points,
    end: points.at(-1)!,
    low: points.reduce((a, b) => (a.balanceCents <= b.balanceCents ? a : b)),
    firstNegative: points.find((p) => p.balanceCents < 0),
  };
}

/** Overlay only the differences on the report's unbuffered daily closes. */
export function compareLiquidity(
  { points, rows }: LiquidityPlan,
  { income, costs, purchase, savings }: LiquidityChanges,
) {
  if (points.length < 2) return null;
  const days = new Set(points.slice(1).map((p) => p.day));
  const changes: CashRow[] = [];
  const last = points.at(-1)!.day;
  const add = (day: string, label: string, cents: number) => {
    if (cents !== 0) changes.push({ day, label, cents });
  };
  if (income) {
    if (
      !days.has(income.from) ||
      !days.has(income.to) ||
      income.from > income.to ||
      income.cents < 0
    )
      return null;
    const receipts = rows.filter(
      (r) => r.incomeId === income.id && r.day >= income.from && r.day <= income.to,
    );
    if (!receipts.length) return null;
    for (const row of receipts) add(row.day, row.label, income.cents - row.cents);
  }
  if (purchase) {
    if (!days.has(purchase.day) || purchase.cents < 0) return null;
    add(purchase.day, 'Einmalige Ausgabe', -purchase.cents);
  }
  if (savings && (savings.cents < 0 || !days.has(savings.from))) return null;
  if (savings?.id) {
    const payments = rows.filter((r) => r.savingsId === savings.id && r.day >= savings.from);
    if (!payments.length) return null;
    for (const row of payments) add(row.day, row.label, -savings.cents - row.cents);
  }
  for (const [label, rate] of [
    ['Monatliche Kosten', costs],
    ['Sparrate', savings?.id ? undefined : savings],
  ] as const) {
    if (!rate) continue;
    if (!days.has(rate.from)) return null;
    for (let i = 0; ; i++) {
      const day = sameDayInMonths(rate.from, i);
      if (day > last) break;
      add(day, label, -rate.cents);
    }
  }
  if ([income, costs, savings, purchase].some((a) => a && !Number.isSafeInteger(a.cents)))
    return null;
  changes.sort((a, b) => a.day.localeCompare(b.day));
  let difference = 0;
  let index = 0;
  const scenario: Balance[] = [];
  for (const point of points) {
    while (changes[index]?.day === point.day) {
      difference += changes[index++]!.cents;
      if (!Number.isSafeInteger(difference)) return null;
    }
    const balanceCents = point.balanceCents + difference;
    if (!Number.isSafeInteger(balanceCents)) return null;
    scenario.push({ day: point.day, balanceCents });
  }
  return {
    plan: summarize(points),
    scenario: summarize(changes.length ? scenario : points),
    changes,
    difference,
  };
}
