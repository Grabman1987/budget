import {
  bookingLineShares,
  formatDecimal,
  cents as toCents,
  MAX_AMOUNT_CENTS,
  parseAmount,
} from '@budget/domain';
import type { BookingCreate, BookingPatch, SplitInput } from './api';
import type { Rhythm } from '../expected/api';
import type { BookingFlag, ListedBooking } from './types';

/** Form state of the booking panel (texts as typed) and its translation to API payloads. */

export type BookingKind = 'expense' | 'income' | 'transfer';

/** What a split line is: a category, a contact's share (Auslage) or a transfer to another account. */
export type SplitType = 'category' | 'contact' | 'transfer';

export interface SplitDraft {
  key: string;
  type: SplitType;
  categoryId: string;
  /** Transfer lines: the account the money goes to (new bookings only). */
  toAccountId: string;
  amount: string;
  memo: string;
  /** Not edited in the panel, but kept: an edit must not drop the contact share. */
  contactId: string | null;
  /**
   * On an expense line without category: what income is passed on, booked to „Zu verteilen“;
   * `''` = „Zu verteilen“ chosen, income type still missing; `null` = nothing chosen (F4).
   */
  incomeTypeId: string | null;
  /** Advance ("Auslagen") lines only: what it was for (an expense category). */
  purposeCategoryId?: string | null | undefined;
  offsetContactCredit?: false | undefined;
}

export interface ContactShareDraft extends SplitDraft {
  mode: 'percent' | 'amount';
}

/** Gross category/outlay lines, translated to the existing ledger splits only at the boundary. */
export interface BookingLineDraft extends SplitDraft {
  shares: ContactShareDraft[];
}

export interface BookingDraft {
  kind: BookingKind;
  repeat?: Rhythm | '';
  incomeNextMonth?: boolean | undefined;
  accountId: string;
  /** Transfers only: the account the money goes to. */
  toAccountId: string;
  date: string;
  /** As typed; a negative amount is refused (`amountProblem`), the kind decides the sign. */
  amount: string;
  payee: string;
  /** `''` = no category ("Zu verteilen" on an income, see `incomeTypeId` of a line on a spend). */
  categoryId: string;
  /** Income only: what kind of income this is (Gehalt, Sonderzahlung, …); `''` = none. */
  incomeTypeId: string;
  /** One line only: the contact who is paid for (Auslage) or pays back; `''` = none. */
  contactId: string;
  /** One advance line only: what it was for; `''` / absent = none. */
  purposeCategoryId?: string | undefined;
  projectId: string;
  memo: string;
  status: 'pending' | 'confirmed';
  flag: '' | BookingFlag;
  splitOn: boolean;
  splits: SplitDraft[];
  lines?: BookingLineDraft[];
}

export type DraftErrors = Partial<
  Record<
    | 'amount'
    | 'account'
    | 'toAccount'
    | 'date'
    | 'splits'
    | 'category'
    | 'incomeType'
    | 'contact'
    | 'payee'
    | 'memo',
    string
  >
>;

let splitSeq = 0;
export const newSplit = (over: Partial<SplitDraft> = {}): SplitDraft => ({
  key: `s${++splitSeq}`,
  categoryId: '',
  amount: '',
  memo: '',
  type: 'category',
  toAccountId: '',
  contactId: null,
  incomeTypeId: null,
  ...over,
});

export const emptyDraft = (accountId: string, date: string): BookingDraft => ({
  kind: 'expense',
  incomeNextMonth: false,
  accountId,
  toAccountId: '',
  date,
  amount: '',
  payee: '',
  categoryId: '',
  incomeTypeId: '',
  contactId: '',
  projectId: '',
  memo: '',
  status: 'pending',
  flag: '',
  splitOn: false,
  splits: [],
});

const plain = (value: number) => formatDecimal(toCents(Math.abs(value)));

