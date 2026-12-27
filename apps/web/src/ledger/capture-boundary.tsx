import { Button } from '@budget/ui';
import { CatchBoundary } from '@tanstack/react-router';
import type { ReactNode } from 'react';

/** Keeps a render error of the entry form inside its dialog: the page behind stays usable. */
export function CaptureBoundary({
  onClose,
  children,
}: {
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <CatchBoundary
      getResetKey={() => 'capture'}
      errorComponent={({ reset }) => (
        <div className="bkform">
          <div className="bk-body" role="alert">
            <p>Die Buchungsmaske konnte nicht angezeigt werden. Es wurde nichts gespeichert.</p>
          </div>
          <div className="bk-foot">
            <Button variant="ghost" onClick={onClose}>
              Schließen
            </Button>
            <Button variant="primary" onClick={reset}>
              Erneut versuchen
            </Button>
          </div>
        </div>
      )}
    >
      {children}
    </CatchBoundary>
  );
}
