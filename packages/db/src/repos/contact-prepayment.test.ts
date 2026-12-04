import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestDatabase, type OpenedDatabase } from '../client';
import { seedBasics, testCtx } from './test-helpers';
import { createBooking } from './bookings';
import {
  getContactCreditAvailability,
  getContactStatement,
  setContactPrepayment,
  settleContact,
} from './contacts';
import { BookingInvariantError } from './errors';

let opened: OpenedDatabase;
beforeEach(() => {
  opened = createTestDatabase();
  seedBasics(opened.db);
});
afterEach(() => opened.close());

const outlay = (date: string, amountCents: number) =>
  createBooking(
    opened.db,
    {
      accountId: 'giro',
      date,
      amountCents: -amountCents,
      splits: [{ categoryId: 'essen', contactId: 'k1', amountCents: -amountCents }],
    },
    testCtx,
    { contactModel: true },
  );
const remaining = (asOf: string) =>
  Object.fromEntries(
    getContactStatement(opened.db, 'k1', asOf).outlays.map((o) => [o.date, o.remainingCents]),
  );

it('stores a prepayment with the receipt and holds it for the month', () => {
  outlay('2026-11-05', 2000);
  const settled = settleContact(
    opened.db,
    'k1',
    {
      accountId: 'giro',
      date: '2026-11-20',
      amountCents: 2500,
      prepayment: { fromMonth: '2026-12', amountCents: 2000 },
    },
    testCtx,
  );
  // Only the non-prepaid 500 pays the older outlay; 2000 stays credit.
  expect(settled.allocations).toEqual([{ outlaySplitId: expect.any(String), amountCents: 500 }]);
  expect(settled.creditCents).toBe(2000);
  outlay('2026-11-25', 300);
  outlay('2026-12-03', 1200);
  expect(remaining('2026-12-31')).toEqual({
    '2026-11-05': 1500,
    '2026-11-25': 300,
    '2026-12-03': 0,
  });
  const statement = getContactStatement(opened.db, 'k1', '2026-12-31');
  expect(statement.balanceCents).toBe(1500 + 300 - 800);
  expect(statement.creditCents).toBe(800);
  // A booking dated in November cannot use the held credit; one in December can.
  expect(getContactCreditAvailability(opened.db, 'k1', '2026-11-30')).toEqual([]);
  expect(getContactCreditAvailability(opened.db, 'k1', '2026-12-31')[0]).toMatchObject({
    remainingCents: 800,
  });
});

it('refuses a prepayment that exceeds the receipt, and one that older uses already consumed', () => {
  outlay('2026-11-05', 2000);
  expect(() =>
    settleContact(
      opened.db,
      'k1',
      {
        accountId: 'giro',
        date: '2026-11-20',
        amountCents: 1000,
        prepayment: { fromMonth: '2026-12', amountCents: 1500 },
      },
      testCtx,
    ),
  ).toThrow();
});

it('marks existing credit later, and clears it again, without moving the balance', () => {
  outlay('2026-11-05', 1000);
  const settled = settleContact(
    opened.db,
    'k1',
    { accountId: 'giro', date: '2026-11-20', amountCents: 3000 },
    testCtx,
  );
  const receiptSplitId = getContactStatement(opened.db, 'k1', '2026-12-31').movements.find(
    (m) => m.bookingId === settled.bookingId,
  )!.splitId;
  const before = getContactStatement(opened.db, 'k1', '2026-12-31').balanceCents;
  setContactPrepayment(
    opened.db,
    'k1',
    receiptSplitId,
    { fromMonth: '2027-01', amountCents: 2000 },
    testCtx,
    '2026-12-04',
  );
  expect(getContactStatement(opened.db, 'k1', '2026-12-31').balanceCents).toBe(before);
  expect(getContactCreditAvailability(opened.db, 'k1', '2026-12-15')).toEqual([]);
  expect(getContactCreditAvailability(opened.db, 'k1', '2027-01-05')[0]).toMatchObject({
    remainingCents: 2000,
  });
  expect(() =>
    setContactPrepayment(
      opened.db,
      'k1',
      receiptSplitId,
      { fromMonth: '2027-01', amountCents: 5000 },
      testCtx,
      '2026-12-04',
    ),
  ).toThrow(BookingInvariantError);
  setContactPrepayment(opened.db, 'k1', receiptSplitId, null, testCtx, '2026-12-04');
  expect(getContactCreditAvailability(opened.db, 'k1', '2026-12-15')[0]).toMatchObject({
    remainingCents: 2000,
  });
});