/**
 * Is the booking an Umbuchung as a whole? A whole-booking leg is. A split-level transfer (one
 * line of a booking goes to another account) only is when that line is the booking's only line;
 * with other lines ("30 € Essen + 20 € → Sparkonto") it opens in the split editor instead.
 */
export const isTransferBooking = (b: Pick<ListedBooking, 'transferId' | 'splits'>): boolean =>
  b.splits.some((s) => s.transferId) ? b.splits.length === 1 : b.transferId !== null;

/** Draft that shows an existing booking; `reconciled` is shown as confirmed (status stays as is). */
export function draftFromBooking(b: ListedBooking): BookingDraft {
  const several = b.splits.length > 1;
  return {
    incomeNextMonth: b.incomeNextMonth ?? false,
    kind: isTransferBooking(b) ? 'transfer' : b.amountCents < 0 ? 'expense' : 'income',
    accountId: b.accountId,
    toAccountId: b.transferAccountId ?? '',
    date: b.date,
    amount: plain(b.amountCents),
    payee: b.payeeName ?? '',
    // Old cached rows lack kind and retain the legacy Auslagen removal guard.
    categoryId:
      b.splits[0]?.contactId && !several && (b.splits[0].categoryKind ?? 'advance') === 'advance'
        ? ''
        : (b.splits[0]?.categoryId ?? ''),
    incomeTypeId: b.splits[0]?.incomeTypeId ?? '',
    contactId: several ? '' : (b.splits[0]?.contactId ?? ''),
    purposeCategoryId: several ? '' : (b.splits[0]?.purposeCategoryId ?? ''),
    projectId: b.projectId ?? '',
    memo: b.memo ?? '',
    status: b.status === 'pending' ? 'pending' : 'confirmed',
    flag: b.flag ?? '',
    splitOn: several,
    splits: several
      ? b.splits.map((s) =>
          newSplit({
            type: s.contactId ? 'contact' : s.transferId ? 'transfer' : 'category',
            toAccountId: s.transferId ? (b.transferAccountId ?? '') : '',
            categoryId: s.categoryId ?? '',
            // Each line keeps its own sign, relative to the booking (a refund line in a spend: −).
            amount: formatDecimal(toCents(s.amountCents * (b.amountCents < 0 ? -1 : 1))),
            memo: s.memo ?? '',
            contactId: s.contactId,
            incomeTypeId: s.incomeTypeId,
            purposeCategoryId: s.purposeCategoryId ?? null,
          }),
        )
      : [],
  };
}

export const TOO_HIGH = 'Höchstens 1 Milliarde Euro je Betrag.';
export const tooHigh = (text: string) => {
  const parsed = parseAmount(text);
  return parsed.ok ? Math.abs(parsed.cents) > MAX_AMOUNT_CENTS : parsed.error === 'too-large';
};

/** What is wrong with the typed total, shown while typing; `undefined` when empty or usable. */
export function amountProblem(kind: BookingKind, text: string): string | undefined {
  if (tooHigh(text)) return TOO_HIGH;
  const parsed = parseAmount(text);
  if (!parsed.ok || parsed.cents >= 0) return undefined;
  if (kind === 'income') return 'Negativer Betrag: als Ausgabe erfassen?';
  if (kind === 'expense') return 'Negativer Betrag: als Einnahme erfassen?';
  return 'Der Betrag einer Umbuchung muss über 0 liegen. Für die Gegenrichtung die Konten tauschen.';
}

/** Expense line that takes money out of „Zu verteilen“ instead of a category (F4). */
export const isPassedOn = (
  kind: BookingKind,
  line: Pick<SplitDraft, 'type' | 'categoryId' | 'incomeTypeId'>,
): boolean =>
  kind === 'expense' &&
  line.type === 'category' &&
  !line.categoryId &&
  typeof line.incomeTypeId === 'string';

