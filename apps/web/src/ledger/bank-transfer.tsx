import type { ListedBooking } from '@budget/db';
import { Field, Select } from '@budget/ui';
import { useState } from 'react';
import { ApiError, request } from '../api/http';
import { useBudgetWrite } from '../budget/use-category-writes';
import { fetchBookings } from './api';
import { nativeCurrency, shortDay } from './format';

type TransferInput = {
  targetAccountId: string;
  feeCents?: number;
  feeCategoryId?: string;
  counterpartId?: string;
};
type Candidate = Pick<ListedBooking, 'id' | 'date' | 'amountCents' | 'memo' | 'currency'>;

export function bankTransferTargets<
  T extends { id: string; closedAt: string | null; currency: string },
>(accounts: readonly T[], sourceId: string | undefined, currency: string) {
  return sourceId
    ? accounts.filter(
        (account) => !account.closedAt && account.id !== sourceId && account.currency === currency,
      )
    : [];
}

export function useBankTransfer(id: string | undefined) {
  const write = useBudgetWrite();
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const reset = () => setCandidates([]);
  const submit = async (input: TransferInput) => {
    if (!id) return false;
    const result = await write(
      async () => {
        try {
          return await request<{ groupId: string }>(
            'POST',
            '/api/bookings/' + encodeURIComponent(id) + '/transfer',
            input,
          );
        } catch (error) {
          if (!(error instanceof ApiError) || error.code !== 'ambiguous_bank_transfer') throw error;
          const matches: Candidate[] = [];
          // Keep the existing ledger lookup's URL and result bounds for long candidate lists.
          for (let offset = 0; offset < error.bookingIds.length; offset += 50) {
            const ids = error.bookingIds.slice(offset, offset + 50);
            const { items } = await fetchBookings({ id: ids.join(',') }, undefined, ids.length);
            matches.push(...items);
          }
          if (!matches.length) throw error;
          setCandidates(matches);
          return { groupId: '' };
        }
      },
      ({ groupId }) => (groupId ? 'Umbuchung gebucht.' : 'Bitte eine Gegenbuchung wählen.'),
    );
    return Boolean(result?.groupId);
  };
  return { candidates, reset, submit };
}

export function CounterpartPicker({
  candidates,
  value,
  onChange,
}: {
  candidates: readonly Candidate[];
  value: string;
  onChange: (value: string) => void;
}) {
  if (!candidates.length) return null;
  return (
    <Field label="Gegenbuchung">
      {({ id }) => (
        <Select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
          <option value="">Gegenbuchung wählen</option>
          {candidates.map((candidate, index) => (
            <option key={candidate.id} value={candidate.id}>
              {index + 1}. {shortDay(candidate.date)} ·{' '}
              {nativeCurrency(candidate.amountCents, candidate.currency)}
              {candidate.memo ? ' · ' + candidate.memo : ''}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}
