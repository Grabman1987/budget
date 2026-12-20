import {
  assetsDebtsOf,
  monthEnds,
  netWorthChange,
  periodWindow,
  type AssetsDebtsDay,
  type NetWorthChange,
  type Period,
} from '@budget/domain';
import { and, eq, gt, isNull, lte, asc } from 'drizzle-orm';
import {
  ExchangeRateUnavailableError,
  bankTransferTransitCents,
  bridgeSavings,
  bridgeSummary,
  type BridgeKey,
  wealthBridge,
  fxOn,
  toEurCents,
  type BridgeSource,
} from '@budget/domain';
import { MissingFxRateError } from './errors';
import { bankTransferTransit } from './bank-transfer-transit';
import { overviewData } from './report-ledger';
import { portfolioFlows, rateTable } from './portfolio';
import { account, booking, bookingSplit, payee, trade, INCOME_TYPES } from '../schema';
import { earliestAccountDate, netWorthAsOf } from './portfolio';
import type { Executor } from './types';

/**
 * Report "Vermögen & Schulden": total assets and total debts at every month end of a period, the
 * net worth on top, and for each month the accounts behind it. Every month is read with
 * `netWorthAsOf`, the valuation behind Vermögen › Nettovermögen (no second calculation), so
 * assets plus debts equal the net worth of that day and the last month is today's net worth.
 */

export interface AssetsDebtsMonth extends AssetsDebtsDay {
  /** `YYYY-MM`. */
  month: string;
  /** The day read: the month's last day, or today while the month is running. */
  date: string;
  partial: boolean;
  /** At least one position of this day is valued by an estimate or not at all. */
  incomplete: boolean;
}

export interface AssetsDebtsHistory {
  period: Period;
  /** Day of the start value (its close), clamped to the first account. */
  from: string;
  to: string;
  months: AssetsDebtsMonth[];
  /** Start value on `from` against the net worth on `to`. */
  change: NetWorthChange;
}

export function assetsDebtsHistory(
  db: Executor,
  today: string,
  period: Period,
): AssetsDebtsHistory {
  const range = historyRange(db, today, period);
  if (!range) return { period, from: today, to: today, months: [], change: netWorthChange(0, 0) };
  const { from, to } = range;
  const meta = new Map(
    db
      .select({ id: account.id, name: account.name, type: account.type })
      .from(account)
      .all()
      .map((a) => [a.id, { id: a.id, name: a.name, type: a.type as string }]),
  );
  const months = monthEnds(from, to).map(({ month, date, partial }): AssetsDebtsMonth => {
    const valuation = netWorthAsOf(db, date);
    const day = assetsDebtsOf(valuation.byAccount, (id) => meta.get(id));
    if (day.netCents !== valuation.totalCents)
      throw new Error('Assets and debts disagree with the net worth');
    return { month, date, partial, incomplete: valuation.incomplete.length > 0, ...day };
  });
  const start = netWorthAsOf(db, from).totalCents;
  const end = months.length ? months[months.length - 1]!.netCents : start;
  return { period, from, to, months, change: netWorthChange(start, end) };
}

function historyRange(db: Executor, today: string, period: Period) {
  const earliest = earliestAccountDate(db);
  if (!earliest) return null;
  const { from, to } = periodWindow(period, today, earliest);
  return { from: from < earliest ? (earliest < to ? earliest : to) : from, to };
}

/** Separate read so detailed sources and historical FX are only loaded by the bridge. */
export function assetsDebtsBridge(db: Executor, today: string, period: Period) {
  const bridge = loadBridge(db, today, period);
  if (!bridge) return null;
  const { from, to, estimated, rows } = bridge;
  return { from, to, estimated, rows: bridgeSummary(rows) };
}

export function assetsDebtsBridgeRow(db: Executor, today: string, period: Period, key: BridgeKey) {
  const bridge = loadBridge(db, today, period);
  if (!bridge) return null;
  const { from, to, names, rows } = bridge;
  const row = rows[key];
  const accounts: Record<string, string> = {};
  for (const { accountId } of row.sources)
    if (accountId && names[accountId]) accounts[accountId] = names[accountId];
  return { from, to, names: accounts, ...row };
}
export type AssetsDebtsBridgeRow = NonNullable<ReturnType<typeof assetsDebtsBridgeRow>>;

function loadBridge(db: Executor, today: string, period: Period) {
  const range = historyRange(db, today, period);
  if (!range) return null;
  try {
    return readBridge(db, range);
  } catch (error) {
    if (error instanceof MissingFxRateError || error instanceof ExchangeRateUnavailableError)
      return null;
    throw error;
  }
}

