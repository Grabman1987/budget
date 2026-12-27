// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { accountsQuery, lookupsQuery, payeesQuery } from '../ledger/queries';
import { changeDraft, emptyDraft, readDraft } from './payment-draft';
import { PaymentForm } from './payment-form';

afterEach(cleanup);
const account = (id: string, type: string) => ({ id, name: `Konto ${id}`, type, closedAt: null });

function show(targetAccountId: string, amountSource: 'fixed' | 'statement', missing = false) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(accountsQuery().queryKey, {
    accounts: [account('giro', 'checking'), account('karte', 'credit_card')],
  } as never);
  client.setQueryData(lookupsQuery().queryKey, { categories: [], contacts: [] } as never);
  client.setQueryData(payeesQuery().queryKey, { payees: [] });
  render(
    <QueryClientProvider client={client}>
      <PaymentForm
        draft={{ ...emptyDraft('2026-03-09'), accountId: 'giro', targetAccountId, amountSource }}
        errors={{}}
        creating={false}
        statementMissing={missing}
        onChange={() => {}}
      />
    </QueryClientProvider>,
  );
}

it('offers the amount source only for a transfer to a credit card', () => {
  show('', 'fixed');
  expect(screen.queryByLabelText('Betrag')).toBeNull();
  cleanup();
  show('karte', 'fixed');
  const options = [...screen.getByLabelText<HTMLSelectElement>('Betrag').options];
  expect(options.map((o) => o.text)).toEqual(['fix', 'Kartensaldo', 'letzte Abrechnung']);
  expect(screen.queryByText(/Noch keine bestätigte Abrechnung/)).toBeNull();
});

it('says that the fixed amount holds without a confirmed statement', () => {
  show('karte', 'statement', true);
  expect(screen.getByText(/es gilt der fixe Betrag/)).toBeTruthy();
});

it('goes back to the fixed amount with another target account', () => {
  const draft = {
    ...emptyDraft('2026-03-09'),
    name: 'Abrechnung',
    amount: '50',
    accountId: 'giro',
    targetAccountId: 'karte',
    amountSource: 'card_balance' as const,
  };
  expect(readDraft(draft, true).fields!.amountSource).toBe('card_balance');
  expect(changeDraft(draft, 'targetAccountId', 'spar', () => '').amountSource).toBe('fixed');
});
