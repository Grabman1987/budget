import type { ContactMovement, ContactSettlement } from './index';

const m = (splitId: string, date: string, amountCents: number): ContactMovement => ({
  splitId,
  bookingId: `b-${splitId}`,
  date,
  amountCents,
  memo: null,
});

/** Synthetic statement without any prepayment field: the pre-prepayment behaviour must not move. */
export const LEGACY_MOVEMENTS: ContactMovement[] = [
  m('o1', '2026-09-01', -3000),
  m('o2', '2026-10-01', -2000),
  m('r1', '2026-10-05', 4000),
  m('o3', '2026-11-01', -1500),
  m('r2', '2026-11-10', 5000),
  m('o4', '2026-12-02', -1000),
  m('r3', '2026-12-10', 2000),
  m('o5', '2026-12-15', -500),
];
export const LEGACY_SETTLEMENTS: ContactSettlement[] = [
  { receiptSplitId: 'r3', allocations: [], creditCents: 2000 },
];
