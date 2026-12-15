import { eur } from '../ledger/format';
import { AppLink } from '../shell/app-link';
import type { LiquidityReportView } from './liquidity-api';

/** Says where the variable spending of the forecast comes from (#1456). */
export function VariableBasis({ variable }: { variable: LiquidityReportView['variable'] }) {
  if (!variable) return null;
  return (
    <span data-testid="liq-variable-basis">
      Variable Ausgaben {eur(variable.monthlyCents, { cents: false })} pro Monat,{' '}
      {variable.basis === 'targets' ? (
        'laut Monatszielen'
      ) : (
        <>
          Schnitt der letzten 3 Monate, weil keine Ziele gesetzt sind (
          <AppLink to="/plan/monat">Ziele setzen</AppLink>)
        </>
      )}
    </span>
  );
}
