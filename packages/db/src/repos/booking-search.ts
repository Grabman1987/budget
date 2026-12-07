import { matchesSearch, parseAmount } from '@budget/domain';
import { alias } from 'drizzle-orm/sqlite-core';
import { and, count, desc, eq, exists, isNull, or, sql, type SQLWrapper } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { account, booking, bookingSplit, category, contact, contactAlias, payee } from '../schema';
import type { Executor } from './types';

const stripAccents = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '');
const nonAscii = /\P{ASCII}/u;
const umlauts: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue' };
const expandUmlauts = (text: string) => text.replace(/[äöü]/g, (letter) => umlauts[letter]!);
const lower = (text: string) => text.normalize('NFC').toLowerCase().replaceAll('ß', 'ss');

export function registerBookingSearch(sqlite: Database.Database): void {
  sqlite.function(
    'booking_search_match',
    { deterministic: true },
    (value, plain, expanded, fuzzy) => {
      if (typeof value !== 'string' || typeof plain !== 'string' || typeof expanded !== 'string')
        return 0;
      const unicode = nonAscii.test(value);
      const folded = unicode ? lower(value) : value.toLowerCase();
      const normalized = unicode ? stripAccents(folded) : folded;
      return Number(
        normalized.includes(plain) ||
          normalized.includes(expanded) ||
          (unicode && stripAccents(expandUmlauts(folded)).includes(expanded)) ||
          (fuzzy === 1 && matchesSearch(normalized, plain)),
      );
    },
  );
}

function bookingTokens(text: string) {
  // Keep decimal amounts intact so their digits cannot match separate fields.
  const tokens = lower(text).match(
    /[−+-]?(?:\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?![\p{L}\p{N}])|[\p{L}\p{M}\p{N}]+/gu,
  );
  return [...new Set(tokens ?? [lower(text)])].filter((token) => stripAccents(token).length > 0);
}

export function searchBookingIds(db: Executor, text: string, limit: number, cursor: string | null) {
  const tokens = bookingTokens(text);
  if (!tokens.length) return { ids: [], total: 0, next: null };
  const splitContact = alias(contact, 'split_contact');
  const contactRoot = alias(contact, 'contact_root');
  const purpose = alias(category, 'purpose_category');
  const conditions = tokens.map((token) => {
    const plain = stripAccents(token);
    const expanded = stripAccents(expandUmlauts(token));
    // Keep the existing abbreviation search for a single word.
    const fuzzy = tokens.length === 1 && /^\p{L}+$/u.test(plain) ? 1 : 0;
    const match = (column: SQLWrapper) =>
      sql`booking_search_match(${column}, ${plain}, ${expanded}, ${fuzzy}) = 1`;
    const amount = /^[−+-]?\d[\d.,]*$/.test(token) ? parseAmount(token) : null;
    const amountMatch = amount?.ok
      ? /^[−+-]/.test(token)
        ? eq(booking.amountCents, amount.cents)
        : or(eq(booking.amountCents, amount.cents), eq(booking.amountCents, -amount.cents))
      : undefined;
    return or(
      match(payee.name),
      match(account.name),
      match(booking.memo),
      match(booking.bankRawText),
      match(booking.bankRawPayee),
      amountMatch,
      exists(
        db
          .select({ id: bookingSplit.id })
          .from(bookingSplit)
          .leftJoin(category, eq(category.id, bookingSplit.categoryId))
          .leftJoin(purpose, eq(purpose.id, bookingSplit.purposeCategoryId))
          .leftJoin(
            splitContact,
            and(eq(splitContact.id, bookingSplit.contactId), isNull(splitContact.deletedAt)),
          )
          .leftJoin(
            contactRoot,
            and(eq(contactRoot.id, splitContact.mergedIntoId), isNull(contactRoot.deletedAt)),
          )
          .where(
            and(
              eq(bookingSplit.bookingId, booking.id),
              or(
                match(bookingSplit.memo),
                match(category.name),
                match(purpose.name),
                match(splitContact.name),
                match(contactRoot.name),
                exists(
                  db
                    .select({ id: contactAlias.id })
                    .from(contactAlias)
                    .where(
                      and(
                        or(
                          eq(contactAlias.contactId, splitContact.id),
                          eq(contactAlias.contactId, contactRoot.id),
                        ),
                        isNull(contactAlias.deletedAt),
                        match(contactAlias.alias),
                      ),
                    ),
                ),
              ),
            ),
          ),
      ),
    );
  });
  const where = and(isNull(booking.deletedAt), isNull(account.deletedAt), ...conditions);
  const total = db
    .select({ count: count() })
    .from(booking)
    .innerJoin(account, eq(account.id, booking.accountId))
    .leftJoin(payee, eq(payee.id, booking.payeeId))
    .where(where)
    .get()!.count;
  const after = cursor
    ? sql`(${booking.date}, ${booking.id}) < (${cursor.slice(0, 10)}, ${cursor.slice(11)})`
    : undefined;
  const rows = total
    ? db
        .select({ id: booking.id, date: booking.date })
        .from(booking)
        .innerJoin(account, eq(account.id, booking.accountId))
        .leftJoin(payee, eq(payee.id, booking.payeeId))
        .where(and(where, after))
        .orderBy(desc(booking.date), desc(booking.id))
        .limit(limit + 1)
        .all()
    : [];
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  return {
    ids: rows.slice(0, limit).map((row) => row.id),
    total,
    next: last ? `${last.date}:${last.id}` : null,
  };
}
