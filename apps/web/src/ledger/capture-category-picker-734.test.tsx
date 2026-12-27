// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@budget/ui';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { SplitEditor, captureLines } from './split-editor';
import { buildCreate, emptyDraft, type BookingDraft } from './booking-model';
import { Combobox } from './combobox';
import { CategoryCombobox } from './category-picker';
import type { PickCategory } from './capture-model';

const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
});
const category = (id: string, name: string, group: string): PickCategory => ({
  id,
  name,
  group,
  kind: 'expense',
  cls: 'need',
  availableCents: null,
  hidden: false,
});
function mount(categories: PickCategory[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  function Form() {
    const [draft, setDraft] = useState<BookingDraft>({
      ...emptyDraft('account-734', '2026-10-21'),
      amount: '10,00',
    });
    return (
      <>
        <SplitEditor
          draft={draft}
          setDraft={setDraft}
          categories={categories}
          accounts={[]}
          accountId="account-734"
          contacts={[{ id: 'contact-734', name: 'Kontakt Alpha' }]}
          hasAdvanceCategory
          locked={false}
          error={undefined}
        />
        <output data-testid="payload">
          {JSON.stringify(
            buildCreate({ ...draft, lines: captureLines(draft) }, null, {
              requireCategory: true,
              advanceCategoryId: 'advance-734',
            }),
          )}
        </output>
      </>
    );
  }
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <Form />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

it('keeps category groups before contacts even for a category-substring/contact-prefix search', async () => {
  const user = mount([
    category('cat-a', 'Kategorie A', 'Gruppe A'),
    category('cat-b', 'Muster für Wege', 'Gruppe B'),
  ]);
  const field = screen.getByRole('combobox', { name: 'Kategorie' });
  await user.click(field);
  expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
    'Kategorie A',
    'Muster für Wege',
    'Zu verteilen',
    'Für Kontakt auslegen → Kontakt Alpha',
    'Kontakt neu anlegen',
  ]);
  expect(screen.getByText('Gruppe A')).toBeTruthy();
  expect(screen.getByText('Gruppe B')).toBeTruthy();
  await user.paste('für');
  expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
    'Muster für Wege',
    'Für Kontakt auslegen → Kontakt Alpha',
  ]);
  expect(field.getAttribute('aria-activedescendant')).toBe(screen.getAllByRole('option')[0]?.id);
  await user.keyboard('{Enter}');
  expect(JSON.parse(screen.getByTestId('payload').textContent ?? '')).toMatchObject({
    ok: true,
    value: { amountCents: -1000, splits: [{ categoryId: 'cat-b', amountCents: -1000 }] },
  });
});

it('keeps the contact and contact creation reachable after sixty-one categories', async () => {
  const user = mount(
    Array.from({ length: 61 }, (_, i) => category(`cat-${i}`, `Kategorie ${i}`, 'Gruppe A')),
  );
  await user.click(screen.getByRole('combobox', { name: 'Kategorie' }));
  expect(screen.getAllByRole('option')).toHaveLength(64);
  expect(screen.getAllByRole('option').at(-2)?.textContent).toBe(
    'Für Kontakt auslegen → Kontakt Alpha',
  );
  expect(screen.getAllByRole('option').at(-1)?.textContent).toBe('Kontakt neu anlegen');
  expect(screen.getByRole('button', { name: 'Neue Kategorie …' })).toBeTruthy();
  await user.keyboard('{ArrowDown>63/}{Enter}');
  expect(JSON.parse(screen.getByTestId('payload').textContent ?? '')).toMatchObject({
    ok: true,
    value: {
      amountCents: -1000,
      splits: [
        {
          categoryId: 'advance-734',
          contactId: 'contact-734',
          amountCents: -1000,
        },
      ],
    },
  });
  const field = screen.getByRole('combobox', { name: 'Kategorie' });
  await user.click(field);
  await user.clear(field);
  await user.keyboard('{ArrowDown>63/}{Enter}');
  expect(screen.getByLabelText('Name des neuen Kontakts')).toBeTruthy();
});

it('preserves the default payee combobox cap and prefix matching', async () => {
  function Payee() {
    const [text, setText] = useState('');
    const options = Array.from({ length: 61 }, (_, i) => ({ id: `${i}`, label: `Weitere ${i}` }));
    options[0] = { id: 'contains', label: 'Vorher Muster' };
    options[1] = { id: 'prefix', label: 'Muster Anfang' };
    return (
      <Combobox
        label="Empfänger"
        value={text}
        onChange={setText}
        options={options}
        onSelect={() => undefined}
        listWhenEmpty
      />
    );
  }
  render(<Payee />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('combobox', { name: 'Empfänger' }));
  expect(screen.getAllByRole('option')).toHaveLength(60);
  await user.paste('Muster');
  expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
    'Muster Anfang',
    'Vorher Muster',
  ]);
});

