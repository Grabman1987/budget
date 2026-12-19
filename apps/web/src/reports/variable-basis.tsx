import { eur } from '../ledger/format';
import { monthLabel } from '../nav/month';
import { AppLink } from '../shell/app-link';
import type { LiquidityReportView } from './liquidity-api';

type Variable = NonNullable<LiquidityReportView['variable']>;
const rate = (v: Pick<Variable, 'monthlyCents' | 'varies'>) =>
  `${v.varies ? 'im Schnitt ' : ''}${eur(v.monthlyCents, { cents: false })} pro Monat`;
const source = (basis: Variable['basis']) =>
  basis === 'targets' ? 'laut Monatszielen' : 'Schnitt der letzten 3 Monate';

/** Says where the variable spending of the forecast comes from (#1456). */
export function VariableBasis({ variable }: { variable: LiquidityReportView['variable'] }) {
  if (!variable) return null;
  return (
    <span data-testid="liq-variable-basis">
      Variable Ausgaben {rate(variable)}, {source(variable.basis)}
      {variable.next ? (
        `; ab ${monthLabel(variable.next.month)} ${rate(variable.next)}, ${source(variable.next.basis)}`
      ) : variable.basis === 'average' ? (
        <>
          , weil keine Ziele gesetzt sind (<AppLink to="/plan/monat">Ziele setzen</AppLink>)
        </>
      ) : null}
    </span>
  );
}
