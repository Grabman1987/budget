import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import {
  accountLiquidityForecast,
  addDays,
  assignMatches,
  candidateFits,
  convertCashCents,
  daysBetween,
  dueDates,
  incomePauseAmount,
  isLiquidityAccount,
  nextPayday,
  plannedEventOccurrences,
  type AccountLiquidityInput,
  type AccountLiquidityResult,
  type ForecastAccountItem,
} from '@budget/domain';
import { account, booking, expectedPayment, incomePause, payee, plannedEvent } from '../schema';
import { getEntity } from './entities';
import { listBookings } from './bookings';
import {
  bookedAmountIn,
  schedulePayment,
  transferLegs,
  upcoming,
  type UpcomingRow,
} from './expected';
import { fxRateOnOrBefore } from './prices';
import { balanceSeries } from './ledger-queries';
import {
  statementForecastLegs,
  statementLegacyKeys,
  statementOwnedBookingIds,
} from './statement-settlement-read';
import { unlinkedPayments, unlinkedTransferCredits } from './unlinked-payments';
import type { Executor } from './types';

/**
 * One source for everything that is still to come on an account (#1499, F18): the account table
 * (`/expected/register-next`), the account chart (`accountPreview`) and the warning of accounts
 * outside the budget read it. Heute and the liquidity report take the same facts from
 * `forecastInputs`; `forecast-surfaces.test.ts` holds all of them together.
 */

/** How far back an open obligation is still looked up; older ones are closed as missed. */
const OVERDUE_DAYS = 62;

/** Last day of the shared account horizon: the next payday plus 30 days, as on Heute. */
export const accountHorizonEnd = (asOf: string): string => addDays(nextPayday(asOf).day, 30);

const occurrenceKey = (o: { paymentId: string; dueDate: string }) => `${o.paymentId}|${o.dueDate}`;

/** Read-only matching shared by the account chart and the upcoming register. */
export function unbookedAccountOccurrences(
  db: Executor,
  accountId: string,
  asOf: string,
  from: string,
  to: string,
): UpcomingRow[] {
  return openOccurrences(
    db,
    accountId,
    asOf,
    from,
    to,
    upcoming(db, [from, addDays(asOf, -31)].sort()[0]!, to),
  );
}

function openOccurrences(
  db: Executor,
  accountId: string,
  asOf: string,
  from: string,
  to: string,
  planned: readonly UpcomingRow[],
): UpcomingRow[] {
  const replaced = statementLegacyKeys(db),
    booked = unlinkedPayments(db);
  const due = planned.filter(
    (o) =>
      o.dueDate >= from &&
      o.dueDate <= to &&
      o.accountId === accountId &&
      o.status === 'expected' &&
      !o.bookingId &&
      // The same rule as the household forecast: the amount is already on the account (#1456).
      !booked.has(occurrenceKey(o)) &&
      !replaced.has(occurrenceKey(o)),
  );
  if (due.length === 0) return due;
  const owned = statementOwnedBookingIds(db);
  // Match unlinked captures as well. The real matching worker is never run by a read.
  const rows = listBookings(db, { accountId, from: addDays(asOf, -OVERDUE_DAYS), to }).filter(
    (b) => !owned.has(b.id) && (b.status === 'pending' || b.date >= asOf),
  );
  const contacts = new Map<string, string | null>();
  const contactOf = (id: string | null) => {
    if (id === null) return null;
    if (!contacts.has(id)) contacts.set(id, getEntity(db, payee, id)?.contactId ?? null);
    return contacts.get(id)!;
  };
  const idsOf = (b: (typeof rows)[number]) =>
    [b.transferId, ...b.splits.map((s) => s.transferId)].filter((id) => id !== null);
  const legs = transferLegs(db, [...new Set(rows.flatMap(idsOf))]);
  const facts = rows.map((b) => ({
    b,
    facts: {
      accountId: b.accountId,
      payeeId: b.payeeId,
      payeeContactId: contactOf(b.payeeId),
      categoryIds: b.splits.flatMap((s) => (s.categoryId ? [s.categoryId] : [])),
      incomeTypeIds: b.splits.flatMap((s) => (s.incomeTypeId ? [s.incomeTypeId] : [])),
      transferLeg: idsOf(b).length > 0,
      wholeTransfer: b.transferId !== null,
      transferAccountIds: idsOf(b).flatMap((id) =>
        legs.get(id)!.flatMap((leg) => (leg.bookingId === b.id ? [] : [leg.accountId])),
      ),
    },
  }));
  const payments = new Map(
    [...new Set(due.map((o) => o.paymentId))].map((id) => [
      id,
      getEntity(db, expectedPayment, id)!,
    ]),
  );
  const matches = assignMatches(
    due.map((o) => ({
      key: o.occurrenceId,
      occurrence: {
        dueDate: o.dueDate,
        amountCents: o.amountCents,
        amountMaxCents: null,
        contactShareCents: o.contactShareCents,
      },
      candidates: facts
        .filter((c) => candidateFits(o, c.facts))
        .map(({ b }) => ({ id: b.id, date: b.date, amountCents: bookedAmountIn(b, o.currency) })),
      toleranceCents: payments.get(o.paymentId)!.amountToleranceCents,
      windowDays: payments.get(o.paymentId)!.dateWindowDays,
    })),
    new Set(planned.flatMap((o) => (o.bookingId ? [o.bookingId] : []))),
  );
  // Another amount is no proof that the date is paid: Heute keeps it as well until it is linked.
  return due.filter((o) => matches.get(o.occurrenceId)?.status !== 'received');
}

