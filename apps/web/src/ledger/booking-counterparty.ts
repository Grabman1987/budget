import { readableBankPayee } from '@budget/domain';

interface BookingCounterparty {
  payeeName: string | null;
  transferId?: string | null;
  transferAccountName?: string | null;
  memo: string | null;
  amountCents: number;
}

/** Shared read-only label for the register and recent bookings. */
export function bookingCounterparty(booking: BookingCounterparty): string {
  if (booking.payeeName?.trim()) return readableBankPayee(booking.payeeName);
  if (booking.transferId) {
    return booking.transferAccountName?.trim()
      ? `Umbuchung ${booking.amountCents < 0 ? 'auf' : 'von'} ${booking.transferAccountName}`
      : 'Umbuchung';
  }
  return readableBankPayee(booking.memo?.trim() ?? '') || 'Ohne Empfänger';
}
