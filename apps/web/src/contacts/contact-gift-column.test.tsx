// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { contactStatement, type ContactMovement } from '@budget/domain';
import { ContactMovementTable } from './contact-movement-table';
import { GIFT_MEMO } from './contact-statement-rows';
import type { Statement } from './contacts-page';

afterEach(cleanup);

const move = (
  splitId: string,
  date: string,
  amountCents: number,
  extra: Partial<ContactMovement> = {},
) =>
  ({
    splitId,
    bookingId: `b-${splitId}`,
    date,
    amountCents,
    memo: null,
    bookingAmountCents: amountCents,
    payeeName: 'Händler X',
    ...extra,
  }) as ContactMovement;

// Invented: a gift taken over (800) and a surplus of the contact kept as a gift (400).
const movements = [
  move('o1', '2026-10-01', -3000),
  move('o2', '2026-10-02', -800),
  move('g1', '2026-10-02', 800, { memo: GIFT_MEMO, bookingAmountCents: 0, payeeName: null }),
  move('r1', '2026-10-03', 3500),
  move('k1', '2026-10-04', -400, {
    memo: 'Geschenk erhalten',
    creditSourceSplitId: 'r1',
    bookingAmountCents: 0,
    payeeName: null,
  }),
];
const statement = {
  contact: { id: 'c', name: 'Kontakt A' },
  asOf: '2026-10-20',
  ...contactStatement(movements, [
    {
      receiptSplitId: 'g1',
      allocations: [{ outlaySplitId: 'o2', amountCents: 800 }],
      creditCents: 0,
    },
    {
      receiptSplitId: 'r1',
      allocations: [{ outlaySplitId: 'o1', amountCents: 3000 }],
      creditCents: 500,
    },
  ]),
} as unknown as Statement;

const mount = (rows: ContactMovement[]) =>
  render(
    <ContactMovementTable
      statement={statement}
      movements={rows}
      title="Oktober 2026"
      caption="Kontaktbuchungen"
      carry
      onOpen={() => undefined}
    />,
  );

it('shows a gift once in its own column, with footer sums, and the rows add up', () => {
  mount(statement.movements);
  const table = screen.getByRole('table', { name: 'Kontaktbuchungen' });
  expect(
    within(table)
      .getAllByRole('columnheader')
      .map((h) => h.textContent),
  ).toContain('Geschenk');
  const rows = [...table.querySelectorAll('tbody tr.contact-row')];
  // The counter-receipt is merged into its outlay: 4 rows for 5 movements.
  expect(rows).toHaveLength(4);
  const cells = (row: Element, cls: string) => row.querySelector(`.${cls}`)!.textContent;
  expect(rows.map((r) => [cells(r, 'c-out'), cells(r, 'c-back'), cells(r, 'c-gift')])).toEqual([
    ['30,00 €', '', ''],
    ['', '', '8,00 €'],
    ['', '31,00 €', ''],
    ['', '', '4,00 €'],
  ]);
  expect(rows.map((r) => cells(r, 'c-bal'))).toEqual(['30,00 €', '30,00 €', '−1,00 €', '−1,00 €']);
  expect(within(table).getByText('Geschenkt:')).toBeTruthy();
  expect(within(table).getByText('Geschenk erhalten:')).toBeTruthy();
  expect(table.querySelector('tfoot')!.textContent).toContain('8,00 €');
  expect(table.querySelector('tfoot')!.textContent).toContain('4,00 €');
  // Opening 0 + Σ Ausgelegt 30,00 € − Σ Zurück 31,00 € = Stand −1,00 € = the statement balance.
  expect(statement.balanceCents).toBe(-100);
});

it('leaves out the Geschenk column and its footer when the table holds no gift', () => {
  mount([movements[0]!]);
  const table = screen.getByRole('table', { name: 'Kontaktbuchungen' });
  expect(table.querySelector('.c-gift')).toBeNull();
  expect(table.querySelector('tfoot')).toBeNull();
});
