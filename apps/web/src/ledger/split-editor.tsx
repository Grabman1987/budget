import { useAmountPrivacy, AmountInput, Button, Field, Select, maskMoneyText } from '@budget/ui';
import { consumeContactCredit, parseAmount, type ContactCreditPool } from '@budget/domain';
import { ChevronDown, Plus, X, Info, Tag } from 'lucide-react';
import { createPortal } from 'react-dom';
import { KontenMenu } from './konten-menu';
import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  newSplit,
  splitRemainder,
  zeroTotalSplit,
  distributeRest,
  expandBookingLines,
  halfShareAmount,
  isPassedOn,
  lineOf,
  type BookingDraft,
  type BookingLineDraft,
  type SplitDraft,
} from './booking-model';
import { CategoryCombobox } from './category-picker';
import { lastShareContactId, rememberShareContact, type PickCategory } from './capture-model';
import { ContactSelect } from './contact-select';
import { eur } from './format';
import type { AccountRow } from './types';

export interface SplitEditorProps {
  draft: BookingDraft;
  setDraft: Dispatch<SetStateAction<BookingDraft>>;
  categories: ReadonlyArray<PickCategory>;
  accounts: ReadonlyArray<
    Pick<AccountRow, 'id' | 'name' | 'type' | 'onBudget' | 'sortOrder' | 'closedAt'>
  >;
  accountId: string;
  contacts: ReadonlyArray<{ id: string; name: string }>;
  hasAdvanceCategory: boolean;
  /** The Auslagen category: where the contact's half of "50/50 mit Kontakt" is booked. */
  advanceCategoryId?: string | undefined;
  locked: boolean;
  error: string | undefined;
  /** Explicit choices take precedence over asynchronous payee suggestions. */
  onCategoryChoose?: () => void;
  singleMetadata?: Partial<SplitDraft>;
  contactHost?: Element | null | undefined;
  compact?: boolean;
  /** A balance correction takes money out of „Zu verteilen“ without naming an income type. */
  allowReadyToAssign?: boolean;
  /**
   * Credit (cents) a contact already holds that a new share in this category would be settled
   * against (#1147); `undefined` while unknown or not applicable.
   */
  contactCredits?: (contactId: string) => ContactCreditPool[] | undefined;
  /** A spend out of „Zu verteilen“ names the income it passes on (F4). */
  incomeTypes?: ReadonlyArray<{ id: string; name: string }>;
  incomeTypeError?: string | undefined;
}

/** Retain stored rows independently: the ledger does not store a gross-line grouping. */
export function captureLines(
  draft: BookingDraft,
  singleMetadata: Partial<SplitDraft> = {},
): BookingLineDraft[] {
  if (draft.lines)
    return draft.lines.map((line) =>
      !draft.splitOn && draft.lines?.length === 1
        ? {
            ...line,
            amount: draft.amount,
            ...(draft.kind === 'income' ? { incomeTypeId: draft.incomeTypeId || null } : {}),
          }
        : line,
    );
  if (draft.splitOn) return draft.splits.map((line) => ({ ...line, shares: [] }));
  return [
    {
      key: 'single',
      type: draft.contactId ? 'contact' : 'category',
      categoryId: draft.categoryId,
      toAccountId: '',
      amount: draft.amount,
      memo: '',
      contactId: draft.contactId || null,
      ...(draft.contactId ? { purposeCategoryId: draft.purposeCategoryId || null } : {}),
      incomeTypeId: draft.kind === 'income' ? draft.incomeTypeId || null : null,
      ...singleMetadata,
      shares: [],
    },
  ];
}

