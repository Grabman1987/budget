/**
 * A difference between app and bank that needs a second, separate confirmation before it is booked
 * off: 100 (account currency) or more, or more than 10 % of the bank balance from 10 upwards.
 */
export function isLargeDifference(differenceCents: number, bankCents: number): boolean {
  const size = Math.abs(differenceCents);
  return size >= 10_000 || (size >= 1_000 && size * 10 > Math.abs(bankCents));
}
