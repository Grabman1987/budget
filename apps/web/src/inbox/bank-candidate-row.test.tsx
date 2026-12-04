// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@budget/ui';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BankCandidateRow } from './bank-candidate-row';
import type { InboxStored } from './api';

vi.mock('../budget/use-category-writes', () => ({
  useBudgetWrite: () => (run: () => Promise<unknown>) => run(),
}));
const item: InboxStored = {
  type: 'stored',
  id: 'synthetic-candidate',
  kind: 'import',
  title: 'Bankumsatz prüfen',
  detail: null,
  refType: 'bank-sync-candidate',
  refId: 'synthetic-candidate',
  urgent: false,
  createdAt: '2026-09-17T12:00:00Z',
  bankCandidate: {
    date: '2026-09-17',
    amountCents: -1201,
    currency: 'EUR',
    memo: 'Synthetic candidate',
    payeeName: null,
    accountName: 'Synthetic account',
  },
};

const CONFIRM = /^Vorschlag bestätigen/;
const suggestionCell = () => document.querySelector<HTMLElement>('.bank-v1-suggestion')!;
// The pencil opens the editor of the complete suggestion; an incomplete row has one button.
const editSuggestion = () =>
  fireEvent.click(
    screen.queryByRole('button', { name: 'Vorschlag ändern' }) ??
      within(suggestionCell()).getAllByRole('button')[0]!,
  );
const editCategory = () =>
  fireEvent.click(
    screen.queryByRole('button', { name: 'Vorschlag ändern' }) ??
      screen.getByRole('button', { name: 'Kategorie wählen' }),
  );
let client: QueryClient;
let matches: { id: string; date?: string; accountName?: string; amountCents?: number }[];
let paths: string[];
let writes: unknown[];
let suggestions: object[];
let transfers: object[];
let recurringTransferAccountId: string | null;
let defaultCategoryId: string | null;
let hiddenAt: string | null;
let recent: object[];
let visible: (entries: { isIntersecting: boolean }[]) => void;
beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: typeof visible) {
        visible = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  matches = [];
  paths = [];
  writes = [];
  suggestions = [];
  transfers = [];
  recurringTransferAccountId = null;
  recent = [];
  defaultCategoryId = 'category';
  hiddenAt = null;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    const path = String(url);
    paths.push(path);
    const response = /\/(confirm|merge|transfer)$/.test(path)
      ? (writes.push(JSON.parse(String(options?.body))),
        { groupId: 'synthetic-group', bookingId: 'synthetic-booking' })
      : path.endsWith('/matches')
        ? { merge: matches, link: [], transfers }
        : path.includes('/assignment-rules/candidates/')
          ? {
              candidate: {
                accountId: 'account',
                amountCents: -1201,
                date: '2026-09-17',
                currency: 'EUR',
              },
              candidateRevision: 'synthetic-revision',
              cleanup: { payeeId: 'payee', payeeName: 'Synthetic recipient' },
              suggestions,
              recurringTransferAccountId,
              existingTransfer: null,
            }
          : path.endsWith('/payees')
            ? {
                payees: [
                  { id: 'payee', name: 'Synthetic recipient', defaultCategoryId },
                  { id: 'other-payee', name: 'Other recipient', defaultCategoryId: null },
                ],
              }
            : path.includes('/bookings?')
              ? { items: recent }
              : path.endsWith('/accounts')
                ? {
                    accounts: [
                      { id: 'account', name: 'Synthetic account', currency: 'EUR', closedAt: null },
                      { id: 'savings', name: 'Synthetic savings', currency: 'EUR', closedAt: null },
                      { id: 'card', name: 'Synthetic card', currency: 'EUR', closedAt: null },
                      {
                        id: 'closed',
                        name: 'Synthetic closed',
                        currency: 'EUR',
                        closedAt: '2026-01-01',
                      },
                      { id: 'usd', name: 'Synthetic dollar', currency: 'USD', closedAt: null },
                    ],
                  }
                : {
                    categories: [
                      {
                        id: 'other-category',
                        name: 'Other category',
                        kind: 'expense',
                        class: 'need',
                        groupId: 'group',
                        sortOrder: 1,
                      },
                      {
                        id: 'category',
                        name: 'Synthetic category',
                        kind: 'expense',
                        class: 'need',
                        groupId: 'group',
                        sortOrder: 0,
                        hiddenAt,
                      },
                    ],
                    groups: [{ id: 'group', name: 'Synthetic group', sortOrder: 0 }],
                  };
    return new Response(JSON.stringify(response), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
});

