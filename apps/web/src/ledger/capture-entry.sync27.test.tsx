// @vitest-environment jsdom
// Entry dialog of issue #1499: F20 (amounts), F28 (Enter with suggestions), F4 (money passed on),
// F21 (no character lost).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@budget/ui';
import { ApiError } from '../api/http';
import { CaptureBoundary } from './capture-boundary';
import { CaptureForm } from './capture-form';
import {
  amountProblem,
  buildCreate,
  buildPatch,
  draftFromBooking,
  emptyDraft,
} from './booking-model';
import type { ListedBooking } from './types';

Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});
const flags = vi.hoisted(() => ({ REDESIGN_ENABLED: false }));
vi.mock('../shell/redesign-flag', () => flags);
const create = vi.hoisted(() => vi.fn());
const patch = vi.hoisted(() => vi.fn());
vi.mock('../receipts/receipt-section', () => ({
  ReceiptSection: () => null,
  AttachedReceipts: () => null,
}));
vi.mock('./mutations', () => ({
  useLedgerWrites: () => ({ create: { mutateAsync: create }, patch: { mutateAsync: patch } }),
}));
vi.mock('../budget/budget-api', () => ({
  budgetQuery: () => ({ queryKey: ['budget'], queryFn: async () => null }),
}));
vi.mock('./queries', () => ({
  LEDGER_KEY: ['ledger'],
  accountsQuery: () => ({
    queryKey: ['accounts'],
    queryFn: async () => ({
      accounts: [
        { id: 'wallet', name: 'Bargeld Muster', type: 'cash', onBudget: true, closedAt: null },
        { id: 'giro', name: 'Giro Muster', type: 'checking', onBudget: true, closedAt: null },
      ],
    }),
  }),
  lookupsQuery: () => ({
    queryKey: ['lookups'],
    queryFn: async () => ({
      categories: [
        { id: 'food', name: 'Essen Muster', groupId: 'g', class: 'need', kind: 'variable' },
      ],
      groups: [{ id: 'g', name: 'Alltag Muster' }],
      contacts: [],
      incomeTypes: [
        { id: 'gift', name: 'Geschenke' },
        { id: 'side', name: 'Nebenjob' },
      ],
      projects: [],
    }),
  }),
  payeesQuery: () => ({
    queryKey: ['payees'],
    queryFn: async () => ({
      payees: [
        { id: 'shop', name: 'Laden Beispiel' },
        { id: 'shop2', name: 'Laden' },
        { id: 'shop3', name: 'Laden Muster' },
      ],
    }),
  }),
}));
vi.mock('./api', () => ({
  fetchBookings: async () => ({ items: [] }),
  createPayee: vi.fn(),
  setPayeeDefaultCategory: async () => undefined,
  readDeletePreview: vi.fn(),
}));
vi.mock('../pwa/queue-store', () => ({
  readChoices: async () => undefined,
  saveChoices: async () => undefined,
}));

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  flags.REDESIGN_ENABLED = false;
  localStorage.clear();
  create.mockReset();
  patch.mockReset();
  patch.mockResolvedValue({ groupId: 'synthetic-patch' });
  create.mockResolvedValue({ bookings: [], groupId: 'synthetic-group' });
});

async function open(booking?: ListedBooking) {
  const onDone = vi.fn();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ToastProvider>
        <CaptureForm
          state={booking ? { mode: 'edit', booking } : { mode: 'create', accountId: 'giro' }}
          onDone={onDone}
          dirtyRef={{ current: false }}
          requestClose={vi.fn()}
          discard={{ asking: false, keep: vi.fn(), discard: vi.fn() }}
        />
      </ToastProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole('option', { name: 'Giro Muster' });
  return onDone;
}
const amount = () => screen.getByLabelText<HTMLInputElement>('Betrag', { exact: true });
const pressed = (kind: string) => screen.getByRole('button', { name: kind });
const save = () => screen.getByRole('button', { name: 'Speichern' });
const pick = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(screen.getByRole('combobox', { name: 'Kategorie' }));
  await user.click(await screen.findByRole('option', { name }));
};
const passedOn = (over: Partial<ListedBooking> = {}) =>
  ({
    id: 'b1',
    accountId: 'giro',
    date: '2026-10-01',
    amountCents: -12_000,
    currency: 'EUR',
    status: 'confirmed',
    payeeId: null,
    payeeName: null,
    payeeSystemKind: null,
    memo: null,
    flag: null,
    projectId: null,
    transferId: null,
    transferAccountId: null,
    source: 'manual',
    splits: [
      {
        id: 's1',
        categoryId: null,
        amountCents: -12_000,
        memo: null,
        contactId: null,
        incomeTypeId: 'gift',
        transferId: null,
      },
    ],
    ...over,
  }) as unknown as ListedBooking;

