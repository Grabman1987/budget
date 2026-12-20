import type { ReactNode } from 'react';
import { ratioBp, yearWealthChange, type YearNetWorth } from '@budget/domain';
import { privateAmount, useAmountPrivacy } from '@budget/ui';
import { eur } from '../ledger/format';
import { bpText } from './overview-format';

/** Presentation of the existing wealth series; this is not an investment return. */
export function YearWealthChangeValue({ netWorth }: { netWorth: YearNetWorth }) {
  useAmountPrivacy();
  const { deltaCents: change } = yearWealthChange(netWorth)!;
  const rate = ratioBp(change, netWorth.startCents);
  return (
    <span>
      {eur(change)} ·{' '}
      {rate === null
        ? 'Prozent nicht ermittelbar (Anfangsvermögen nicht positiv)'
        : privateAmount(bpText(rate))}
    </span>
  );
}

/** Keep the signed contributions interactive, including when the opening balance is negative. */
export function WealthChangeAnswer({
  delta,
  saved,
  market,
}: {
  delta: ReactNode;
  saved: ReactNode;
  market: ReactNode;
}) {
  return (
    <p>
      Das Nettovermögen hat sich um {delta} verändert, davon entfallen {saved} auf Erspartes und{' '}
      {market} auf das Marktergebnis.
    </p>
  );
}