it('explicitly fixes an unchanged suggested recipient and a nonautomatic rule', async () => {
  suggestions = [
    {
      id: 'rule',
      name: 'Synthetic rule',
      revision: 'rule-revision',
      automatic: false,
      unavailable: false,
      actions: { categoryId: 'category' },
    },
  ];
  show();
  fireEvent.focus(screen.getByTestId('inbox-row'));
  await screen.findByRole('button', { name: 'Regelvorschlag bitte im Formular prüfen.' });
  fireEvent.click(screen.getByRole('button', { name: /^Empfänger (ändern|wählen)/ }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Empfänger' }), {
    target: { value: 'payee' },
  });
  editSuggestion();
  fireEvent.change(screen.getByRole('combobox', { name: 'Vorschlag' }), {
    target: { value: 'rule' },
  });
  expect(
    screen.getByRole('button', { name: 'Vorschlag bestätigen: Regel: Synthetic rule' }),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: CONFIRM })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: CONFIRM }));
  await waitFor(() =>
    expect(writes).toEqual([
      {
        categoryId: null,
        candidateRevision: 'synthetic-revision',
        actions: { categoryId: 'category', payeeId: 'payee' },
      },
    ]),
  );
});

it('offers a matching transfer rule with one state and confirms the guarded rule', async () => {
  suggestions = [
    {
      id: 'rule',
      name: 'Synthetic transfer',
      revision: 'rule-revision',
      automatic: false,
      unavailable: false,
      actions: { transferAccountId: 'savings' },
    },
  ];
  const confirmed = vi.fn();
  show(vi.fn(), confirmed);
  fireEvent.focus(screen.getByTestId('inbox-row'));
  await screen.findByRole('button', {
    name: 'Vorschlag bestätigen: Überweisung an Synthetic savings',
  });
  expect(screen.queryByRole('button', { name: /^Empfänger (ändern|wählen)/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Kategorie bearbeiten/ })).toBeNull();
  expect(screen.queryByRole('button', { name: CONFIRM })).toBeTruthy();
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: CONFIRM }));
  await waitFor(() =>
    expect(writes).toEqual([
      {
        categoryId: null,
        candidateRevision: 'synthetic-revision',
        verifyNewTransfer: true,
        ruleId: 'rule',
        revision: 'rule-revision',
      },
    ]),
  );
  expect(confirmed).not.toHaveBeenCalled();
});

it('prefills the recurring transfer and sends only the destination after confirmation', async () => {
  recurringTransferAccountId = 'savings';
  show();
  fireEvent.focus(screen.getByTestId('inbox-row'));
  await screen.findByRole('button', {
    name: 'Vorschlag bestätigen: Überweisung an Synthetic savings',
  });
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: CONFIRM }));
  await waitFor(() =>
    expect(writes).toEqual([
      {
        categoryId: null,
        candidateRevision: 'synthetic-revision',
        verifyNewTransfer: true,
        actions: { transferAccountId: 'savings' },
      },
    ]),
  );
});

it('confirms the one eligible existing counterpart instead of creating a second leg', async () => {
  recurringTransferAccountId = 'savings';
  transfers = [
    { id: 'existing', accountId: 'savings', accountName: 'Synthetic savings', date: '2026-09-18' },
  ];
  show();
  fireEvent.focus(screen.getByTestId('inbox-row'));
  await screen.findByRole('button', {
    name: 'Vorschlag bestätigen: Überweisung an Synthetic savings',
  });
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: CONFIRM }));
  await waitFor(() =>
    expect(writes).toEqual([{ bookingId: 'existing', candidateRevision: 'synthetic-revision' }]),
  );
  expect(paths.some((path) => path.endsWith('/synthetic-candidate/transfer'))).toBe(true);
});

