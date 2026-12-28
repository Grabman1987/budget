export type ManualBankStatus = 'pending' | 'confirmed';

/**
 * A depot whose cash lives on its own settlement account (Verrechnungskonto): no provider reports a
 * cash balance for it, so it is checked by quantity.
 */
export const isSettledDepot = (account: {
  type: string;
  referenceAccountId?: string | null | undefined;
}): boolean =>
  (account.type === 'brokerage' || account.type === 'crypto') &&
  Boolean(account.referenceAccountId);

/** Status policy for a newly captured whole cash↔bank transfer; never normalizes old rows. */
export function manualTransferStatus(
  fromType: string,
  toType: string,
  bankStatus: ManualBankStatus = 'pending',
): { cashSide: 'from' | 'to'; fromStatus: ManualBankStatus; toStatus: ManualBankStatus } | null {
  const bank = (type: string) => type === 'checking' || type === 'savings';
  if (fromType === 'cash' && bank(toType)) {
    return { cashSide: 'from', fromStatus: 'confirmed', toStatus: bankStatus };
  }
  if (bank(fromType) && toType === 'cash') {
    return { cashSide: 'to', fromStatus: bankStatus, toStatus: 'confirmed' };
  }
  return null;
}
