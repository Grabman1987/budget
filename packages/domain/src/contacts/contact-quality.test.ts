import { expect, it } from 'vitest';
import { contactMovementGaps, internalContactKind } from './index';

const base = {
  date: '2026-10-01',
  bookingAmountCents: -1000,
  payeeName: 'Händler X',
  memo: null,
  bookingMemo: 'Notiz',
};

it('reports what a real-money contact movement lacks since the current settlement', () => {
  expect(contactMovementGaps(base)).toBeNull();
  expect(contactMovementGaps({ ...base, payeeName: ' ' })).toEqual({ payee: true, note: false });
  expect(contactMovementGaps({ ...base, bookingMemo: null })).toEqual({ payee: false, note: true });
  expect(contactMovementGaps({ ...base, bookingMemo: null, memo: 'Teilnotiz' })).toBeNull();
});

it('exempts older history, internal zero bookings and unknown booking amounts', () => {
  const bare = { ...base, payeeName: null, bookingMemo: null };
  expect(contactMovementGaps({ ...bare, date: '2026-09-30' })).toBeNull();
  expect(contactMovementGaps({ ...bare, bookingAmountCents: 0 })).toBeNull();
  const unknown: Partial<typeof bare> = { ...bare };
  delete unknown.bookingAmountCents;
  expect(
    contactMovementGaps({ date: bare.date, payeeName: null, memo: null, ...unknown }),
  ).toBeNull();
});

it('names internal zero bookings and leaves real money alone', () => {
  const zero = { bookingAmountCents: 0, bookingMemo: null };
  expect(internalContactKind({ ...zero, memo: 'Geschenk erhalten' })).toBe('Geschenk');
  expect(internalContactKind({ ...zero, memo: 'Kontaktguthaben vorgemerkt' })).toBe('Vormerkung');
  expect(internalContactKind({ ...zero, memo: null })).toBe('Verrechnung');
  expect(internalContactKind({ ...zero, memo: 'Miete', bookingAmountCents: -5 })).toBeNull();
});