/** Absolute cents of an amount field (the kind decides the sign); `undefined` if unreadable. */
export const amountOf = (text: string): number | undefined => {
  const parsed = parseAmount(text);
  return parsed.ok && !tooHigh(text) ? Math.abs(parsed.cents) : undefined;
};

/**
 * Cents of a split line as typed, relative to the booking: a plain number goes the booking's way,
 * a minus takes it back (a −10 refund line inside a 50 spend). The sum of the lines is the total.
 */
export const lineOf = (text: string): number | undefined => {
  const parsed = parseAmount(text);
  return parsed.ok && !tooHigh(text) ? parsed.cents : undefined;
};

function expandLine(line: BookingLineDraft): SplitDraft[] {
  if (!line.shares.length) return [line];
  const amount = lineOf(line.amount);
  if (amount === undefined || line.type !== 'category') throw new RangeError('Ungültige Zeile.');
  const result = bookingLineShares(
    amount,
    line.shares.map((s) => {
      const value = lineOf(s.amount);
      if (value === undefined || !s.contactId) throw new RangeError('Kontakt und Anteil fehlen.');
      return { mode: s.mode, value };
    }),
  );
  return [
    ...(result.categoryCents
      ? [{ ...line, amount: formatDecimal(toCents(result.categoryCents)) }]
      : []),
    ...line.shares.map((s, i) => ({
      ...s,
      type: 'contact' as const,
      // A share that already names its category (the 50/50 button: Auslagen) keeps it.
      categoryId: s.categoryId || line.categoryId,
      amount: formatDecimal(toCents(result.contactCents[i]!)),
    })),
  ];
}

/**
 * "50/50 mit Kontakt": the contact's half of a line as an amount text, `null` when the line has no
 * readable positive amount of at least two cents. The odd cent stays with the owner (category).
 */
export function halfShareAmount(lineAmount: string): string | null {
  const value = lineOf(lineAmount);
  if (value === undefined || value < 2) return null;
  return formatDecimal(toCents(Math.floor(value / 2)));
}

/** Invalid sharing expands to no rows so existing create/patch validation refuses the save. */
export function expandBookingLines(draft: BookingDraft): BookingDraft {
  if (!draft.lines) return draft;
  try {
    return { ...draft, splitOn: true, splits: draft.lines.flatMap(expandLine) };
  } catch {
    return { ...draft, splitOn: true, splits: [] };
  }
}

/** The numbers of the split chain: total minus distributed is what is left (cents, unsigned). */
export function splitChain(draft: BookingDraft) {
  const totalCents = amountOf(draft.amount) ?? 0;
  const distributedCents = draft.splits.reduce((sum, s) => sum + (lineOf(s.amount) ?? 0), 0);
  return { totalCents, distributedCents, restCents: totalCents - distributedCents };
}

/** Fill one line with the total minus all other lines, preserving signed refund lines. */
export function distributeRest(draft: BookingDraft, key: string): BookingDraft {
  const total = amountOf(draft.amount);
  const others = draft.splits.filter((s) => s.key !== key);
  if (
    total === undefined ||
    others.some((s) => s.amount.trim() !== '' && lineOf(s.amount) === undefined)
  )
    return draft;
  const remaining = total - others.reduce((sum, s) => sum + (lineOf(s.amount) ?? 0), 0);
  if (!Number.isSafeInteger(remaining)) return draft;
  return {
    ...draft,
    splits: draft.splits.map((s) =>
      s.key === key ? { ...s, amount: formatDecimal(toCents(remaining)) } : s,
    ),
  };
}

