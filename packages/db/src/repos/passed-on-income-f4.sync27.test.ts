// F4 (issue #1499): income passed on again is an outflow with an income type and no category.
import { incomeExpenseRows } from '@budget/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type OpenedDatabase } from '../client';
import { INCOME_TYPES } from '../schema';
import { allocationMonth } from './allocation';
import { createBooking } from './bookings';
import { cashflowReport } from './cashflow-report';
import { readInbox } from './inbox';
import { monthFlowReport, monthResultRead } from './month-reports';
import { budget } from './queries';
import { overviewData } from './report-ledger';
import { incomeExpenseReport } from './report-tables';
import { ruleInputs } from './rule-inputs';
import { seedBasics, testCtx as ctx } from './test-helpers';

const MONTH = '2026-03';
const TODAY = '2026-04-20';
let opened: OpenedDatabase;
const book = (amountCents: number, typeId: string, day = 10) =>
  createBooking(
    opened.db,
    {
      accountId: 'giro',
      date: `${MONTH}-${day}`,
      amountCents,
      status: 'confirmed',
      splits: [{ amountCents, incomeTypeId: typeId }],
    },
    ctx,
  );
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
});
afterEach(() => opened.close());

describe('income passed on', () => {
  it('lowers Zu verteilen by exactly the amount and needs no classification', () => {
    const before = budget(opened.db, [MONTH])[0]!.toBeAssignedCents;
    book(-12_000, INCOME_TYPES.gift.id);
    expect(budget(opened.db, [MONTH])[0]!.toBeAssignedCents - before).toBe(-12_000);
    expect(JSON.stringify(readInbox(opened.db, TODAY))).not.toContain('uncategorized');
  });

  it('lowers income once in every figure and is no spending', () => {
    book(200_000, INCOME_TYPES.salary.id);
    book(30_000, INCOME_TYPES.gift.id, 11);
    book(-12_000, INCOME_TYPES.gift.id, 12);
    const net = 218_000;

    const splits = overviewData(opened.db).splits;
    expect(splits.filter((s) => s.kind === 'spend')).toEqual([]);
    expect(splits.reduce((sum, s) => sum + s.amountCents, 0)).toBe(net);

    const result = monthResultRead(opened.db, TODAY, MONTH);
    expect(result).toMatchObject({ earnedCents: net, consumptionCents: 0, restCents: net });

    const report = incomeExpenseReport(opened.db, TODAY);
    const rows = incomeExpenseRows(
      report.months.filter((m) => m.month === MONTH),
      report,
      new Set(),
    );
    const row = (key: string) => rows.find((r) => r.key === key)?.vals;
    expect([row('inc'), row('exp'), row('net')]).toEqual([[net], [0], [net]]);
    expect(row('cat:unclassified')).toBeUndefined();

    const cash = cashflowReport(opened.db, TODAY, `${MONTH}..${MONTH}`);
    expect(cash.totals).toMatchObject({ incomeCents: net, needCents: 0, wantCents: 0 });

    expect(allocationMonth(opened.db, MONTH).incomeCents).toBe(net);
    expect(ruleInputs(opened.db, TODAY).allocByMonth?.[MONTH]?.incomeCents).toBe(net);
  });

  it('keeps the money flow equal to the income when a type falls below zero', () => {
    book(200_000, INCOME_TYPES.salary.id);
    book(-12_000, INCOME_TYPES.gift.id, 12);
    const { flow } = monthFlowReport(opened.db, TODAY, MONTH, 'month');
    expect(JSON.stringify(flow)).toContain('188000');
    expect(JSON.stringify(flow)).not.toContain('200000');
  });
});
