import {
  projectIndex,
  unitsHeld,
  documentedRealizedGain,
  sumValuationCents,
  type ProjectAccount,
  type ProjectFact,
} from '@budget/domain';
import { and, eq, isNull, lte } from 'drizzle-orm';
import {
  type account,
  type booking,
  type bookingSplit,
  INCOME_TYPES,
  price,
  trade,
  valuation,
  security,
  holding,
} from '../schema';
import { getEntity } from './entities';
import { portfolioBenchmark } from './portfolio-benchmark';
import { holdingValuationExportAsOf, netWorthValuationAsOf } from './portfolio';
import { positionCostDetailsAsOf } from './portfolio-summary';
import type { Executor } from './types';

type Row = {
  a: typeof account.$inferSelect;
  b: typeof booking.$inferSelect;
  s: typeof bookingSplit.$inferSelect;
};
type Fact = ProjectFact & { splitId: string; date: string; projectId: string | null };
const transferId = ({ b, s }: Row) => b.transferId ?? s.transferId;

/** A transfer can be tagged on either leg. Do not assign a shared account
 * value by name, or apportion it across projects by deposit size. */
export function projectInvestments(db: Executor, today: string, rows: Row[], facts: Fact[]) {
  const transfers = new Map<string, Set<string>>();
  const accounts = new Map<string, Row[]>();
  for (const row of rows) {
    const { a, b } = row;
    if (b.date < a.openingDate) continue;
    const id = transferId(row);
    if (id && b.projectId) {
      const tags = transfers.get(id) ?? new Set<string>();
      tags.add(b.projectId);
      transfers.set(id, tags);
    }
    if (a.role !== 'investment') continue;
    const group = accounts.get(a.id) ?? [];
    group.push(row);
    accounts.set(a.id, group);
  }
  const byProject = new Map<string, Set<string>>();
  for (const [id, group] of accounts) {
    for (const row of group) {
      for (const tag of transfers.get(transferId(row) ?? '') ?? []) {
        const ids = byProject.get(tag) ?? new Set<string>();
        ids.add(id);
        byProject.set(tag, ids);
      }
    }
  }
  const reports = new Map<
    string,
    { name: string | null; comparison: ReturnType<typeof projectIndex> | null }
  >();
  if (!byProject.size) return reports;
  const selected = portfolioBenchmark(db);
  const isEtf =
    !!selected.securityId && getEntity(db, security, selected.securityId)?.kind === 'etf';
  const quotes = new Map<string, number>();
  if (isEtf && selected.securityId) {
    for (const p of db
      .select()
      .from(price)
      .where(and(eq(price.securityId, selected.securityId), lte(price.date, today)))
      .all()) {
      if (p.currency === 'EUR' && Number.isSafeInteger(p.priceMicro))
        quotes.set(p.date, p.priceMicro);
    }
    // Weekends and holidays have no close: the last close stands for up to five days, so a
    // payment on a Saturday or a look at the report on a Sunday still compares. Older than that
    // stays a gap.
    for (const date of [...quotes.keys()].sort()) {
      const day = new Date(date + 'T00:00:00Z');
      for (let i = 1; i <= 5; i++) {
        day.setUTCDate(day.getUTCDate() + 1);
        const next = day.toISOString().slice(0, 10);
        if (quotes.has(next) || next > today) break;
        quotes.set(next, quotes.get(date)!);
      }
    }
  }
  const worth = netWorthValuationAsOf(db, today, { estimate: false });
  const holdings = holdingValuationExportAsOf(db, today, { estimate: false });
  const positions = positionCostDetailsAsOf(db, today, holdings);
  const valued = new Set(
    db
      .select()
      .from(valuation)
      .where(and(isNull(valuation.deletedAt), eq(valuation.date, today)))
      .all()
      .map((v) => v.accountId),
  );
  // Non-cash deliveries and opening positions cannot be reconstructed
  // from linked transfers, even if the securities have since been sold.
  const trades = db
    .select()
    .from(trade)
    .where(and(isNull(trade.deletedAt), lte(trade.date, today)))
    .all();
  const settlements = new Map(trades.map((t) => [t.bookingId, t]));
  const incomplete = new Set(
    trades
      .filter((t) => t.kind === 'delivery_in' || t.kind === 'delivery_out')
      .map((t) => t.accountId),
  );
  const positionKey = (row: { accountId: string; securityId: string }) =>
    JSON.stringify([row.accountId, row.securityId]);
  const history = new Map<string, typeof trades>();
  for (const t of trades) {
    const key = positionKey(t);
    const group = history.get(key) ?? [];
    group.push(t);
    history.set(key, group);
  }
  for (const group of history.values()) {
    if (!documentedRealizedGain(group).complete) incomplete.add(group[0]!.accountId);
  }
  for (const snapshot of db
    .select()
    .from(holding)
    .where(and(isNull(holding.deletedAt), lte(holding.asOf, today)))
    .all()) {
    const group = history.get(positionKey(snapshot)) ?? [];
    if (unitsHeld(undefined, group, snapshot.asOf) !== snapshot.unitsE8)
      incomplete.add(snapshot.accountId);
  }
  const factBySplit = new Map(facts.map((f) => [f.splitId, f]));
  const accountByBooking = new Map(rows.map(({ b }) => [b.id, b.accountId]));
  for (const [projectId, ids] of byProject) {
    const inputs: ProjectAccount[] = [];
    const external = facts.filter(
      (f) => f.projectId === projectId && !ids.has(accountByBooking.get(f.bookingId)!),
    );
    if (
      rows.some(({ a, b }) => (ids.has(a.id) || b.projectId === projectId) && b.currency !== 'EUR')
    ) {
      reports.set(projectId, { name: isEtf ? selected.name : null, comparison: null });
      continue;
    }
    const seenTransfers = new Set<string>();
    const internal = new Set<string>();
    for (const id of ids)
      for (const row of accounts.get(id)!) {
        const key = transferId(row);
        if (!key) continue;
        if (seenTransfers.has(key)) internal.add(key);
        seenTransfers.add(key);
      }
    for (const id of ids) {
      const group = accounts.get(id)!;
      const { a } = group[0]!;
      const held = positions.filter((p) => p.accountId === id);
      const manual = !held.length && ['p2p', 'other_asset'].includes(a.type);
      const missing = manual
        ? !valued.has(id)
        : holdings.values.some((v) => v.accountId === id && v.priceDate !== today);
      const input: ProjectAccount = {
        flows: [],
        internal: [],
        fees: [],
        unassigned: [],
        bookings: [],
        bookedEarnings: [],
        valueCents: missing ? null : (worth.byAccount[id] ?? null),
        basisKnown:
          !incomplete.has(id) &&
          a.openingBalanceCents === 0 &&
          held.every((p) => p.costCents !== null),
        openCents: manual
          ? 'manual'
          : held.some((p) => p.gainCents === null)
            ? null
            : sumValuationCents(held.map((p) => p.gainCents!)),
      };
      const seen = new Set<string>();
      for (const row of group) {
        const { b, s } = row;
        const source = { bookingId: b.id, date: b.date };
        const line = { ...source, amountCents: s.amountCents };
        const settlement = settlements.get(b.id);
        if (!seen.has(b.id)) {
          seen.add(b.id);
          input.bookings.push(source);
          if (settlement) {
            const fee =
              settlement.feeCents + (settlement.kind === 'fee' ? settlement.amountCents : 0);
            if (fee) input.fees.push({ ...source, amountCents: fee });
          }
        }
        if (settlement) continue;
        const transfer = transferId(row);
        if (transfer) {
          const tags = transfers.get(transfer);
          if (internal.has(transfer) && (!tags || (tags.size === 1 && tags.has(projectId))))
            input.internal.push(line);
          else if (tags?.size === 1 && tags.has(projectId)) input.flows.push(line);
          else input.unassigned.push(line);
        } else if (s.incomeTypeId === INCOME_TYPES.capital.id) input.bookedEarnings.push(line);
        else if (b.projectId === projectId && factBySplit.has(s.id)) {
          if (factBySplit.get(s.id)?.kind === 'cost')
            input.fees.push({ ...source, amountCents: -s.amountCents });
          input.bookedEarnings.push(line);
        } else input.unassigned.push(line);
      }
      inputs.push(input);
    }
    reports.set(projectId, {
      name: isEtf ? selected.name : null,
      comparison: projectIndex(inputs, external, quotes, quotes.get(today) ?? null, isEtf),
    });
  }
  return reports;
}
