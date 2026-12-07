import { cents, formatDecimal, matchesSearch } from '@budget/domain';
import { and, asc, inArray, isNull } from 'drizzle-orm';
import { account, category, contact, payee } from '../schema';
import type { Executor } from './types';
import { searchBookingIds } from './booking-search';
import { queryBookings, type ListedBooking } from './ledger-queries';
import { listContactAliases } from './contact-label';

export type SearchKind = 'account' | 'category' | 'payee' | 'contact' | 'booking';
export interface GlobalSearchResult {
  kind: SearchKind;
  id: string;
  label: string;
  detail: string | null;
}
export const GLOBAL_SEARCH_LIMIT = 5;

export interface GlobalSearchPage {
  results: GlobalSearchResult[];
  bookingTotal: number;
  nextBookingCursor: string | null;
}
export function globalSearch(
  db: Executor,
  query: string,
  history: Pick<GlobalSearchResult, 'kind' | 'id'>[] = [],
): GlobalSearchResult[] {
  return globalSearchPage(db, query, history).results;
}

export function globalSearchPage(
  db: Executor,
  query: string,
  history: Pick<GlobalSearchResult, 'kind' | 'id'>[] = [],
  bookingCursor: string | null = null,
): GlobalSearchPage {
  const text = query.trim();
  if ((text.length > 0 && text.length < 2) || text.length > 200)
    return { results: [], bookingTotal: 0, nextBookingCursor: null };
  const results: GlobalSearchResult[] = [];
  const rank = (ids: string[], id: string) => {
    const index = ids.indexOf(id);
    return index < 0 ? ids.length : index;
  };
  for (const [kind, table] of [
    ['account', account],
    ['category', category],
    ['payee', payee],
    ['contact', contact],
  ] as const) {
    const ids = history.filter((r) => r.kind === kind).map((r) => r.id);
    if (bookingCursor || (!text && !ids.length)) continue;
    // Aliases of a contact are searchable names of the same contact (#870).
    const aliasesOf = new Map<string, string[]>();
    if (kind === 'contact')
      for (const a of listContactAliases(db))
        aliasesOf.set(a.contactId, [...(aliasesOf.get(a.contactId) ?? []), a.alias]);
    const rows = db
      .select({ id: table.id, name: table.name })
      .from(table)
      .where(
        and(
          isNull(table.deletedAt),
          kind === 'account' ? isNull(account.closedAt) : undefined,
          text ? undefined : inArray(table.id, ids),
        ),
      )
      .orderBy(asc(table.name), asc(table.id))
      .all()
      // ponytail: scan lookup names in memory; add an index if the owner's catalog outgrows this.
      .filter(
        (row) =>
          !text ||
          matchesSearch(row.name, text) ||
          (aliasesOf.get(row.id) ?? []).some((alias) => matchesSearch(alias, text)),
      )
      .sort((a, b) => rank(ids, a.id) - rank(ids, b.id))
      .slice(0, text ? GLOBAL_SEARCH_LIMIT : 8);
    results.push(...rows.map((row) => ({ kind, id: row.id, label: row.name, detail: null })));
  }
  const page = text ? searchBookingIds(db, text, GLOBAL_SEARCH_LIMIT, bookingCursor) : null;
  let bookings: ListedBooking[];
  if (page) {
    const rows = page.ids.length
      ? queryBookings(db, { ids: page.ids, limit: page.ids.length }).items
      : [];
    const byId = new Map(rows.map((row) => [row.id, row]));
    bookings = page.ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });
  } else {
    const chosen = history.filter((r) => r.kind === 'booking').map((r) => r.id);
    const recent = queryBookings(db, { limit: GLOBAL_SEARCH_LIMIT }).items;
    const selected = chosen.length
      ? queryBookings(db, { ids: chosen, limit: chosen.length }).items
      : [];
    bookings = [...new Map([...selected, ...recent].map((row) => [row.id, row])).values()]
      .sort((a, b) => rank(chosen, a.id) - rank(chosen, b.id))
      .slice(0, Math.max(GLOBAL_SEARCH_LIMIT, chosen.length));
  }
  results.push(
    ...bookings.map((b) => ({
      kind: 'booking' as const,
      id: b.id,
      label: b.payeeName ?? b.transferAccountName ?? b.memo ?? 'Buchung',
      detail: `${b.date.slice(8, 10)}.${b.date.slice(5, 7)}.${b.date.slice(0, 4)} · ${formatDecimal(cents(b.amountCents))} ${b.currency} · ${b.accountName}${b.memo ? ` · ${b.memo}` : ''}`,
    })),
  );
  return {
    results,
    bookingTotal: page?.total ?? 0,
    nextBookingCursor: page?.next ?? null,
  };
}