function readBridge(db: Executor, { from, to }: { from: string; to: string }) {
  const start = netWorthAsOf(db, from),
    end = netWorthAsOf(db, to);
  const incomplete = [...start.incomplete, ...end.incomplete];
  if (incomplete.some((i) => i.quality === 'missing')) return null;
  const accounts = db
    .select({
      id: account.id,
      name: account.name,
      type: account.type,
      role: account.role,
      openingDate: account.openingDate,
      opening: account.openingBalanceCents,
      currency: account.currency,
    })
    .from(account)
    .where(isNull(account.deletedAt))
    .all();
  const investments = accounts.filter((a) => a.role === 'investment').map((a) => a.id);
  const overview = overviewData(db);
  const savings = bridgeSavings(overview, from, to);
  const future = new Set(overview.categories.filter((c) => c.class === 'future').map((c) => c.id));
  const rates = rateTable(db, to);
  const rows = db
    .select({
      accountId: booking.accountId,
      bookingId: booking.id,
      date: booking.date,
      currency: booking.currency,
      system: payee.systemKind,
      splitId: bookingSplit.id,
      contact: bookingSplit.contactId,
      category: bookingSplit.categoryId,
      role: account.role,
      transfer: booking.transferId,
      splitTransfer: bookingSplit.transferId,
      income: bookingSplit.incomeTypeId,
      amount: bookingSplit.amountCents,
    })
    .from(booking)
    .innerJoin(bookingSplit, eq(bookingSplit.bookingId, booking.id))
    .innerJoin(account, eq(account.id, booking.accountId))
    .leftJoin(payee, eq(payee.id, booking.payeeId))
    .where(
      and(
        isNull(account.deletedAt),
        isNull(booking.deletedAt),
        gt(booking.date, from),
        lte(booking.date, to),
        lte(account.openingDate, booking.date),
      ),
    )
    .orderBy(asc(booking.date), asc(booking.id), asc(bookingSplit.id))
    .all();
  const settlements = new Set(
    db
      .select({ id: trade.bookingId })
      .from(trade)
      .where(and(isNull(trade.deletedAt), gt(trade.date, from), lte(trade.date, to)))
      .all()
      .map((t) => t.id),
  );
  const movements: (BridgeSource & { date: string })[] = [];
  const transit = bankTransferTransit(db);
  for (const a of accounts) {
    // Net worth carries money in transit on the receiving account from
    // the debit date. Offset the posted leg when only one date is in scope.
    for (const t of transit.get(a.id) ?? []) {
      const inTransit = (day: string) =>
        bankTransferTransitCents(t.debitDate, t.receiptDate, t.amountCents, day);
      const change = inTransit(to) - inTransit(from);
      if (!change) continue;
      const date = change > 0 ? t.debitDate : t.receiptDate;
      movements.push({
        accountId: a.id,
        bookingId: t.receiptId,
        transferId: t.transferId,
        kind: 'transfer',
        date,
        cents: a.currency === 'EUR' ? change : toEurCents(change, fxOn(rates, a.currency, date)),
      });
    }
    if (a.openingDate > from && a.openingDate <= to && a.opening) {
      movements.push({
        accountId: a.id,
        date: a.openingDate,
        kind: 'opening',
        cents:
          a.currency === 'EUR'
            ? a.opening
            : toEurCents(a.opening, fxOn(rates, a.currency, a.openingDate)),
      });
    }
  }
  for (const r of rows) {
    const source = { accountId: r.accountId, bookingId: r.bookingId, date: r.date };
    const value =
      r.currency === 'EUR' ? r.amount : toEurCents(r.amount, fxOn(rates, r.currency, r.date));
    const transferId = r.splitTransfer ?? r.transfer;
    // The overview already resolves refunds against spending categories and
    // excludes principal. Match that exact split, never its entire booking.
    let kind: BridgeSource['kind'] = 'booking';
    if (r.system === 'reconciliation_adjustment') kind = 'reconciliation';
    else if (r.system === 'manual_adjustment') kind = 'manual';
    else if (savings.has(r.splitId)) kind = 'saved';
    else if (transferId) kind = 'transfer';
    else if (settlements.has(r.bookingId)) kind = 'trade';
    else if (r.contact) kind = 'contact';
    else if (
      !r.system &&
      r.role === 'investment' &&
      r.income === INCOME_TYPES.capital.id &&
      value > 0
    )
      kind = 'capital';
    else if (r.income) kind = 'otherIncome';
    else if (r.category) kind = future.has(r.category) ? 'future' : 'consumption';
    movements.push({ ...source, cents: value, kind, ...(transferId ? { transferId } : {}) });
  }
  const flows = investments.length
    ? portfolioFlows(db, {
        from,
        to,
        accounts: investments,
        referenceAccounts: investments,
        view: 'depot',
      })
    : [];
  return {
    from,
    to,
    estimated: incomplete.length > 0,
    names: Object.fromEntries(accounts.map((a) => [a.id, a.name])),
    rows: wealthBridge(
      accounts.map((a) => ({
        id: a.id,
        type: a.type,
        investment: a.role === 'investment',
        start: start.byAccount[a.id] ?? 0,
        end: end.byAccount[a.id] ?? 0,
      })),
      movements.sort((a, b) => a.date.localeCompare(b.date)),
      flows,
    ),
  };
}
export type AssetsDebtsBridge = NonNullable<ReturnType<typeof assetsDebtsBridge>>;
