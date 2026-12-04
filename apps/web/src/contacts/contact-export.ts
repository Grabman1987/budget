import type { ContactMovement } from '@budget/domain';
import { earmarkPairs, statementRows } from './contact-statement-rows';

type RowModelInput = Parameters<typeof statementRows>[0];

/** One money-carrying row of the statement as the owner sees it (earmarks and merged halves excluded). */
export interface ExportItem {
  splitId: string;
  /** ISO day. */
  date: string;
  /** Payee or row label. */
  label: string;
  note: string;
  ausgelegtCents: number;
  zurueckCents: number;
  geschenkCents: number;
}

/** `1.234,56`, `-800,00`: German grouping and comma, plain ASCII minus, no currency sign. */
export function exportAmount(cents: number): string {
  const abs = Math.abs(cents);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${cents < 0 ? '-' : ''}${whole},${String(abs % 100).padStart(2, '0')}`;
}

/** `2026-03-07` -> `07.03.2026`. */
export const exportDay = (day: string) =>
  `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;

/**
 * Rows of the statement with their columns from the shared row model. `hidden` rows (settled pairs
 * while „Erledigte zeigen“ is off) are skipped; they net to zero, so sums stay the statement's.
 */
export function exportItems(
  statement: RowModelInput,
  describe: (movement: ContactMovement) => { label: string; note: string },
  hidden: ReadonlySet<string> = new Set(),
): ExportItem[] {
  const { bySplit } = statementRows(statement);
  const { labels: earmarks } = earmarkPairs(statement.movements);
  return statement.movements.flatMap((movement) => {
    const row = bySplit.get(movement.splitId);
    if (!row || row.merged || earmarks.has(movement.splitId) || hidden.has(movement.splitId))
      return [];
    if (!row.ausgelegtCents && !row.zurueckCents && !row.geschenkCents) return [];
    return [
      {
        splitId: movement.splitId,
        date: movement.date,
        ...describe(movement),
        ausgelegtCents: row.ausgelegtCents,
        zurueckCents: row.zurueckCents,
        geschenkCents: row.geschenkCents,
      },
    ];
  });
}

/** Σ Ausgelegt − Σ Zurück of the items; gifts are never part of it. */
export const itemsBalance = (items: readonly ExportItem[]) =>
  items.reduce((sum, item) => sum + item.ausgelegtCents - item.zurueckCents, 0);

/**
 * Clipboard text: `* <Posten> (<TT.MM.JJJJ>), <Betrag>` per row (Ausgelegt positive, Zurück
 * negative, gifts with the suffix „ (Geschenk)“ and not counted), then `Summe: <Saldo>`.
 */
export function exportText(items: readonly ExportItem[], money = exportAmount): string {
  const lines = items.flatMap((item) => {
    const posten = `${item.label}${item.note && item.note !== item.label ? ` – ${item.note}` : ''}`;
    const head = `* ${posten} (${exportDay(item.date)}), `;
    const net = item.ausgelegtCents - item.zurueckCents;
    return [
      ...(net ? [`${head}${money(net)}`] : []),
      ...(item.geschenkCents ? [`${head}${money(item.geschenkCents)} (Geschenk)`] : []),
    ];
  });
  return [...lines, `Summe: ${money(itemsBalance(items))}`].join('\n');
}

export interface MerchantGroup {
  label: string;
  items: ExportItem[];
  ausgelegtCents: number;
  zurueckCents: number;
  geschenkCents: number;
}

/** Items grouped by label, largest Ausgelegt first (ties alphabetical); items keep date order. */
export function merchantGroups(items: readonly ExportItem[]): MerchantGroup[] {
  const groups = new Map<string, MerchantGroup>();
  for (const item of items) {
    let group = groups.get(item.label);
    if (!group) {
      group = {
        label: item.label,
        items: [],
        ausgelegtCents: 0,
        zurueckCents: 0,
        geschenkCents: 0,
      };
      groups.set(item.label, group);
    }
    group.items.push(item);
    group.ausgelegtCents += item.ausgelegtCents;
    group.zurueckCents += item.zurueckCents;
    group.geschenkCents += item.geschenkCents;
  }
  return [...groups.values()].sort(
    (a, b) => b.ausgelegtCents - a.ausgelegtCents || a.label.localeCompare(b.label, 'de'),
  );
}
