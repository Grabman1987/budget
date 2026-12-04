import { expect, it } from 'vitest';
import type { ContactMovement } from '@budget/domain';
import {
  exportAmount,
  exportItems,
  exportText,
  itemsBalance,
  merchantGroups,
} from './contact-export';
import { GIFT_MEMO, statementRows } from './contact-statement-rows';

const move = (
  splitId: string,
  date: string,
  amountCents: number,
  payeeName: string | null,
  memo: string | null = null,
) =>
  ({ splitId, bookingId: `b-${splitId}`, date, amountCents, payeeName, memo }) as ContactMovement;

const movements = [
  move('o1', '2026-08-03', -123456, 'Händler X', 'Werkzeug'),
  move('o2', '2026-08-10', -2000, 'Händler Y'),
  move('o3', '2026-08-12', -1500, 'Händler X'),
  move('r1', '2026-08-20', 80000, null),
  move('g1', '2026-08-25', 1500, null, GIFT_MEMO),
];
const statement = {
  movements,
  receipts: [
    { receiptSplitId: 'r1', allocations: [{ outlaySplitId: 'o1', amountCents: 80000 }] },
    { receiptSplitId: 'g1', allocations: [{ outlaySplitId: 'o3', amountCents: 1500 }] },
  ],
};
const describe = (m: ContactMovement) => ({
  label: m.payeeName ?? 'Kontakt A',
  note: m.memo?.trim() ?? '',
});

it('formats German amounts with thousands separator and sign', () => {
  expect(exportAmount(123456)).toBe('1.234,56');
  expect(exportAmount(-80000)).toBe('-800,00');
  expect(exportAmount(5)).toBe('0,05');
  expect(exportAmount(100000000)).toBe('1.000.000,00');
});

it('lists rows as bullet lines, gifts with suffix and not counted, Summe = balance', () => {
  const items = exportItems(statement, describe);
  expect(exportText(items).split('\n')).toEqual([
    '* Händler X – Werkzeug (03.08.2026), 1.234,56',
    '* Händler Y (10.08.2026), 20,00',
    '* Händler X (12.08.2026), 15,00 (Geschenk)',
    '* Kontakt A (20.08.2026), -800,00',
    'Summe: 454,56',
  ]);
  const rows = statementRows(statement).rows;
  expect(itemsBalance(items)).toBe(rows[rows.length - 1]!.balanceCents);
});

it('skips hidden rows and the sum stays that of the visible rows', () => {
  const items = exportItems(statement, describe, new Set(['o2']));
  expect(items.map((i) => i.splitId)).toEqual(['o1', 'o3', 'r1']);
  expect(exportText(items).endsWith('Summe: 434,56')).toBe(true);
});

it('groups by merchant, largest Ausgelegt first, with sums', () => {
  const groups = merchantGroups(exportItems(statement, describe));
  expect(
    groups.map((g) => [g.label, g.items.length, g.ausgelegtCents, g.zurueckCents, g.geschenkCents]),
  ).toEqual([
    ['Händler X', 2, 123456, 0, 1500],
    ['Händler Y', 1, 2000, 0, 0],
    ['Kontakt A', 1, 0, 80000, 0],
  ]);
});
