import { accountLiquidityForecast, projectUpcomingRegister } from '@budget/domain';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestDatabase, type OpenedDatabase } from '../client';
import { accountPreview, unbookedAccountOccurrences } from './account-preview';
import { accounts } from './entities';
import { createExpectedPayment } from './expected';
import { forecastInputs, loadFacts } from './rule-inputs';
import { seedBasics, testCtx as ctx } from './test-helpers';

const TODAY = '2026-03-02'; // a Monday
let opened: OpenedDatabase;
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
  accounts.update(opened.db, 'giro', { openingBalanceCents: 100_000 }, ctx);
});
afterEach(() => opened.close());

const plan = (over: Record<string, unknown>, amountCents: number) =>
  createExpectedPayment(
    opened.db,
    { accountId: 'giro', payeeId: 'p1', categoryId: 'miete', startDate: TODAY, ...over } as never,
    { validFrom: TODAY, amountCents },
    ctx,
    TODAY,
  );

const chart = () => accountPreview(opened.db, 'giro', 'EUR', TODAY, 14).points;
const register = () => {
  const schedules = unbookedAccountOccurrences(opened.db, 'giro', TODAY, TODAY, '2026-03-16');
  return projectUpcomingRegister(
    [],
    schedules.map((o) => ({ ...o, id: o.occurrenceId, date: o.dueDate })),
    [{ id: 'giro', balanceCents: 100_000, currency: 'EUR' }],
    TODAY,
  );
};
const heute = () => {
  const facts = loadFacts(opened.db, TODAY);
  const inputs = forecastInputs(facts, TODAY, { byAccount: { giro: 100_000, spar: 0 } });
  return accountLiquidityForecast(inputs.accountLiquidity, 14).withExpectedInflows.accounts.find(
    (a) => a.accountId === 'giro',
  )!;
};

it('F18: the account chart deducts a payment that is due today and still open', () => {
  plan({ name: 'Beitrag', rhythm: 'monthly', dueDay: 2 }, 5_000);
  expect(chart().at(-1)!.balanceCents).toBe(95_000);
});

it('F18: register, chart and Heute end the period on the same balance', () => {
  plan({ name: 'Beitrag', rhythm: 'monthly', dueDay: 2 }, 5_000);
  plan({ name: 'Sparen', rhythm: 'weekly', dueDay: 3, startDate: '2026-03-04' }, 1_000);
  // 4 and 11 March: two weekly dates, plus the one due today.
  expect({
    register: register().at(-1)!.balanceAfterCents,
    chart: chart().at(-1)!.balanceCents,
    heute: heute().days.at(-1)!.balanceCents,
  }).toEqual({ register: 93_000, chart: 93_000, heute: 93_000 });
});