/** Why a split cannot be saved (in words the panel shows), or `undefined` when it can. */
function splitProblem(
  draft: BookingDraft,
  abs: number | undefined,
  options: ValidateOptions,
): string | undefined {
  if (draft.splits.length < (draft.lines ? 1 : 2))
    return draft.lines
      ? 'Eine Aufteilung braucht gültige Zeilen.'
      : 'Eine Aufteilung braucht mindestens zwei Zeilen.';
  if (draft.splits.some((s) => tooHigh(s.amount))) return TOO_HIGH;
  if (draft.splits.some((s) => (lineOf(s.amount) ?? 0) === 0))
    return 'Jede Zeile braucht einen Betrag.';
  for (const s of draft.splits) {
    if (s.type === 'contact' && !s.contactId) return 'Bei einem Kontakt-Anteil fehlt der Kontakt.';
    if (s.type === 'transfer') {
      if (draft.kind !== 'expense') return 'Eine Umbuchungs-Zeile gibt es nur bei einer Ausgabe.';
      if (!s.toAccountId) return 'Bei einer Umbuchungs-Zeile fehlt das Zielkonto.';
      if (s.toAccountId === draft.accountId)
        return 'Quelle und Ziel müssen verschiedene Konten sein.';
      if (options.trackingAccountIds?.has(s.toAccountId) && !s.categoryId)
        return 'Eine Umbuchung auf ein Tracking-Konto braucht eine Kategorie, z. B. Investieren.';
    }
    if (
      s.type === 'category' &&
      options.requireCategory &&
      draft.kind === 'expense' &&
      !s.categoryId &&
      !isPassedOn(draft.kind, s)
    )
      return 'Jede Zeile einer Ausgabe braucht eine Kategorie.';
  }
  if (abs !== undefined && splitRemainder(draft.amount, draft.splits) !== 0)
    return 'Die Aufteilung ergibt nicht den Gesamtbetrag.';
  return undefined;
}

/** API line of one split draft: the type decides category, contact and transfer. */
function splitInput(draft: BookingDraft, s: SplitDraft, options: ValidateOptions): SplitInput {
  const amountCents = sign(draft.kind, lineOf(s.amount) ?? 0);
  const memo = s.memo.trim() ? { memo: s.memo.trim() } : {};
  if (s.type === 'contact') {
    // An existing contact line keeps its category; a new one runs through Auslagen.
    return {
      categoryId: s.categoryId || options.advanceCategoryId || null,
      amountCents,
      contactId: s.contactId,
      ...(s.purposeCategoryId ? { purposeCategoryId: s.purposeCategoryId } : {}),
      ...(s.offsetContactCredit === false ? { offsetContactCredit: false } : {}),
      ...(s.incomeTypeId ? { incomeTypeId: s.incomeTypeId } : {}),
      ...memo,
    };
  }
  if (s.type === 'transfer') {
    // Only a transfer to a tracking account is categorised; to a budget account it has none.
    const tracked = !options.trackingAccountIds || options.trackingAccountIds.has(s.toAccountId);
    return {
      categoryId: (tracked && s.categoryId) || null,
      amountCents,
      transferAccountId: s.toAccountId,
      ...memo,
    };
  }
  const incomeTypeId =
    s.incomeTypeId || (draft.kind === 'income' ? draft.incomeTypeId || null : null);
  return {
    categoryId: s.categoryId || null,
    amountCents,
    ...memo,
    ...(incomeTypeId ? { incomeTypeId } : {}),
  };
}

/** Total minus the split amounts entered so far (cents, lines signed); negative when over-allocated. */
export function splitRemainder(total: string, splits: ReadonlyArray<SplitDraft>): number {
  const sum = splits.reduce((s, x) => s + (lineOf(x.amount) ?? 0), 0);
  return (amountOf(total) ?? 0) - sum;
}

// `|| 0` keeps a zero total (#1445) a plain 0 instead of -0.
const sign = (kind: BookingKind, abs: number) => (kind === 'income' ? abs : -abs) || 0;

interface Built<T> {
  ok: true;
  value: T;
}
interface Failed {
  ok: false;
  errors: DraftErrors;
}