/** One movement still to come on an account, in the account's own terms. */
export interface AccountFlow {
  id: string;
  accountId: string;
  /** Due day; an open obligation of the past keeps its day here. */
  day: string;
  name: string;
  /** Signed, in `currency`. */
  cents: number;
  currency: string;
  kind: ForecastAccountItem['kind'];
  /** Expected income: never money that is certain. */
  expected: boolean;
  group?: 'need' | 'want' | 'future';
  /** The planned date behind it; on a receiving account seen from there (positive). */
  occurrence?: UpcomingRow;
  /** Receiving side of a planned transfer: the account that sends. */
  sourceAccountId?: string;
  /** The planned event behind it. */
  eventId?: string;
}

/** Suffix of the receiving side of a planned transfer, as in the household forecast. */
const RECEIPT_SUFFIX = '|target';

/**
 * Everything planned on the accounts up to `to`: each open date including overdue obligations and
 * those due today, receipts of planned transfers from other accounts (#1456), open card
 * settlements and planned events. Bookings recorded ahead are not in here; their dates are gone.
 */
export function accountFlows(
  db: Executor,
  accountIds: readonly string[],
  asOf: string,
  to: string,
  /** Only the receipts that come from these accounts. */
  receiptsFrom?: ReadonlySet<string>,
): AccountFlow[] {
  const wanted = new Set(accountIds);
  const targets = db
    .select({
      id: expectedPayment.id,
      from: expectedPayment.accountId,
      target: expectedPayment.targetAccountId,
    })
    .from(expectedPayment)
    .where(isNull(expectedPayment.deletedAt))
    .all();
  const receiving = new Map(
    targets.flatMap((p) =>
      p.target && wanted.has(p.target) && (!receiptsFrom || receiptsFrom.has(p.from ?? ''))
        ? [[p.id, p.target] as const]
        : [],
    ),
  );
  const pauses = db.select().from(incomePause).where(isNull(incomePause.deletedAt)).all();
  const sources = new Set([
    ...(receiptsFrom ?? wanted),
    ...targets.flatMap((p) => (receiving.has(p.id) && p.from ? [p.from] : [])),
  ]);
  const planned = upcoming(db, addDays(asOf, -OVERDUE_DAYS), to, { accountIds: [...sources] });
  const open = [...sources].flatMap((id) =>
    openOccurrences(db, id, asOf, addDays(asOf, -OVERDUE_DAYS), to, planned),
  );
  const flows: AccountFlow[] = [];
  const add = (o: UpcomingRow, sourceAccountId?: string) => {
    const transfer = sourceAccountId !== undefined;
    if (o.amountCents === 0) return;
    flows.push({
      id: o.occurrenceId,
      accountId: o.accountId!,
      day: o.dueDate,
      name: o.name,
      cents: o.amountCents,
      currency: o.currency,
      kind: transfer ? 'event' : o.amountCents > 0 ? 'income' : 'fixed',
      expected: !transfer && o.amountCents > 0,
      ...(o.categoryClass ? { group: o.categoryClass as NonNullable<AccountFlow['group']> } : {}),
      occurrence: o,
      ...(transfer ? { sourceAccountId } : {}),
    });
  };
  for (const o of open) {
    if (!wanted.has(o.accountId!)) continue;
    // Income that did not come by its day is no plan any more.
    if (o.kind === 'inflow' && o.dueDate < asOf) continue;
    const pause =
      o.kind === 'inflow'
        ? pauses.find(
            (p) =>
              p.expectedPaymentId === o.paymentId &&
              p.startDate <= o.dueDate &&
              o.dueDate <= p.endDate,
          )
        : undefined;
    add(
      pause
        ? {
            ...o,
            amountCents: incomePauseAmount({ ...o, expectedPaymentId: o.paymentId }, pause),
          }
        : o,
    );
  }
  if (receiving.size > 0) {
    const openKeys = new Set(open.map(occurrenceKey));
    const credits = unlinkedTransferCredits(db),
      unlinked = unlinkedPayments(db);
    const names = new Map(
      db
        .select({ id: account.id, name: account.name })
        .from(account)
        .all()
        .map((a) => [a.id, a.name]),
    );
    for (const o of planned) {
      const target = receiving.get(o.paymentId);
      // A receipt already on this account is in its bookings.
      if (!target || credits.has(occurrenceKey(o))) continue;
      const debitId = o.bookingId ?? unlinked.get(occurrenceKey(o))?.bookingId;
      const debit = debitId ? getEntity(db, booking, debitId) : undefined;
      // A debit dated ahead without its other leg: the money arrives with it.
      const day = debit
        ? debit.date > asOf && debit.date <= to && debit.transferId === null
          ? debit.date
          : null
        : openKeys.has(occurrenceKey(o))
          ? o.dueDate
          : null;
      if (day === null) continue;
      add(
        {
          ...o,
          occurrenceId: o.occurrenceId + RECEIPT_SUFFIX,
          kind: 'inflow',
          status: 'expected',
          bookingId: null,
          dueDate: day,
          accountId: target,
          accountName: names.get(target) ?? null,
          amountCents: -(debit?.amountCents ?? o.amountCents),
          categoryId: null,
          categoryName: null,
          categoryClass: null,
        },
        o.accountId ?? '',
      );
    }
  }
  for (const leg of statementForecastLegs(db, null, to, wanted))
    if (leg.bookingId === null)
      flows.push({
        id: leg.id,
        accountId: leg.accountId,
        day: leg.day,
        name: leg.kind === 'settlement' ? 'Abrechnungsausgleich' : 'Ausgabengutschrift',
        cents: leg.cents,
        currency: leg.currency,
        kind: 'event',
        expected: false,
      });
  for (const event of db.select().from(plannedEvent).where(isNull(plannedEvent.deletedAt)).all())
    if (event.enabled && event.accountId && wanted.has(event.accountId))
      for (const e of plannedEventOccurrences(event, addDays(asOf, 1), to))
        flows.push({
          id: `${e.eventId}|${e.date}`,
          accountId: event.accountId,
          day: e.date,
          name: e.name,
          cents: e.amountCents,
          currency: 'EUR',
          kind: 'event',
          expected: e.amountCents > 0,
          eventId: e.eventId,
        });
  return flows;
}

