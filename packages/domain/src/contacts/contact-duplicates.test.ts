import { expect, it } from 'vitest';
import { contactDuplicateSplitIds } from './index';

const row = (splitId: string, bookingId: string, extra: Record<string, unknown> = {}) => ({
  splitId,
  bookingId,
  date: '2026-11-03',
  amountCents: -1250,
  payeeName: 'Händler X',
  bookingAmountCents: -2500,
  ...extra,
});

it('flags same date, amount and payee on different bookings', () => {
  const ids = contactDuplicateSplitIds([
    row('s1', 'b1'),
    row('s2', 'b2'),
    row('s3', 'b3', { amountCents: -999 }),
  ]);
  expect([...ids].sort()).toEqual(['s1', 's2']);
});

it('ignores halves of one booking, internal zero bookings, other payees and old history', () => {
  expect(contactDuplicateSplitIds([row('s1', 'b1'), row('s2', 'b1')]).size).toBe(0);
  expect(
    contactDuplicateSplitIds([
      row('s1', 'b1', { bookingAmountCents: 0 }),
      row('s2', 'b2', { bookingAmountCents: 0 }),
    ]).size,
  ).toBe(0);
  expect(
    contactDuplicateSplitIds([row('s1', 'b1'), row('s2', 'b2', { payeeName: 'Händler Y' })]).size,
  ).toBe(0);
  expect(
    contactDuplicateSplitIds([
      row('s1', 'b1', { date: '2026-09-01' }),
      row('s2', 'b2', { date: '2026-09-01' }),
    ]).size,
  ).toBe(0);
  expect(
    contactDuplicateSplitIds([
      row('s1', 'b1', { contactId: 'a' }),
      row('s2', 'b2', { contactId: 'b' }),
    ]).size,
  ).toBe(0);
});