/** Common checks; returns the absolute amount and the split inputs (with signs) when valid. */
export interface ValidateOptions {
  /** Capture wants a category on every new spend; editing an imported booking does not. */
  requireCategory?: boolean;
  /** A transfer between a budget and a tracking account is categorised (SPEC §5.3). */
  transferNeedsCategory?: boolean;
  /**
   * The category contact shares run through (kind `advance`); `undefined` when there is none yet:
   * the server then creates it with the first share.
   */
  advanceCategoryId?: string | undefined;
  /** Tracking accounts: a transfer line to one needs a category, to any other account it has none. */
  trackingAccountIds?: ReadonlySet<string>;
}

/**
 * #1445: a total of 0 is a booking when it is split into at least two non-zero lines that cancel
 * out (credit → gift, credit → category); the API and the ledger accept it.
 */
export function zeroTotalSplit(draft: BookingDraft): boolean {
  return (
    draft.kind !== 'transfer' &&
    draft.splitOn &&
    draft.splits.filter((s) => (lineOf(s.amount) ?? 0) !== 0).length >= 2 &&
    draft.splits.reduce((sum, s) => sum + (lineOf(s.amount) ?? 0), 0) === 0
  );
}

function validate(
  draft: BookingDraft,
  options: ValidateOptions = {},
): {
  errors: DraftErrors;
  abs?: number;
  splits?: SplitInput[];
} {
  const errors: DraftErrors = {};
  const abs = amountOf(draft.amount);
  const problem = amountProblem(draft.kind, draft.amount);
  if (problem) errors.amount = problem;
  else if (abs === undefined || (abs === 0 && !zeroTotalSplit(draft)))
    errors.amount = 'Bitte einen Betrag ungleich 0 eintragen.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) errors.date = 'Bitte ein Datum wählen.';
  if (!draft.accountId) errors.account = 'Bitte ein Konto wählen.';
  if (draft.kind === 'transfer') {
    if (!draft.toAccountId) errors.toAccount = 'Bitte das Zielkonto wählen.';
    else if (draft.toAccountId === draft.accountId)
      errors.toAccount = 'Quelle und Ziel müssen verschiedene Konten sein.';
  }
  if (options.requireCategory && !draft.categoryId && !draft.splitOn && !draft.contactId) {
    if (draft.kind === 'expense')
      errors.category = 'Kategorie fehlt. Wähle einen Vorschlag oder „Alle“.';
    if (draft.kind === 'transfer' && options.transferNeedsCategory)
      errors.category =
        'Umbuchungen auf Tracking-Konten brauchen eine Kategorie, z. B. Investieren.';
  }
  let splits: SplitInput[] | undefined;
  // The lines are read against a usable total only, so a refused amount is reported once.
  if (draft.splitOn && draft.kind !== 'transfer' && !problem) {
    if (draft.splits.some((s) => isPassedOn(draft.kind, s) && !s.incomeTypeId))
      errors.incomeType = 'Welche Einnahme gibst du weiter? Bitte eine Einnahmeart wählen.';
    const wrong = splitProblem(draft, abs, options);
    if (wrong) errors.splits = wrong;
    else splits = draft.splits.map((s) => splitInput(draft, s, options));
  }
  return { errors, ...(abs !== undefined ? { abs } : {}), ...(splits ? { splits } : {}) };
}

/** Whether the draft carries a contact share (the server then needs payee and note). */
export function hasContactShare(draft: BookingDraft): boolean {
  const d = expandBookingLines(draft);
  if (d.kind === 'transfer') return false;
  return d.splitOn ? d.splits.some((s) => s.type === 'contact' || s.contactId) : !!d.contactId;
}

/** A contact booking needs a payee and a note (booking note or the share's note), like the server. */
export function contactEntryErrors(draft: BookingDraft, hasPayee: boolean): DraftErrors {
  if (!hasContactShare(draft)) return {};
  const d = expandBookingLines(draft);
  const shares = d.splitOn ? d.splits.filter((s) => s.type === 'contact' || s.contactId) : [];
  const noted = d.memo.trim() !== '' || (shares.length > 0 && shares.every((s) => s.memo.trim()));
  return {
    ...(hasPayee ? {} : { payee: 'Kontakt-Buchungen brauchen einen Empfänger.' }),
    ...(noted ? {} : { memo: 'Kontakt-Buchungen brauchen eine Notiz.' }),
  };
}