/** Amounts of the flows in the account's currency, `null` where a rate is missing. */
export function nativeAmounts(
  db: Executor,
  flows: readonly AccountFlow[],
  currencyOf: (accountId: string) => string,
  asOf: string,
): Map<string, number | null> {
  const rates = new Map<string, number | undefined>([['EUR', 1_000_000]]);
  const rate = (code: string) => {
    if (!rates.has(code)) rates.set(code, fxRateOnOrBefore(db, code, asOf)?.rateMicro);
    return rates.get(code);
  };
  return new Map(
    flows.map((flow) => {
      const own = currencyOf(flow.accountId);
      if (flow.currency === own) return [flow.id, flow.cents];
      const [from, to] = [rate(flow.currency), rate(own)];
      return [flow.id, from && to ? convertCashCents(flow.cents, from, to) : null];
    }),
  );
}

export interface ProjectedAccount {
  id: string;
  name: string;
  currency: string;
  overdraftLimitCents: number | null;
}

/** A row of the upcoming register: the planned date plus its amount in the account's currency. */
export interface RegisterOccurrence extends UpcomingRow {
  /** `null` when a rate is missing; `amountCents` stays in the payment's own currency. */
  accountAmountCents: number | null;
  accountCurrency: string;
  /** Set only for a row that is no planned payment: its planned event, `null` without one. */
  eventId?: string | null;
}