it('requires an explicit unique transfer choice and uses the existing transfer writer', async () => {
  transfers = [{ id: 'counterpart', accountName: 'Synthetic savings', date: '2026-09-17' }];
  show();
  fireEvent.focus(screen.getByTestId('inbox-row'));
  await screen.findByRole('button', { name: 'Gegenbuchung unter Vorschlag wählen.' });
  editSuggestion();
  fireEvent.change(screen.getByRole('combobox', { name: 'Vorschlag' }), {
    target: { value: 'transfer:counterpart' },
  });
  expect(
    screen.getByRole('button', { name: 'Vorschlag bestätigen: Überweisung an Synthetic savings' }),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Kategorie bearbeiten/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: CONFIRM }));
  await waitFor(() => expect(writes).toEqual([{ bookingId: 'counterpart' }]));
  expect(paths.some((path) => path.endsWith('/synthetic-candidate/transfer'))).toBe(true);
});

it('offers the single category from the latest booking as an uncommitted suggestion', async () => {
  defaultCategoryId = null;
  recent = [{ splits: [{ categoryId: 'category' }] }];
  show();
  fireEvent.focus(screen.getByTestId('inbox-row'));
  await waitFor(() =>
    expect((screen.getByRole('button', { name: CONFIRM }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  expect(screen.getByRole('button', { name: CONFIRM }).textContent).toContain('Synthetic category');
  expect(writes).toEqual([]);
});

it('does not offer archived categories or accept an archived default', async () => {
  hiddenAt = '2026-09-01T00:00:00Z';
  show();
  fireEvent.focus(screen.getByTestId('inbox-row'));
  await screen.findByRole('button', { name: 'Kategorie wählen' });
  expect(screen.queryByRole('button', { name: CONFIRM })).toBeNull();
  editCategory();
  expect(screen.queryByRole('option', { name: /Synthetic category/ })).toBeNull();
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});
const show = (onPrepared = vi.fn(), onConfirmed = vi.fn(), entry = item) =>
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <table>
          <tbody>
            <BankCandidateRow
              item={entry}
              selected={false}
              onSelect={undefined}
              onPrepared={onPrepared}
              onConfirmed={onConfirmed}
              onResolve={() => undefined}
              busy={false}
            />
          </tbody>
        </table>
      </ToastProvider>
    </QueryClientProvider>,
  );

it('loads on visibility without hover, keeps suggestions local, and confirms the chosen cents/payee/category', async () => {
  show();
  expect(paths).toEqual([]);
  act(() => visible([{ isIntersecting: true }]));
  await waitFor(() =>
    expect((screen.getByRole('button', { name: CONFIRM }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  editCategory();
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Kategorie' }), {
    key: 'Escape',
  });
  expect(screen.queryByRole('combobox', { name: 'Kategorie' })).toBeNull();
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: CONFIRM }));
  await waitFor(() =>
    expect(writes).toEqual([
      {
        categoryId: 'category',
        candidateRevision: 'synthetic-revision',
        actions: { categoryId: 'category', payeeId: 'payee' },
      },
    ]),
  );
});

it.each(['cell', 'form'])(
  'uses list preparation without per-row reads until the user opens the %s',
  async (editor) => {
    suggestions = [
      {
        id: 'rule',
        name: 'Synthetic rule',
        revision: 'rule-revision',
        automatic: true,
        unavailable: false,
        actions: { categoryId: 'category' },
      },
    ];
    const assignment = await (
      await fetch('/assignment-rules/candidates/synthetic-candidate')
    ).json();
    paths = [];
    const prepared = vi.fn();
    show(prepared, vi.fn(), {
      ...item,
      bankCandidate: {
        ...item.bankCandidate!,
        preparation: {
          assignment,
          matches: {
            merge: [],
            link: [],
            transfers: [],
            preferredBookingId: null,
            alternativeCount: 0,
          },
        },
      },
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: CONFIRM })).toBeTruthy());
    fireEvent.pointerEnter(screen.getByTestId('inbox-row'));
    fireEvent.focus(screen.getByTestId('inbox-row'));
    await act(async () => undefined);
    expect(paths.some((path) => /\/matches|\/assignment-rules\/candidates\//.test(path))).toBe(
      false,
    );
    expect(prepared.mock.lastCall).toEqual([
      item.id,
      expect.objectContaining({ action: 'rule', ruleId: 'rule', bulkSafe: true }),
    ]);
    expect(writes).toEqual([]);
    fireEvent.click(
      screen.getByRole('button', {
        name: editor === 'cell' ? 'Vorschlag ändern' : 'Prüfen',
      }),
    );
    await waitFor(() => {
      expect(paths.some((path) => path.endsWith('/matches'))).toBe(true);
      expect(paths.some((path) => path.includes('/assignment-rules/candidates/'))).toBe(true);
    });
    expect(writes).toEqual([]);
  },
);

it('does not fetch payee history for mounted prepared rows with no rule or default category', async () => {
  defaultCategoryId = null;
  const assignment = await (await fetch('/assignment-rules/candidates/synthetic-candidate')).json();
  paths = [];
  show(vi.fn(), vi.fn(), {
    ...item,
    bankCandidate: {
      ...item.bankCandidate!,
      preparation: {
        assignment,
        matches: {
          merge: [],
          link: [],
          transfers: [],
          preferredBookingId: null,
          alternativeCount: 0,
        },
      },
    },
  });
  await screen.findByRole('button', { name: 'Kategorie wählen' });
  expect(
    paths.some((path) => /\/matches|\/assignment-rules\/candidates\/|\/bookings\?/.test(path)),
  ).toBe(false);
  expect(writes).toEqual([]);
});

it('retains a recipient chosen while fresh editor queries are still loading', async () => {
  const assignment = await (await fetch('/assignment-rules/candidates/synthetic-candidate')).json();
  show(vi.fn(), vi.fn(), {
    ...item,
    bankCandidate: {
      ...item.bankCandidate!,
      preparation: {
        assignment,
        matches: {
          merge: [],
          link: [],
          transfers: [],
          preferredBookingId: null,
          alternativeCount: 0,
        },
      },
    },
  });
  await screen.findByRole('button', { name: 'Empfänger ändern: Synthetic recipient' });
  fireEvent.click(screen.getByRole('button', { name: /^Empfänger (ändern|wählen)/ }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Empfänger' }), {
    target: { value: 'other-payee' },
  });
  await waitFor(() => {
    expect(
      screen.getByRole('button', { name: /^Empfänger (ändern|wählen)/ }).textContent,
    ).toContain('Other recipient');
  });
  expect(writes).toEqual([]);
});

it('keeps a complete row blocked when multiple possible counterparts exist', async () => {
  matches = [{ id: 'synthetic-counterpart' }, { id: 'synthetic-other' }];
  show();
  fireEvent.focus(screen.getByTestId('inbox-row'));
  await screen.findByRole('button', {
    name: 'Mehrere mögliche Gegenbuchungen. Bitte im Formular prüfen.',
  });
  expect(screen.queryByRole('button', { name: CONFIRM })).toBeNull();
  expect(
    screen.getByRole('button', {
      name: 'Mehrere mögliche Gegenbuchungen. Bitte im Formular prüfen.',
    }).className,
  ).toContain('is-missing');
  expect(writes).toEqual([]);
});

it('retains full-form merge preparation for selected bulk actions after refetch and close', async () => {
  matches = [
    {
      id: 'synthetic-merge',
      date: '2026-09-17',
      accountName: 'Synthetic account',
      amountCents: -1201,
    },
  ];
  const prepared = vi.fn();
  show(prepared);
  fireEvent.focus(screen.getByTestId('inbox-row'));
  fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
  await screen.findByRole('button', { name: /Mit Buchung .* zusammenführen/ });
  await act(() => client.invalidateQueries({ queryKey: ['ledger'] }));
  fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
  await waitFor(() =>
    expect(prepared.mock.lastCall).toEqual([
      'synthetic-candidate',
      expect.objectContaining({
        action: 'merge',
        bookingId: 'synthetic-merge',
        candidateRevision: 'synthetic-revision',
      }),
    ]),
  );
});

it('prepares a safe rule for bulk confirmation without hover or focus', async () => {
  suggestions = [
    {
      id: 'rule',
      name: 'Synthetic rule',
      revision: 'rule-revision',
      automatic: true,
      unavailable: false,
      actions: { categoryId: 'category' },
    },
  ];
  const prepared = vi.fn();
  show(prepared);
  act(() => visible([{ isIntersecting: false }]));
  expect(paths).toEqual([]);
  act(() => visible([{ isIntersecting: true }]));
  await waitFor(() =>
    expect(prepared.mock.lastCall).toEqual([
      item.id,
      expect.objectContaining({ action: 'rule', ruleId: 'rule', bulkSafe: true }),
    ]),
  );
  expect(screen.queryByRole('button', { name: CONFIRM })).toBeTruthy();
});

it('keeps a chosen category when choosing a recipient', async () => {
  show();
  fireEvent.focus(screen.getByTestId('inbox-row'));
  await screen.findByRole('button', {
    name: 'Vorschlag bestätigen: Synthetic recipient · Synthetic category',
  });
  editCategory();
  fireEvent.click(screen.getByRole('combobox', { name: 'Kategorie' }));
  fireEvent.click(await screen.findByRole('option', { name: /Synthetic category/ }));
  fireEvent.click(screen.getByRole('button', { name: /^Empfänger (ändern|wählen)/ }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Empfänger' }), {
    target: { value: 'payee' },
  });
  expect(
    screen.getByRole('button', {
      name: 'Vorschlag bestätigen: Synthetic recipient · Synthetic category',
    }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: CONFIRM }));
  await waitFor(() =>
    expect(writes).toEqual([
      {
        categoryId: 'category',
        candidateRevision: 'synthetic-revision',
        actions: { categoryId: 'category', payeeId: 'payee' },
      },
    ]),
  );
});