describe('F20 amounts', () => {
  it.each(['Ausgabe', 'Einnahme', 'Umbuchung'])(
    'typing odd amounts never breaks the form (%s)',
    async (kind) => {
      await open();
      const user = userEvent.setup();
      await user.click(pressed(kind));
      for (const text of ['-5', '0', '-', '9007199254740991', '-90071992547409,91', '1e99']) {
        await user.clear(amount());
        await user.type(amount(), text);
        expect(amount().value).toBe(text);
      }
      expect(create).not.toHaveBeenCalled();
    },
  );

  it('turns a negative income into an expense with one click and keeps every other input', async () => {
    await open();
    const user = userEvent.setup();
    await user.click(pressed('Einnahme'));
    await user.type(screen.getByRole('combobox', { name: 'Von (Zahler)' }), 'Neue Person');
    await user.type(screen.getByRole('textbox', { name: 'Notiz' }), 'Notiz bleibt');
    await user.selectOptions(screen.getByLabelText('Einnahmeart'), 'gift');
    await user.type(amount(), '-5,50');
    expect(screen.getByText('Negativer Betrag: als Ausgabe erfassen?')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Ja, umstellen' }));
    expect(pressed('Ausgabe').getAttribute('aria-pressed')).toBe('true');
    expect(amount().value).toBe('5,50');
    expect(screen.queryByText(/Negativer Betrag/)).toBeNull();
    expect(screen.getByRole<HTMLInputElement>('combobox', { name: 'Empfänger' }).value).toBe(
      'Neue Person',
    );
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Notiz' }).value).toBe(
      'Notiz bleibt',
    );
    // „Zu verteilen“ with an income type is the same money on a spend: passed on (F4).
    expect(screen.getByLabelText<HTMLSelectElement>('Einnahmeart').value).toBe('gift');
    await user.click(save());
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0]![0].input).toMatchObject({
      amountCents: -550,
      memo: 'Notiz bleibt',
      splits: [{ categoryId: null, amountCents: -550, incomeTypeId: 'gift' }],
    });
  });

  it('offers the other direction for a negative expense', async () => {
    await open();
    const user = userEvent.setup();
    await user.type(amount(), '-7');
    expect(screen.getByText('Negativer Betrag: als Einnahme erfassen?')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Ja, umstellen' }));
    expect(pressed('Einnahme').getAttribute('aria-pressed')).toBe('true');
    expect(amount().value).toBe('7,00');
  });

  it('refuses a negative transfer at the field', async () => {
    const built = buildCreate(
      {
        ...emptyDraft('giro', '2026-10-01'),
        kind: 'transfer',
        toAccountId: 'wallet',
        amount: '-50',
      },
      null,
    );
    expect(built).toMatchObject({ ok: false, errors: { amount: expect.stringMatching(/über 0/) } });
    await open();
    const user = userEvent.setup();
    await user.click(pressed('Umbuchung'));
    await user.selectOptions(screen.getByLabelText('Nach Konto'), 'wallet');
    await user.type(amount(), '-50');
    await user.click(save());
    expect(amount().getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Ja, umstellen' })).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it('limits one amount to 1 billion euro and keeps a cancelling split of 0', () => {
    expect(amountProblem('expense', '1.000.000.000')).toBeUndefined();
    expect(amountProblem('expense', '1.000.000.000,01')).toMatch(/Höchstens/);
    expect(amountProblem('income', '99999999999999999999')).toMatch(/Höchstens/);
    const line = (value: string) => ({
      key: value,
      type: 'category' as const,
      categoryId: 'food',
      toAccountId: '',
      amount: value,
      memo: '',
      contactId: null,
      incomeTypeId: null,
    });
    const zero = (value: string) => ({
      ...emptyDraft('giro', '2026-10-01'),
      amount: '0',
      splitOn: true,
      splits: [line(value), line(`-${value}`)],
    });
    expect(buildCreate(zero('20'), null).ok).toBe(true);
    expect(buildCreate(zero('2000000000'), null)).toMatchObject({
      errors: { splits: expect.stringMatching(/Höchstens/) },
    });
  });

  it('shows a refused save in the dialog and keeps the inputs', async () => {
    create.mockRejectedValue(new ApiError(422, 'invalid', 'Synthetische Ablehnung.'));
    const onDone = await open();
    const user = userEvent.setup();
    await user.click(pressed('Einnahme'));
    await user.type(screen.getByRole('textbox', { name: 'Notiz' }), 'bleibt');
    await user.type(amount(), '5');
    await user.click(save());
    expect((await screen.findByRole('alert')).textContent).toContain('Synthetische Ablehnung.');
    expect(amount().value).toBe('5,00');
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Notiz' }).value).toBe(
      'bleibt',
    );
    expect(onDone).not.toHaveBeenCalled();
  });

  it('keeps a render error inside the dialog and can retry', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const close = vi.fn();
    let broken = true;
    const Form = () => {
      if (broken) throw new RangeError('synthetic');
      return <p>Maske</p>;
    };
    render(
      <>
        <p>Seite</p>
        <CaptureBoundary onClose={close}>
          <Form />
        </CaptureBoundary>
      </>,
    );
    expect(screen.getByText('Seite')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('konnte nicht angezeigt werden');
    fireEvent.click(screen.getByRole('button', { name: 'Schließen' }));
    expect(close).toHaveBeenCalledOnce();
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
    expect(await screen.findByText('Maske')).toBeTruthy();
    quiet.mockRestore();
  });
});