/** Payload for `POST /bookings`. `payeeId` was resolved from the typed name by the caller. */
export function buildCreate(
  draft: BookingDraft,
  payeeId: string | null,
  options: ValidateOptions = {},
): Built<BookingCreate> | Failed {
  draft = expandBookingLines(draft);
  const { errors, abs, splits } = validate(draft, options);
  if (Object.keys(errors).length > 0 || abs === undefined) return { ok: false, errors };
  const memo = draft.memo.trim() || null;
  if (draft.kind === 'transfer') {
    return {
      ok: true,
      value: {
        type: 'transfer',
        fromAccountId: draft.accountId,
        toAccountId: draft.toAccountId,
        date: draft.date,
        amountCents: abs,
        categoryId: draft.categoryId || null,
        memo,
        status: draft.status,
        ...(draft.projectId ? { projectId: draft.projectId } : {}),
      },
    };
  }
  return {
    ok: true,
    value: {
      type: 'booking',
      ...(draft.repeat ? { repeat: draft.repeat } : {}),
      ...(draft.kind === 'income' && draft.incomeNextMonth !== undefined
        ? { incomeNextMonth: draft.incomeNextMonth }
        : {}),
      accountId: draft.accountId,
      date: draft.date,
      amountCents: sign(draft.kind, abs),
      payeeId,
      memo,
      status: draft.status,
      flag: draft.flag || null,
      ...(draft.projectId ? { projectId: draft.projectId } : {}),
      splits: splits ?? [
        draft.contactId
          ? {
              categoryId: options.advanceCategoryId ?? null,
              amountCents: sign(draft.kind, abs),
              contactId: draft.contactId,
              ...(draft.purposeCategoryId ? { purposeCategoryId: draft.purposeCategoryId } : {}),
            }
          : {
              categoryId: draft.categoryId || null,
              amountCents: sign(draft.kind, abs),
              ...(draft.kind === 'income' && draft.incomeTypeId
                ? { incomeTypeId: draft.incomeTypeId }
                : {}),
            },
      ],
    },
  };
}