/** Gross amount · category/outlay · contact shares, using the existing cent-exact mapper. */
export function SplitEditor({
  draft,
  setDraft,
  categories,
  accounts,
  accountId,
  contacts,
  advanceCategoryId,
  locked,
  error,
  onCategoryChoose,
  singleMetadata,
  contactHost,
  compact = false,
  allowReadyToAssign = false,
  contactCredits,
  incomeTypes = [],
  incomeTypeError,
}: SplitEditorProps) {
  useAmountPrivacy();
  const editorRef = useRef<HTMLFieldSetElement>(null);
  const [creatingLine, setCreatingLine] = useState<string>();
  // owner 26.11.2026: contact shares are always entered as euro amounts.
  const newShare = () => ({
    ...newSplit({ type: 'contact', amount: '' }),
    mode: 'amount' as const,
  });
  const lines = captureLines(draft, singleMetadata);
  const multiple = draft.splitOn && lines.length > 1;
  const rest = splitRemainder(draft.amount, lines);
  const expanded = expandBookingLines({ ...draft, lines });
  const sharingInvalid = lines.some((line) => line.shares.length) && !expanded.splits.length;
  // Credit left per contact while the shares are listed in order: used up once, never twice, and
  // per credit exactly as the server books it (a category-bound credit only for its category).
  const creditLeft = new Map<string, ContactCreditPool[]>();
  const update = (
    next: BookingLineDraft[] | ((current: BookingLineDraft[]) => BookingLineDraft[]),
  ) =>
    setDraft((d) => {
      const updated = typeof next === 'function' ? next(captureLines(d, singleMetadata)) : next;
      return {
        ...d,
        lines: updated,
        splitOn: updated.length > 1,
        categoryId: updated[0]?.type === 'category' ? updated[0].categoryId : '',
        contactId:
          updated.length === 1 && updated[0]?.type === 'contact'
            ? (updated[0].contactId ?? '')
            : '',
        purposeCategoryId:
          updated.length === 1 && updated[0]?.type === 'contact'
            ? (updated[0].purposeCategoryId ?? '')
            : '',
      };
    });
  const change = (key: string, patch: Partial<BookingLineDraft>) =>
    update((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  /**
   * "50/50 mit Kontakt": the contact (last used one if still listed) carries half as an advance
   * (Auslagen, purpose = the line's category), the owner keeps the rest in the line's category.
   */
  const halveWithContact = (line: BookingLineDraft) => {
    const amount = halfShareAmount(line.amount);
    if (amount === null || line.shares.length || !advanceCategoryId) return;
    const last = lastShareContactId();
    const contactId =
      (last && contacts.some((c) => c.id === last) ? last : undefined) ??
      (contacts.length === 1 ? contacts[0]!.id : null);
    change(line.key, {
      shares: [
        {
          ...newShare(),
          contactId,
          amount,
          categoryId: advanceCategoryId,
          purposeCategoryId: line.categoryId || null,
        },
      ],
    });
  };
  const canHalve = (line: BookingLineDraft) =>
    !locked &&
    Boolean(advanceCategoryId) &&
    draft.kind === 'expense' &&
    line.type === 'category' &&
    line.shares.length === 0 &&
    halfShareAmount(line.amount) !== null;
  const choose = (line: BookingLineDraft, id: string) => {
    onCategoryChoose?.();
    if (id === '__new-contact') return setCreatingLine(line.key);
    if (id.startsWith('__contact:'))
      change(line.key, {
        type: 'contact',
        contactId: id.slice(10),
        categoryId: '',
        incomeTypeId: null,
        toAccountId: '',
        shares: [],
      });
    else if (id.startsWith('__transfer:'))
      change(line.key, {
        type: 'transfer',
        toAccountId: id.slice(11),
        contactId: null,
        categoryId: '',
        incomeTypeId: null,
        shares: [],
      });
    else
      change(line.key, {
        type: 'category',
        categoryId: id === '__none' ? '' : id,
        ...(draft.kind === 'expense'
          ? {
              incomeTypeId:
                id === '__none' && !allowReadyToAssign ? (line.incomeTypeId ?? '') : null,
            }
          : {}),
        contactId: null,
        toAccountId: '',
        // An advance share made by "50/50" follows the line's category as its purpose.
        shares: line.shares.map((share) =>
          share.categoryId ? { ...share, purposeCategoryId: id === '__none' ? null : id } : share,
        ),
      });
  };
  /** Optional "Zweck" of an advance: an expense category (never Auslagen, income or cards). */
  const purposeCategories = categories.filter(
    (c) => !c.hidden && c.kind !== 'income' && c.kind !== 'advance' && c.kind !== 'card_payment',
  );
  const purposePicker = (
    label: string,
    value: string | null | undefined,
    onPick: (id: string | null) => void,
  ) => (
    <CategoryCombobox
      excludeIncome
      label={label}
      placeholder="Zweck (optional)"
      pickFirst={false}
      categories={purposeCategories}
      capturePicker
      selectedName={categories.find((c) => c.id === value)?.name ?? ''}
      onSearchChange={() => onPick(null)}
      onSelect={(id) => onPick(id || null)}
    />
  );
  const addLineControl = (
    <Button
      className={contactHost ? 'bk-line-add' : undefined}
      variant="ghost"
      aria-label={compact && !multiple ? 'Kategorie hinzufügen' : undefined}
      onClick={() => {
        const focused = document.activeElement;
        // Adding a split keeps the form body where it is (#1146).
        const body = editorRef.current?.closest<HTMLElement>('.bk-body');
        const top = body?.scrollTop ?? 0;
        update([...lines, { ...newSplit(), shares: [] }]);
        if (!compact && body) requestAnimationFrame(() => (body.scrollTop = top));
        if (compact)
          requestAnimationFrame(() => {
            // The add control can unmount, but a delayed frame must not steal new field focus.
            if (document.activeElement !== focused && document.activeElement !== document.body)
              return;
            editorRef.current
              ?.querySelector<HTMLInputElement>('.bk-line:last-of-type input')
              ?.focus();
          });
      }}
    >
      {contactHost ? (
        <>
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className={compact && !multiple ? 'sr-only' : undefined}>Kategorie hinzufügen</span>
        </>
      ) : (
        '+ Weitere Kategorie'
      )}
    </Button>
  );
  return (
    <fieldset ref={editorRef} className="bk-lines" disabled={locked}>
      <legend className="sr-only">Betrag · Kategorie · Teilen</legend>
      {locked && (
        <p className="khint">
          Diese Aufteilung enthält eine Umbuchung. Zum Ändern die Buchung löschen und neu erfassen.
        </p>
      )}
      {lines.map((line, index) => {
        const n = index + 1;
        const category = categories.find((c) => c.id === line.categoryId);
        const contact = contacts.find((c) => c.id === line.contactId);
        const lineCents = lineOf(line.amount);
        const passedOn = isPassedOn(draft.kind, line);
        const shareChange = (key: string, patch: Partial<BookingLineDraft['shares'][number]>) =>
          update((current) =>
            current.map((row) =>
              row.key === line.key
                ? {
                    ...row,
                    shares: row.shares.map((share) =>
                      share.key === key ? { ...share, ...patch } : share,
                    ),
                  }
                : row,
            ),
          );
        const contactsLast = [
          ...(draft.kind === 'expense' && !allowReadyToAssign
            ? [{ id: '__none', label: 'Zu verteilen', group: 'Einnahme weitergeben' }]
            : []),
          ...contacts.map((c) => ({
            id: `__contact:${c.id}`,
            label: `${draft.kind === 'income' ? 'Rückzahlung von Kontakt' : 'Für Kontakt auslegen'} → ${c.name}`,
            group: 'Kontakte',
          })),
          { id: '__new-contact', label: 'Kontakt neu anlegen', group: 'Kontakte' },
        ];
        const leading = [
          ...(draft.kind === 'income' || allowReadyToAssign
            ? [{ id: '__none', label: 'Zu verteilen' }]
            : []),
          ...(draft.kind === 'expense' && multiple
            ? accounts
                .filter((a) => a.id !== accountId)
                .map((a) => ({
                  id: `__transfer:${a.id}`,
                  label: `Umbuchung → ${a.name}`,
                  group: 'Konten',
                }))
            : []),
        ];
        const selectedName =
          line.type === 'contact'
            ? `${draft.kind === 'income' ? 'Rückzahlung von Kontakt' : 'Für Kontakt auslegen'} → ${contact?.name ?? 'Kontakt wählen'}`
            : line.type === 'transfer'
              ? `Umbuchung → ${accounts.find((a) => a.id === line.toAccountId)?.name ?? ''}`
              : (category?.name ??
                ((draft.kind === 'income' || allowReadyToAssign || passedOn) && !line.categoryId
                  ? 'Zu verteilen'
                  : ''));
        let allCovered = line.shares.length > 0;
        let covered = 0;
        const carriedOf = () => Math.max(0, (lineCents ?? 0) - covered);
        const shareFields = (
          <>
            {line.shares.map((share, shareIndex) => {
              const label = `${n}.${shareIndex + 1}`;
              const shareName = contacts.find((c) => c.id === share.contactId)?.name ?? 'Kontakt';
              const shareAmount = parseAmount(
                expanded.splits.find((s) => s.key === share.key)?.amount ?? '',
              );
              let pool = share.contactId ? creditLeft.get(share.contactId) : undefined;
              if (share.contactId && !pool) {
                pool = contactCredits?.(share.contactId)?.map((c) => ({ ...c }));
                if (pool) creditLeft.set(share.contactId, pool);
              }
              const shareCents = shareAmount.ok ? shareAmount.cents : 0;
              const offset = share.offsetContactCredit !== false;
              const before = pool
                ? pool
                    .filter(
                      (c) =>
                        !c.categoryId || c.categoryId === (share.categoryId || line.categoryId),
                    )
                    .reduce((sum, c) => sum + c.remainingCents, 0)
                : undefined;
              const used =
                offset && pool && shareCents > 0
                  ? consumeContactCredit(pool, share.categoryId || line.categoryId, shareCents)
                  : 0;
              covered += used;
              if (shareCents === 0 || used < shareCents) allCovered = false;
              return (
                <div
                  className="bk-share"
                  key={share.key}
                  role="group"
                  aria-label={`Kontaktanteil ${label}`}
                >
                  <p className="bk-share-heading">
                    {contacts.find((c) => c.id === share.contactId)?.name ?? 'Kontakt'} trägt
                  </p>
                  <ContactSelect
                    label={`Kontakt ${label}`}
                    value={share.contactId ?? ''}
                    contacts={contacts}
                    noneLabel="Kontakt wählen"
                    onChange={(contactId) => {
                      rememberShareContact(contactId || null);
                      shareChange(share.key, {
                        contactId: contactId || null,
                        offsetContactCredit: undefined,
                      });
                    }}
                  />
                  {share.categoryId && (
                    <div className="bk-share-purpose">
                      {purposePicker(`Zweck ${label}`, share.purposeCategoryId, (id) =>
                        shareChange(share.key, { purposeCategoryId: id }),
                      )}
                    </div>
                  )}
                  <div className="bk-share-value">
                    <AmountInput
                      currency="EUR"
                      label={`Anteil ${label} (€)`}
                      value={share.amount}
                      showOperators={false}
                      onChange={(amount) => shareChange(share.key, { amount })}
                    />
                  </div>
                  <Button
                    variant="ghost"
                    aria-label={`Kontaktanteil ${label} entfernen`}
                    onClick={() =>
                      change(line.key, { shares: line.shares.filter((s) => s.key !== share.key) })
                    }
                  >
                    {contactHost ? (
                      <X size={16} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      'Entfernen'
                    )}
                  </Button>
                  {((before ?? 0) > 0 || !offset) && (
                    <div className="bk-share-credit">
                      <label className="kcheck">
                        <input
                          type="checkbox"
                          checked={offset}
                          onChange={(event) =>
                            shareChange(share.key, {
                              offsetContactCredit: event.target.checked ? undefined : false,
                            })
                          }
                        />
                        Mit Guthaben verrechnen
                      </label>
                      {before !== undefined && (
                        <p className="khint" aria-live="polite">
                          {!offset
                            ? `Guthaben von ${shareName}: vorher und danach ${eur(before)}. Der Anteil bleibt bis zur Rückzahlung offen.`
                            : used === 0
                              ? `${shareName} hat ${eur(before)} Guthaben. Es wird mit dem Anteil verrechnet.`
                              : used === shareCents
                                ? `Bereits beglichen: Guthaben ${eur(before)} von ${shareName} deckt den Anteil. Danach ${eur(before - used)} Guthaben.`
                                : `Guthaben ${eur(before)} von ${shareName} deckt ${eur(used)}. ${eur(shareCents - used)} bleiben offen bis zur Rückzahlung. Danach ${eur(before - used)} Guthaben.`}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {line.shares.length > 0 && (
              <>
                <p className="khint" aria-live="polite">
                  {sharingInvalid
                    ? 'Kontakt und gültigen Anteil wählen. Anteile dürfen den Zeilenbetrag nicht überschreiten.'
                    : allCovered
                      ? `Kategorie trägt ${eur(carriedOf())}. Der Kontaktanteil ist mit Guthaben beglichen.`
                      : draft.kind === 'income'
                        ? // A share of an income is money owed to the contact, not a repayment (F9).
                          'Der Anteil gehört dem Kontakt: Du schuldest ihn. Hat der Kontakt dir Geld zurückgezahlt, wähle stattdessen als Kategorie „Rückzahlung von Kontakt“.'
                        : `Kategorie trägt ${eur(carriedOf())} bis zur Rückzahlung`}
                </p>
                <Button
                  variant="ghost"
                  onClick={() =>
                    change(line.key, {
                      shares: [...line.shares, newShare()],
                    })
                  }
                >
                  + Weiterer Kontakt
                </Button>
              </>
            )}
          </>
        );
        const categoryHints = (
          <>
            {' '}
            {line.type === 'category' &&
              category?.availableCents !== null &&
              category?.availableCents !== undefined && (
                <p className="kavail" aria-live="polite">
                  Verfügbar: <strong>{eur(category.availableCents)}</strong>
                  {draft.kind === 'expense' && lineCents !== undefined && (
                    <> · danach {eur(category.availableCents - lineCents)}</>
                  )}
                </p>
              )}
          </>
        );
        return (
          <div
            className="bk-line"
            key={line.key}
            data-line-key={line.key}
            role="group"
            aria-label={`Zeile ${n}`}
          >
            <div className={`bk-line-fields${multiple ? ' is-multiple' : ''}`}>
              {compact && !multiple && (
                <Tag className="bk-mobile-row-icon" size={16} aria-hidden="true" />
              )}
              {multiple && (
                <AmountInput
                  label={`Betrag ${n}`}
                  value={line.amount}
                  showOperators={false}
                  onChange={(amount) => change(line.key, { amount })}
                />
              )}
              <CategoryCombobox
                allowCreate
                excludeIncome={draft.kind === 'expense'}
                label={multiple ? `Kategorie ${n}` : 'Kategorie'}
                categories={categories}
                leading={leading}
                trailing={contactsLast}
                capturePicker
                selectedName={selectedName}
                error={!multiple ? error : undefined}
                onSearchChange={() => choose(line, '')}
                onSelect={(id) => choose(line, id)}
              />
              {line.type === 'category' && !contactHost && (
                <Button
                  variant="ghost"
                  className="bk-share-toggle"
                  aria-expanded={line.shares.length > 0}
                  onClick={() =>
                    change(line.key, {
                      shares: line.shares.length ? line.shares : [newShare()],
                    })
                  }
                >
                  Teilen{' '}
                  <ChevronDown
                    className="disclosure-chevron"
                    size={16}
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </Button>
              )}
              {line.type === 'category' && !contactHost && canHalve(line) && (
                <Button variant="ghost" onClick={() => halveWithContact(line)}>
                  50/50 mit Kontakt
                </Button>
              )}
            </div>
            {passedOn && (
              <div className="bk-income-type">
                <Field
                  label={multiple ? `Einnahmeart ${n}` : 'Einnahmeart'}
                  error={line.incomeTypeId ? undefined : incomeTypeError}
                >
                  {({ id, describedBy, invalid }) => (
                    <Select
                      id={id}
                      value={line.incomeTypeId ?? ''}
                      aria-required
                      aria-describedby={describedBy}
                      aria-invalid={invalid}
                      onChange={(e) => change(line.key, { incomeTypeId: e.target.value })}
                    >
                      <option value="">Einnahmeart wählen</option>
                      {incomeTypes.map((type) => (
                        <option key={type.id} value={type.id}>
                          {type.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              </div>
            )}
            {line.type === 'contact' && category && category.kind !== 'advance' && (
              <p className="khint">Ursprüngliche Kategorie: {category.name}</p>
            )}
            {line.type === 'contact' &&
              !(category && category.kind !== 'advance') &&
              purposePicker(multiple ? `Zweck ${n}` : 'Zweck', line.purposeCategoryId, (id) =>
                change(line.key, { purposeCategoryId: id }),
              )}
            {compact && !multiple && (
              <div className="bk-category-tools">
                {line.type === 'category' && category?.availableCents != null && (
                  <KontenMenu
                    className="bk-category-context"
                    label="Vorschläge und Verfügbarkeit"
                    icon={<Info size={16} strokeWidth={1.75} aria-hidden="true" />}
                    iconOnly
                  >
                    {categoryHints}
                  </KontenMenu>
                )}
                {addLineControl}
              </div>
            )}
            {creatingLine === line.key && (
              <ContactSelect
                label="Neuer Kontakt"
                value=""
                onChange={(contactId) => {
                  if (contactId) {
                    choose(line, `__contact:${contactId}`);
                    setCreatingLine(undefined);
                    requestAnimationFrame(() => {
                      const row = Array.from(
                        editorRef.current?.querySelectorAll<HTMLElement>('.bk-line') ?? [],
                      ).find((el) => el.dataset['lineKey'] === line.key);
                      row?.querySelector<HTMLInputElement>('input[role="combobox"]')?.focus();
                    });
                  }
                }}
                contacts={contacts}
                noneLabel="Kontakt wählen"
                createInitially
                onUndoCreated={(id) =>
                  update((current) =>
                    current.map((row) =>
                      row.key === line.key && row.contactId === id
                        ? { ...row, type: 'category', contactId: null, categoryId: '' }
                        : row,
                    ),
                  )
                }
              />
            )}
            {line.type === 'transfer' &&
              accounts.some((a) => a.id === line.toAccountId && !a.onBudget) && (
                <CategoryCombobox
                  allowCreate
                  excludeIncome={draft.kind === 'expense'}
                  label={`Kategorie für Umbuchung ${n}`}
                  capturePicker
                  categories={categories}
                  selectedName={category?.name ?? ''}
                  onSearchChange={() => {
                    onCategoryChoose?.();
                    change(line.key, { categoryId: '' });
                  }}
                  onSelect={(categoryId) => {
                    onCategoryChoose?.();
                    change(line.key, { categoryId });
                  }}
                />
              )}
            {!(compact && !multiple) && categoryHints}
            {contactHost && line.type === 'category'
              ? createPortal(
                  <fieldset
                    disabled={locked}
                    className="bk-contact-line"
                    aria-label={`Kontaktanteile zu Zeile ${n}`}
                  >
                    <legend>Bezahlt für{multiple && ` · ${selectedName || `Zeile ${n}`}`}</legend>
                    {shareFields}
                    {line.shares.length === 0 && (
                      <Button
                        variant="ghost"
                        className="bk-contact-add"
                        onClick={() =>
                          change(line.key, {
                            shares: [newShare()],
                          })
                        }
                      >
                        <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
                        Kontakt hinzufügen
                      </Button>
                    )}
                    {canHalve(line) && (
                      <Button
                        variant="ghost"
                        className="bk-contact-add"
                        onClick={() => halveWithContact(line)}
                      >
                        50/50 mit Kontakt
                      </Button>
                    )}
                  </fieldset>,
                  contactHost,
                  line.key,
                )
              : shareFields}
            {multiple && (
              <div className="bk-line-actions">
                {rest !== 0 && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      const filled = distributeRest(
                        { ...draft, splits: lines },
                        line.key,
                      ).splits.find((row) => row.key === line.key);
                      if (filled) change(line.key, { amount: filled.amount });
                    }}
                    aria-label={`Rest verteilen in Zeile ${n}`}
                  >
                    Rest verteilen
                  </Button>
                )}
                <Button
                  variant="ghost"
                  aria-label={`Zeile ${n} entfernen`}
                  onClick={() => update(lines.filter((s) => s.key !== line.key))}
                >
                  {contactHost ? (
                    <X size={16} strokeWidth={1.75} aria-hidden="true" />
                  ) : (
                    'Entfernen'
                  )}
                </Button>
              </div>
            )}
          </div>
        );
      })}
      {!(compact && !multiple) && addLineControl}
      {(multiple || lines.some((line) => line.shares.length > 0)) && (
        <p
          className={rest === 0 && !sharingInvalid ? 'kdiff is-ok' : 'kdiff is-bad'}
          aria-live="polite"
        >
          Rest: {eur(rest)}
          {(rest !== 0 || lines.some((line) => !line.amount) || sharingInvalid) && (
            <span>
              {' '}
              · Speichern geht erst, wenn alle Zeilen gültig sind und der Rest 0,00 € ist.
            </span>
          )}
        </p>
      )}
      {multiple &&
        zeroTotalSplit({ ...expanded, splitOn: true }) &&
        expanded.splits.some((s) => s.type === 'contact' || s.contactId) && (
          // #1445: the ledger treats a zero-total contact booking like a settlement.
          <p className="khint">
            Summe 0: Diese Buchung bindet ältere Buchungen dieses Kontakts; deren Beträge lassen
            sich danach nicht mehr ändern.
          </p>
        )}
      {error && multiple && (
        <p className="field-error" role="alert">
          {maskMoneyText(error)}
        </p>
      )}
    </fieldset>
  );
}