/** Everything still to come on all open accounts, for the account tables. */
export function registerOccurrences(db: Executor, asOf: string, to: string): RegisterOccurrence[] {
  const rows = db
    .select({ id: account.id, name: account.name, currency: account.currency })
    .from(account)
    .where(isNull(account.deletedAt))
    .all();
  const accounts = new Map(rows.map((a) => [a.id, a]));
  const flows = accountFlows(db, [...accounts.keys()], asOf, to);
  const amounts = nativeAmounts(db, flows, (id) => accounts.get(id)!.currency, asOf);
  return flows.map((flow) => ({
    ...(flow.occurrence ?? {
      occurrenceId: flow.id,
      paymentId: flow.id,
      name: flow.name,
      kind: flow.cents > 0 ? 'inflow' : 'outflow',
      dueDate: flow.day,
      status: 'expected',
      amountCents: flow.cents,
      currency: flow.currency,
      contactShareCents: 0,
      accountId: flow.accountId,
      accountName: accounts.get(flow.accountId)!.name,
      targetAccountId: null,
      payeeId: null,
      payeeName: null,
      contactId: null,
      contactName: null,
      categoryId: null,
      categoryName: null,
      categoryClass: null,
      incomeTypeId: null,
      incomeTypeName: null,
      bookingId: null,
      bookedAmountCents: null,
      suggestion: null,
      proposalId: null,
      bookedUnlinked: false,
      eventId: flow.eventId ?? null,
    }),
    accountAmountCents: amounts.get(flow.id) ?? null,
    accountCurrency: accounts.get(flow.accountId)!.currency,
  }));
}

/** The accounts as input of the shared account forecast, from `accountFlows` and future bookings. */
export function accountForecastInput(
  db: Executor,
  accounts: readonly ProjectedAccount[],
  asOf: string,
  to: string,
): AccountLiquidityInput & { unavailable: { day: string; currency: string }[] } {
  const flows = accountFlows(
    db,
    accounts.map((a) => a.id),
    asOf,
    to,
  );
  const currencies = new Map(accounts.map((a) => [a.id, a.currency]));
  const amounts = nativeAmounts(db, flows, (id) => currencies.get(id)!, asOf);
  const items = flows.map((flow): ForecastAccountItem => ({
    accountId: flow.accountId,
    day: flow.day < asOf ? asOf : flow.day,
    cents: amounts.get(flow.id) ?? 0,
    kind: flow.kind,
    expected: flow.expected,
    label: flow.name,
    ...(flow.group ? { group: flow.group } : {}),
    ...(flow.occurrence
      ? { ref: { paymentId: flow.occurrence.paymentId, dueDate: flow.occurrence.dueDate } }
      : {}),
  }));
  for (const a of accounts)
    for (const b of listBookings(db, { accountId: a.id, from: addDays(asOf, 1), to }))
      items.push({
        accountId: a.id,
        day: b.date,
        cents: b.amountCents,
        kind: 'event',
        expected: false,
        label: b.memo ?? 'Buchung',
      });
  const recurring = (paymentId: string) => {
    const p = getEntity(db, expectedPayment, paymentId)!;
    return (
      p.endDate === null ||
      dueDates(schedulePayment(p), p.startDate ?? p.createdAt.slice(0, 10), p.endDate).length > 1
    );
  };
  const missing = flows.filter((flow) => amounts.get(flow.id) === null);
  return {
    startDay: asOf,
    through: to,
    variableMonthlyCents: 0,
    items: items.filter((item) => item.day > asOf),
    dayZeroItems: items.filter((item) => item.day <= asOf),
    missingFx: missing.map((flow) => ({
      paymentId: flow.occurrence?.paymentId ?? flow.id,
      dueDate: flow.day,
      currency: flow.currency,
    })),
    accounts: accounts.map((a) => {
      const safe = flows
        .filter((f) => f.accountId === a.id && f.expected && f.occurrence)
        .sort((x, y) => x.day.localeCompare(y.day))
        .find((f) => recurring(f.occurrence!.paymentId));
      return {
        id: a.id,
        name: a.name,
        balanceCents: balanceSeries(db, a.id, { from: asOf, to: asOf })[0]!.balanceCents,
        overdraftLimitCents: a.overdraftLimitCents,
        ...(safe ? { nextSafeInflowDay: safe.day } : {}),
      };
    }),
    unavailable: missing.map((flow) => ({
      day: flow.day,
      currency:
        flow.currency !== 'EUR' && !fxRateOnOrBefore(db, flow.currency, asOf)
          ? flow.currency
          : currencies.get(flow.accountId)!,
    })),
  };
}

