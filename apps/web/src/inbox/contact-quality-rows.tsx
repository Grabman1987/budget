import { maskMoneyText, useAmountPrivacy } from '@budget/ui';
import { useQuery } from '@tanstack/react-query';
import { request } from '../api/http';
import { eur, longDay } from '../ledger/format';
import { LEDGER_KEY } from '../ledger/queries';
import { AppLink } from '../shell/app-link';
import '../heute/account-reminders.css';
import './account-review-rows.css';

interface ContactQualityGap {
  bookingId: string;
  splitId: string;
  date: string;
  contactName: string;
  amountCents: number;
  missingPayee: boolean;
  missingNote: boolean;
  duplicate?: boolean;
}

/**
 * Prüfen (redesign): contact bookings of the current settlement without payee or note. Nothing is
 * guessed; each row opens the booking. Renders nothing while there is nothing to fix.
 */
export function ContactQualityRows() {
  useAmountPrivacy();
  const gaps = useQuery({
    queryKey: [...LEDGER_KEY, 'contact-quality-gaps'],
    queryFn: () => request<{ gaps: ContactQualityGap[] }>('GET', '/api/contacts/quality-gaps'),
  });
  const rows = gaps.data?.gaps ?? [];
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="contact-quality-title" className="contact-quality-rows">
      <h3 id="contact-quality-title">Kontakt-Buchungen ohne Empfänger oder Notiz</h3>
      <div className="account-reminders account-review-rows">
        {rows.map((row) => (
          <div className="account-reminder" key={row.splitId}>
            <span>
              <strong>{maskMoneyText(row.contactName)}</strong> · {longDay(row.date)} ·{' '}
              {eur(row.amountCents, { sign: true })} ·{' '}
              {[
                row.missingPayee && 'Empfänger fehlt',
                row.missingNote && 'Notiz fehlt',
                row.duplicate && 'mögliche Doppelbuchung',
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            <span className="account-review-actions">
              <AppLink
                className="btn btn-ghost"
                to="/konten/buchungen"
                search={{ buchung: row.bookingId }}
                aria-label={`Buchung öffnen: ${maskMoneyText(row.contactName)} ${longDay(row.date)}`}
              >
                Buchung öffnen
              </AppLink>
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