it('adopts and marks a rule’s values only when that rule is explicitly chosen', async () => {
  suggestions = [
    {
      id: 'rule',
      name: 'Synthetic rule',
      revision: 'rule-revision',
      automatic: true,
      unavailable: false,
      actions: { payeeId: 'other-payee', categoryId: 'other-category' },
    },
  ];
  show();
  fireEvent.focus(screen.getByTestId('inbox-row'));
  await screen.findByRole('button', { name: 'Vorschlag bestätigen: Regel: Synthetic rule' });
  editSuggestion();
  fireEvent.change(screen.getByRole('combobox', { name: 'Vorschlag' }), {
    target: { value: 'manual' },
  });
  fireEvent.click(screen.getByRole('combobox', { name: 'Kategorie' }));
  fireEvent.click(await screen.findByRole('option', { name: /Synthetic category/ }));
  fireEvent.click(screen.getByRole('button', { name: /^Empfänger (ändern|wählen)/ }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Empfänger' }), {
    target: { value: 'payee' },
  });
  editSuggestion();
  fireEvent.change(screen.getByRole('combobox', { name: 'Vorschlag' }), {
    target: { value: 'rule' },
  });
  expect(
    screen.getByRole('button', { name: 'Vorschlag bestätigen: Regel: Synthetic rule' }),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Empfänger ändern: Other recipient' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: CONFIRM }));
  await waitFor(() =>
    expect(writes).toEqual([
      {
        categoryId: null,
        ruleId: 'rule',
        revision: 'rule-revision',
        candidateRevision: 'synthetic-revision',
      },
    ]),
  );
});

it('does not mark a payee default as chosen when a rule without category is selected', async () => {
  suggestions = [
    {
      id: 'rule',
      name: 'Synthetic rule',
      revision: 'rule-revision',
      automatic: false,
      unavailable: false,
      actions: { payeeId: 'payee' },
    },
  ];
  show();
  fireEvent.focus(screen.getByTestId('inbox-row'));
  await screen.findByRole('button', { name: 'Regelvorschlag bitte im Formular prüfen.' });
  editSuggestion();
  fireEvent.change(screen.getByRole('combobox', { name: 'Vorschlag' }), {
    target: { value: 'rule' },
  });
  fireEvent.click(screen.getByRole('button', { name: CONFIRM }));
  await waitFor(() =>
    expect(writes).toEqual([
      {
        categoryId: null,
        candidateRevision: 'synthetic-revision',
        actions: { payeeId: 'payee', categoryId: 'category' },
      },
    ]),
  );
});

it.each([
  [{ transferAccountId: 'account' }, false],
  [{ categoryId: 'category' }, true],
  [{ splits: [{ categoryId: 'category', amountCents: -1201 }] }, true],
])('offers learning only for category or split confirmation (%j)', async (actions, learns) => {
  defaultCategoryId = null;
  suggestions = [
    {
      id: 'rule',
      name: 'Synthetic rule',
      revision: 'rule-revision',
      automatic: true,
      unavailable: false,
      actions,
    },
  ];
  const confirmed = vi.fn();
  show(vi.fn(), confirmed);
  fireEvent.focus(screen.getByTestId('inbox-row'));
  await waitFor(() =>
    expect((screen.getByRole('button', { name: CONFIRM }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: CONFIRM }));
  await waitFor(() => expect(writes).toHaveLength(1));
  if (learns) await waitFor(() => expect(confirmed).toHaveBeenCalledWith('synthetic-booking'));
  else expect(confirmed).not.toHaveBeenCalled();
});

it.each([
  [{ splits: [{ categoryId: 'category', amountCents: -1201 }] }],
  [{ incomeTypeId: 'synthetic-income' }],
])('shows the selected rule target instead of a payee default (%j)', async (actions) => {
  suggestions = [
    {
      id: 'rule',
      name: 'Synthetic rule',
      revision: 'rule-revision',
      automatic: false,
      unavailable: false,
      actions,
    },
  ];
  show();
  fireEvent.focus(screen.getByTestId('inbox-row'));
  await screen.findByRole('button', { name: 'Regelvorschlag bitte im Formular prüfen.' });
  editSuggestion();
  fireEvent.change(screen.getByRole('combobox', { name: 'Vorschlag' }), {
    target: { value: 'rule' },
  });
  expect(
    screen.getByRole('button', { name: 'Vorschlag bestätigen: Regel: Synthetic rule' }),
  ).toBeTruthy();
});

it('books a transfer to a chosen own account without a counter-booking', async () => {
  suggestions = [
    {
      id: 'rule',
      name: 'Synthetic rule',
      revision: 'rule-revision',
      automatic: false,
      unavailable: false,
      actions: { categoryId: 'category' },
    },
  ];
  show();
  fireEvent.focus(screen.getByTestId('inbox-row'));
  await screen.findByRole('button', { name: 'Regelvorschlag bitte im Formular prüfen.' });
  editSuggestion();
  fireEvent.change(screen.getByRole('combobox', { name: 'Vorschlag' }), {
    target: { value: '__transfer-account' },
  });
  const target = screen.getByRole('combobox', { name: 'Umbuchung auf Konto' });
  // Only open own accounts of the same currency, never the source account.
  expect(
    within(target)
      .getAllByRole('option')
      .map((o) => o.textContent),
  ).toEqual(['Synthetic savings', 'Synthetic card']);
  expect(writes).toEqual([]);
  fireEvent.change(target, { target: { value: 'card' } });
  fireEvent.click(
    await screen.findByRole('button', {
      name: /^Vorschlag bestätigen: Überweisung an Synthetic card/,
    }),
  );
  await waitFor(() =>
    expect(writes).toEqual([
      {
        categoryId: null,
        candidateRevision: 'synthetic-revision',
        verifyNewTransfer: true,
        actions: { transferAccountId: 'card' },
      },
    ]),
  );
});

it('offers the transfer to an own account in the category editor too', async () => {
  show();
  fireEvent.focus(screen.getByTestId('inbox-row'));
  await screen.findByRole('button', { name: CONFIRM });
  editCategory();
  fireEvent.focus(screen.getByRole('combobox', { name: 'Kategorie' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Umbuchung auf Konto …' }));
  expect(screen.getByRole('combobox', { name: 'Umbuchung auf Konto' })).toBeTruthy();
});

it('category editor confirms the suggestion with Übernehmen or returns with Abbrechen', async () => {
  show();
  fireEvent.focus(screen.getByTestId('inbox-row'));
  await screen.findByRole('button', { name: CONFIRM });
  editCategory();
  expect(screen.getByRole('combobox', { name: 'Kategorie' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
  expect(screen.queryByRole('combobox', { name: 'Kategorie' })).toBeNull();
  expect(screen.getByRole('button', { name: CONFIRM })).toBeTruthy();
  expect(writes).toEqual([]);
  editCategory();
  fireEvent.click(screen.getByRole('button', { name: 'Übernehmen' }));
  await waitFor(() =>
    expect(writes).toEqual([
      {
        categoryId: 'category',
        candidateRevision: 'synthetic-revision',
        actions: { categoryId: 'category', payeeId: 'payee' },
      },
    ]),
  );
});