/** Only the fields that differ from the stored booking (`PATCH /bookings/:id`). */
export function buildPatch(
  original: ListedBooking,
  draft: BookingDraft,
  payeeId: string | null,
  unlockReconciled: boolean,
  options: ValidateOptions = {},
): Built<BookingPatch> | Failed {
  draft = expandBookingLines(draft);
  const { errors, abs, splits } = validate(draft, options);
  // Split transfers are created with the booking; an existing one cannot be added or changed.
  if (splits?.some((x) => x.transferAccountId) && !original.splits.some((x) => x.transferId))
    errors.splits = 'Eine Umbuchungs-Zeile gibt es nur beim Erfassen einer neuen Buchung.';
  // The accounts of a transfer leg cannot change; do not complain about them.
  const leg = isTransferBooking(original);
  delete errors.toAccount;
  if (leg) delete errors.account;
  // Taking the contact off an Auslage also takes the Auslagen category off: a normal one is needed.
  if (
    original.splits.length === 1 &&
    original.splits[0]?.contactId &&
    !draft.contactId &&
    !draft.splitOn &&
    !draft.categoryId &&
    draft.kind === 'expense'
  )
    errors.category = 'Kategorie fehlt. Ohne Kontakt braucht die Ausgabe eine eigene Kategorie.';
  if (Object.keys(errors).length > 0 || abs === undefined) return { ok: false, errors };
  const amountCents = leg ? (original.amountCents < 0 ? -abs : abs) : sign(draft.kind, abs);
  const patch: BookingPatch = { ...(draft.repeat ? { repeat: draft.repeat } : {}) };
  const incomeNextMonth =
    draft.kind === 'income' && !leg ? (draft.incomeNextMonth ?? false) : false;
  if (incomeNextMonth !== (original.incomeNextMonth ?? false))
    patch.incomeNextMonth = incomeNextMonth;
  if (draft.date !== original.date) patch.date = draft.date;
  if (amountCents !== original.amountCents) patch.amountCents = amountCents;
  if (!leg && draft.accountId !== original.accountId) patch.accountId = draft.accountId;
  if (!leg && payeeId !== original.payeeId) patch.payeeId = payeeId;
  const memo = draft.memo.trim() || null;
  if (memo !== original.memo) patch.memo = memo;
  if (draft.flag !== (original.flag ?? '')) patch.flag = draft.flag || null;
  if (draft.projectId !== (original.projectId ?? '')) patch.projectId = draft.projectId || null;
  const status = original.status === 'pending' ? 'pending' : 'confirmed';
  if (draft.status !== status) patch.status = draft.status;
  // A single split keeps everything the panel does not edit (memo, contact share, income type):
  // the server stores a missing field as null, and a memo-only change must not touch the split
  // (that would trip the lock of a geprüft booking).
  const single = keepSplit(
    original.splits[0],
    draft.contactId
      ? original.splits[0]?.contactId
        ? (original.splits[0].categoryId ?? null)
        : (options.advanceCategoryId ?? null)
      : draft.categoryId || null,
    amountCents,
    // The income type is edited for an income; a spend keeps whatever the booking carries.
    draft.kind === 'income' ? draft.incomeTypeId || null : undefined,
    draft.contactId || null,
    draft.contactId
      ? draft.purposeCategoryId === undefined
        ? undefined
        : draft.purposeCategoryId || null
      : null,
  );
  const key = (s: SplitInput) =>
    `${s.categoryId ?? ''}|${s.amountCents}|${s.memo ?? ''}|${s.contactId ?? ''}|${s.incomeTypeId ?? ''}|${s.purposeCategoryId ?? ''}`;
  const before = original.splits.map(key);
  const after = (splits ?? [single]).map(key);
  if (before.join(';') !== after.join(';')) {
    if (splits) patch.splits = splits;
    else if (original.splits.length <= 1) patch.splits = [single];
  }
  if (unlockReconciled) patch.unlockReconciled = true;
  return { ok: true, value: patch };
}

/** The split payload for a new category or amount that keeps the split's other fields. */
export function keepSplit(
  split: ListedBooking['splits'][number] | undefined,
  categoryId: string | null,
  amountCents: number,
  /** `undefined` keeps the split's income type, `null` clears it. */
  incomeTypeId?: string | null,
  /** The same for the contact share. */
  contactId?: string | null,
  /** `undefined` keeps the purpose while the category stays, `null` clears it. */
  purposeCategoryId?: string | null,
): SplitInput {
  const incomeType = incomeTypeId === undefined ? (split?.incomeTypeId ?? null) : incomeTypeId;
  const contact = contactId === undefined ? (split?.contactId ?? null) : contactId;
  const purpose =
    purposeCategoryId === undefined
      ? split?.categoryId === categoryId
        ? (split?.purposeCategoryId ?? null)
        : null
      : purposeCategoryId;
  return {
    categoryId,
    amountCents,
    ...(split?.memo ? { memo: split.memo } : {}),
    ...(contact ? { contactId: contact } : {}),
    ...(contact && purpose ? { purposeCategoryId: purpose } : {}),
    ...(incomeType ? { incomeTypeId: incomeType } : {}),
  };
}

/** Does the patch touch what a geprüft booking protects (everything except flag and memo)? */
export const touchesLocked = (patch: BookingPatch): boolean =>
  Object.keys(patch).some((k) => k !== 'flag' && k !== 'memo' && k !== 'unlockReconciled');