/** Planned transfers into these accounts from an account without a path here, e.g. a reserve. */
function outsideReceipts(
  db: Executor,
  accountIds: readonly string[],
  asOf: string,
  to: string,
): ForecastAccountItem[] {
  const own = new Set(accountIds);
  const outside = db
    .select({ from: expectedPayment.accountId, target: expectedPayment.targetAccountId })
    .from(expectedPayment)
    .where(and(isNull(expectedPayment.deletedAt), isNotNull(expectedPayment.targetAccountId)))
    .all()
    .filter((p) => own.has(p.target!) && p.from !== null && !own.has(p.from));
  if (outside.length === 0) return [];
  const sources = new Set(outside.map((p) => p.from!));
  const flows = accountFlows(
    db,
    [...new Set(outside.map((p) => p.target!))],
    asOf,
    to,
    sources,
  ).filter((f) => f.sourceAccountId && sources.has(f.sourceAccountId));
  const amounts = nativeAmounts(db, flows, () => 'EUR', asOf);
  return flows.flatMap((f) => {
    const cents = amounts.get(f.id);
    return cents == null
      ? []
      : [
          {
            accountId: f.accountId,
            day: f.day < asOf ? asOf : f.day,
            cents,
            kind: f.kind,
            expected: false,
            outsideHousehold: true as const,
            label: f.name,
            ref: { paymentId: f.occurrence!.paymentId, dueDate: f.occurrence!.dueDate },
          },
        ];
  });
}

/** Account paths of Heute and the liquidity report, plus cash accounts outside the budget. */
export type AccountLiquidityView = AccountLiquidityResult & { offBudget?: AccountLiquidityResult };

/**
 * The paths of the budget accounts and, apart from them, of cash accounts outside the budget that
 * have an agreed credit line (a broker's settlement account). The latter never enter the household.
 */
export function accountLiquidityView(
  db: Executor,
  input: AccountLiquidityInput,
  asOf: string,
): AccountLiquidityView | null {
  if (!input.accounts.some((a) => a.paymentAccount)) return null;
  const to = accountHorizonEnd(asOf);
  const days = daysBetween(asOf, to);
  const outside = db
    .select()
    .from(account)
    .where(and(isNull(account.deletedAt), isNull(account.closedAt), eq(account.currency, 'EUR')))
    .all()
    .filter(
      (a) =>
        a.overdraftLimitCents !== null &&
        a.openingDate <= asOf &&
        a.type !== 'credit_card' &&
        a.type !== 'loan' &&
        !isLiquidityAccount(a, asOf),
    );
  const receipts = outsideReceipts(
    db,
    input.accounts.map((a) => a.id),
    asOf,
    to,
  );
  return {
    ...accountLiquidityForecast({ ...input, items: [...input.items, ...receipts] }, days),
    ...(outside.length > 0
      ? {
          offBudget: accountLiquidityForecast(accountForecastInput(db, outside, asOf, to), days),
        }
      : {}),
  };
}