it('rejects an exact category name shared by two options without a valid selection', async () => {
  const user = mount([
    category('cat-a', 'Gleicher Name', 'Gruppe A'),
    category('cat-b', 'Gleicher Name', 'Gruppe B'),
  ]);
  const field = screen.getByRole('combobox', { name: 'Kategorie' });
  await user.click(field);
  await user.type(field, 'Gleicher Name');
  await user.tab();
  expect(field.getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByText('Bitte eine Kategorie aus der Liste wählen.')).toBeTruthy();
  expect(JSON.parse(screen.getByTestId('payload').textContent ?? '')).toMatchObject({ ok: false });
});

it('keeps a focused category picker visible when the root document is scrolled behind its modal', async () => {
  const oldOverflowX = document.documentElement.style.overflowX;
  const oldOverflowY = document.documentElement.style.overflowY;
  document.documentElement.style.overflowX = 'hidden';
  document.documentElement.style.overflowY = 'hidden';
  expect(getComputedStyle(document.documentElement).overflowX).toBe('hidden');
  expect(getComputedStyle(document.documentElement).overflowY).toBe('hidden');
  const rect = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(16, 100, 233, 44));
  const rootRect = vi
    .spyOn(document.documentElement, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(0, -1000, 390, 3000));
  const rootHeight = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(768);
  try {
    const user = mount([category('cat-root', 'Kategorie sichtbar', 'Gruppe A')]);
    const field = screen.getByRole('combobox', { name: 'Kategorie' });
    await user.click(field);
    act(() => window.dispatchEvent(new Event('resize')));
    expect(field.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('option', { name: 'Kategorie sichtbar' })).toBeTruthy();
    expect(screen.getByRole('listbox').hidden).toBe(false);
  } finally {
    rootHeight.mockRestore();
    rootRect.mockRestore();
    rect.mockRestore();
    document.documentElement.style.overflowX = oldOverflowX;
    document.documentElement.style.overflowY = oldOverflowY;
  }
});

it('clears the stored category while searching and retains invalid text on blur', async () => {
  const user = mount([category('cat-a', 'Kategorie A', 'Gruppe A')]);
  const field = screen.getByRole<HTMLInputElement>('combobox', { name: 'Kategorie' });
  await user.click(field);
  await user.click(screen.getByRole('option', { name: 'Kategorie A' }));
  await user.click(field);
  await user.clear(field);
  await user.paste('Suchtext ohne Treffer');
  expect(JSON.parse(screen.getByTestId('payload').textContent ?? '')).toMatchObject({
    ok: false,
  });
  await user.tab();
  await user.tab();
  expect(field.value).toBe('Suchtext ohne Treffer');
  expect(field.getAttribute('aria-invalid')).toBe('true');
  await user.click(field);
  await user.clear(field);
  await user.tab();
  expect(field.value).toBe('');
  expect(JSON.parse(screen.getByTestId('payload').textContent ?? '')).toMatchObject({ ok: false });
});

it('leaves an ambiguous category prefix invalid until a full label is entered', async () => {
  const user = mount([
    category('cat-a', 'Freizeit Alltag', 'Gruppe A'),
    category('cat-b', 'Freizeit Reise', 'Gruppe A'),
  ]);
  const field = screen.getByRole<HTMLInputElement>('combobox', { name: 'Kategorie' });
  await user.type(field, 'Freizeit');
  await user.tab();
  expect(field.value).toBe('Freizeit');
  expect(field.getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByText('Bitte eine Kategorie aus der Liste wählen.')).toBeTruthy();
  expect(JSON.parse(screen.getByTestId('payload').textContent ?? '')).toMatchObject({ ok: false });
  await user.clear(field);
  await user.type(field, 'Freizeit Reise');
  await user.tab();
  expect(field.value).toBe('Freizeit Reise');
  expect(JSON.parse(screen.getByTestId('payload').textContent ?? '')).toMatchObject({
    ok: true,
    value: { amountCents: -1000, splits: [{ categoryId: 'cat-b', amountCents: -1000 }] },
  });
});

it('does not commit a category choice while typing in an inline picker', async () => {
  const onSelect = vi.fn();
  render(
    <CategoryCombobox
      label="Kategorie"
      capturePicker
      categories={[category('cat-a', 'Kategorie A', 'Gruppe A')]}
      selectedName="Kategorie A"
      onSelect={onSelect}
    />,
  );
  const user = userEvent.setup();
  const field = screen.getByRole<HTMLInputElement>('combobox', { name: 'Kategorie' });
  await user.clear(field);
  await user.type(field, 'Kategorie');
  expect(field.value).toBe('Kategorie');
  expect(onSelect).not.toHaveBeenCalled();
  await user.clear(field);
  await user.type(field, 'Suchtext ohne Treffer');
  await user.tab();
  expect(field.value).toBe('Kategorie A');
  expect(field.getAttribute('aria-invalid')).toBe('false');
  expect(onSelect).not.toHaveBeenCalled();
  await user.click(field);
  await user.click(screen.getByRole('option', { name: 'Kategorie A' }));
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('cat-a');
});