describe('F28 Enter in the payee field', () => {
  const income = async (typed: string) => {
    await open();
    const user = userEvent.setup();
    await user.click(pressed('Einnahme'));
    await user.type(amount(), '5');
    const payee = screen.getByRole<HTMLInputElement>('combobox', { name: 'Von (Zahler)' });
    await user.type(payee, typed);
    expect(payee.getAttribute('aria-expanded')).toBe('true');
    return { user, payee };
  };

  it.each([
    ['takes the first of several matches', 'Lade', 'Laden Beispiel'],
    ['takes the exact name before a longer one', 'laden', 'Laden'],
  ])('%s and does not save', async (_, typed, expected) => {
    const { user, payee } = await income(typed);
    await user.keyboard('{Enter}');
    expect(payee.value).toBe(expected);
    expect(create).not.toHaveBeenCalled();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
  });

  it.each(['{Escape}{Enter}', '{Tab}{Control>}{Enter}{/Control}', '{Control>}{Enter}{/Control}'])(
    'keeps a new name that starts like others with %s',
    async (keys) => {
      const { user, payee } = await income('Lade');
      await user.keyboard(keys);
      expect(payee.value).toBe('Lade');
      await waitFor(() => expect(create).toHaveBeenCalledOnce());
      expect(create.mock.calls[0]![0].input).toMatchObject({ payeeName: 'Lade' });
    },
  );
});

describe('F4 money passed on', () => {
  it('books a spend out of „Zu verteilen“ only with an income type', async () => {
    await open();
    const user = userEvent.setup();
    await user.type(amount(), '120');
    await pick(user, 'Zu verteilen');
    await user.click(save());
    expect(screen.getByText(/Bitte eine Einnahmeart wählen/)).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByLabelText('Einnahmeart'), 'gift');
    expect(screen.queryByText(/Bitte eine Einnahmeart wählen/)).toBeNull();
    await user.click(save());
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0]![0].input).toMatchObject({
      amountCents: -12_000,
      splits: [{ categoryId: null, amountCents: -12_000, incomeTypeId: 'gift' }],
    });
  });

  it('drops the income type again when a category is chosen instead', async () => {
    await open();
    const user = userEvent.setup();
    await user.type(amount(), '3');
    await pick(user, 'Zu verteilen');
    await user.selectOptions(screen.getByLabelText('Einnahmeart'), 'gift');
    await pick(user, 'Essen Muster');
    expect(screen.queryByLabelText('Einnahmeart')).toBeNull();
    await user.click(save());
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0]![0].input.splits).toEqual([
      { categoryId: 'food', amountCents: -300 },
    ]);
  });

  it('opens a stored one and saves a note without touching the split', async () => {
    await open(passedOn());
    const user = userEvent.setup();
    expect(screen.getByRole<HTMLInputElement>('combobox', { name: 'Kategorie' }).value).toBe(
      'Zu verteilen',
    );
    expect(screen.getByLabelText<HTMLSelectElement>('Einnahmeart').value).toBe('gift');
    await user.type(screen.getByRole('textbox', { name: 'Notiz' }), 'neu');
    await user.click(save());
    await waitFor(() => expect(patch).toHaveBeenCalledOnce());
    expect(patch.mock.calls[0]![0].patch).toEqual({ memo: 'neu' });
  });

  it('keeps the type of each split line on an unchanged edit', () => {
    const stored = passedOn({
      splits: [
        { ...passedOn().splits[0]!, id: 's1', amountCents: -5_000 },
        { ...passedOn().splits[0]!, id: 's2', amountCents: -7_000, incomeTypeId: 'side' },
      ],
    });
    expect(buildPatch(stored, draftFromBooking(stored), null, false)).toEqual({
      ok: true,
      value: {},
    });
  });
});

it.each([false, true])(
  'F21: the note keeps every character, typed fast or pasted (redesign: %s)',
  async (redesign) => {
    flags.REDESIGN_ENABLED = redesign;
    await open();
    const user = userEvent.setup({ delay: null });
    const note = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Notiz' });
    const text = '07.12., bis 21.12. und 19.12.; 1.234,56 n N ? -+';
    const changed: MutationRecord[] = [];
    const observer = new MutationObserver((records) => changed.push(...records));
    observer.observe(note, { childList: true, characterData: true, subtree: true });
    await user.type(note, text);
    expect(note.value).toBe(text);
    // A changed text node restyles the whole page through `:root:has(…)`: 60 ms and more per key.
    expect([...changed, ...observer.takeRecords()]).toEqual([]);
    observer.disconnect();
    await user.clear(note);
    await user.click(note);
    await user.paste(text);
    expect(note.value).toBe(text);
  },
);
