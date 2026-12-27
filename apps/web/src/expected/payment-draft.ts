import {
  addDays,
  dueDates,
  formatDecimal,
  cents as toCents,
  parseAmount,
  shareOf,
} from '@budget/domain';
import type { ListedBooking } from '../ledger/types';
import type {
  AmountSource,
  DateShift,
  ExpectedKind,
  ExpectedPayment,
  PaymentFields,
  Rhythm,
} from './api';

/** Text state of the payment form and its reading into API fields (pure, unit-tested). */

export interface PaymentDraft {
  name: string;
  kind: ExpectedKind;
  accountId: string;
  /** Planned transfer: the own account that receives the money. */
  targetAccountId: string;
  /** Transfer to a credit card: where the amount of the next date comes from. */
  amountSource: AmountSource;
  payeeId: string;
  contactId: string;
  categoryId: string;
  incomeTypeId: string;
  /** Contact share in euros (German amount text; owner 26.11.2026: euro only, no percentages). */
  shareAmount: string;
  tolerance: string;
  windowDays: string;
  rhythm: Rhythm;
  dueDay: string;
  dueMonth: string;
  dateShift: DateShift;
  startDate: string;
  endDate: string;
  /** Weekly rhythm: weeks between two due dates (1-52). */
  intervalWeeks: string;
  intervalMonths: string;
  note: string;
  // First version (creating only).
  amount: string;
  amountMax: string;
  currency: string;
  validFrom: string;
}

export const emptyDraft = (today: string): PaymentDraft => ({
  name: '',
  kind: 'outflow',
  accountId: '',
  targetAccountId: '',
  amountSource: 'fixed',
  payeeId: '',
  contactId: '',
  categoryId: '',
  incomeTypeId: '',
  shareAmount: '',
  tolerance: '',
  windowDays: '3',
  rhythm: 'monthly',
  dueDay: String(Number(today.slice(8, 10))),
  dueMonth: '',
  dateShift: 'none',
  startDate: '',
  endDate: '',
  intervalWeeks: '1',
  intervalMonths: '1',
  note: '',
  amount: '',
  amountMax: '',
  currency: 'EUR',
  validFrom: '',
});

/** Basis points as percent text: 5000 -> `50`, 3333 -> `33,33`. */
export function percentText(bp: number): string {
  const whole = Math.trunc(bp / 100);
  const fraction = String(bp % 100)
    .padStart(2, '0')
    .replace(/0$/, '');
  return bp % 100 === 0 ? String(whole) : `${whole},${fraction}`;
}

/** Euro share of the current version; a legacy percentage is shown as its euro equivalent. */
function shareCentsOf(p: ExpectedPayment): number {
  if (p.contactShareCents) return p.contactShareCents;
  if (p.contactShareBp && p.amountCents !== null)
    return Math.abs(shareOf(p.amountCents, p.contactShareBp));
  return 0;
}

export function draftFromPayment(p: ExpectedPayment): PaymentDraft {
  return {
    name: p.name,
    kind: p.kind,
    accountId: p.accountId ?? '',
    targetAccountId: p.targetAccountId ?? '',
    amountSource: p.amountSource ?? 'fixed',
    payeeId: p.payeeId ?? '',
    contactId: p.contactId ?? '',
    categoryId: p.categoryId ?? '',
    incomeTypeId: p.incomeTypeId ?? '',
    shareAmount: shareCentsOf(p) ? formatDecimal(toCents(shareCentsOf(p))) : '',
    tolerance: p.amountToleranceCents ? formatDecimal(toCents(p.amountToleranceCents)) : '',
    windowDays: String(p.dateWindowDays),
    rhythm: p.rhythm,
    dueDay: String(p.dueDay),
    dueMonth: p.dueMonth === null ? '' : String(p.dueMonth),
    dateShift: p.dateShift,
    startDate: p.startDate ?? '',
    endDate: p.endDate ?? '',
    intervalWeeks: String(p.intervalWeeks ?? 1),
    intervalMonths: String(p.intervalMonths ?? 1),
    note: p.note ?? '',
    amount: '',
    amountMax: '',
    currency: p.version?.currency ?? 'EUR',
    validFrom: '',
  };
}

/** A booking as the template of a new payment ("Als wiederkehrende Zahlung anlegen"). */
export function draftFromBooking(b: ListedBooking, today: string): PaymentDraft {
  const split = b.splits[0];
  const outflow = b.amountCents < 0;
  return {
    ...emptyDraft(today),
    name: (b.payeeName ?? b.memo ?? '').slice(0, 120),
    kind: outflow ? 'outflow' : 'inflow',
    accountId: b.accountId,
    payeeId: b.payeeId ?? '',
    categoryId: outflow ? (split?.categoryId ?? '') : '',
    // An outflow has one only as money passed on: without a category, out of „Zu verteilen“ (F4).
    incomeTypeId: outflow && split?.categoryId ? '' : (split?.incomeTypeId ?? ''),
    dueDay: String(Number(b.date.slice(8, 10))),
    startDate: b.date,
    amount: formatDecimal(toCents(Math.abs(b.amountCents))),
    currency: b.currency,
  };
}

/** Ready-made rhythms for a salary. They only set rhythm, due day and the weekend shift. */
export const DATE_PRESETS = [
  {
    id: 'salary-15',
    label: 'Gehalt: am 15., sonst Banktag davor',
    set: { rhythm: 'monthly', dueDay: '15', dueMonth: '', dateShift: 'before' },
  },
  {
    id: 'last-banking-day',
    label: 'Letzter Banktag des Monats',
    set: { rhythm: 'monthly', dueDay: '31', dueMonth: '', dateShift: 'before' },
  },
] as const satisfies ReadonlyArray<{
  id: string;
  label: string;
  set: Pick<PaymentDraft, 'rhythm' | 'dueDay' | 'dueMonth' | 'dateShift'>;
}>;

export type DatePresetId = (typeof DATE_PRESETS)[number]['id'];

/** The draft with the preset's rhythm, due day and shift. */
export function applyDatePreset(d: PaymentDraft, id: DatePresetId): PaymentDraft {
  const preset = DATE_PRESETS.find((p) => p.id === id);
  return preset ? { ...d, ...preset.set } : d;
}

/** The preset the draft currently matches, or undefined for an own setting. */
export function matchingDatePreset(
  d: Pick<PaymentDraft, 'rhythm' | 'dueDay' | 'dateShift'>,
): DatePresetId | undefined {
  return DATE_PRESETS.find(
    (p) =>
      p.set.rhythm === d.rhythm &&
      p.set.dueDay === d.dueDay.trim() &&
      p.set.dateShift === d.dateShift,
  )?.id;
}

export type DraftField = keyof PaymentDraft;
export type DraftErrors = Partial<Record<DraftField, string>>;

const isDay = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text);

export const needsMonthStart = (d: PaymentDraft) =>
  d.rhythm === 'monthly' && Number(d.intervalMonths) > 1;

export function nextMonthlyDue(d: PaymentDraft, today: string) {
  const dueDay = Number(d.dueDay);
  if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) return '';
  if (
    d.validFrom &&
    (!isDay(d.validFrom) ||
      !Number.isFinite(Date.parse(d.validFrom)) ||
      addDays(d.validFrom, 0) !== d.validFrom)
  )
    return '';
  const from = d.validFrom > today ? d.validFrom : today;
  return (
    dueDates(
      {
        rhythm: 'monthly',
        dueDay,
        dueMonth: null,
        dateShift: d.dateShift,
        startDate: null,
        endDate: d.endDate || null,
      },
      from,
      addDays(from, 62),
    )[0] ?? ''
  );
}

export function changeDraft<K extends DraftField>(
  draft: PaymentDraft,
  key: K,
  value: PaymentDraft[K],
  nextDue: () => string,
): PaymentDraft {
  const next = { ...draft, [key]: value };
  if (key === 'targetAccountId') next.amountSource = 'fixed';
  if (key === 'kind') next.incomeTypeId = '';
  if (key === 'rhythm' && next.rhythm !== 'monthly') next.intervalMonths = '1';
  if (key === 'intervalMonths' && needsMonthStart(next) && !next.startDate)
    next.startDate = nextDue();
  return next;
}

function readCents(text: string): number | undefined {
  if (text.trim() === '') return 0;
  const parsed = parseAmount(text);
  return parsed.ok ? parsed.cents : undefined;
}

export interface ReadResult {
  fields?: PaymentFields;
  version?: {
    amountCents: number;
    amountMaxCents: number | null;
    currency: string;
    validFrom?: string;
  };
  errors: DraftErrors;
}

/** Reads the draft; `errors` is empty when `fields` (and, when creating, `version`) are usable. */
export function readDraft(d: PaymentDraft, creating: boolean, original?: PaymentDraft): ReadResult {
  const errors: DraftErrors = {};
  const name = d.name.replace(/\s+/g, ' ').trim();
  if (!name) errors.name = 'Bitte einen Namen eintragen.';
  const dueDay = Number(d.dueDay);
  if (!/^\d{1,2}$/.test(d.dueDay) || dueDay < 1 || dueDay > 31)
    errors.dueDay = 'Ein Tag von 1 bis 31.';
  let dueMonth: number | null = null;
  if (d.rhythm !== 'monthly' && d.rhythm !== 'weekly') {
    dueMonth = Number(d.dueMonth);
    if (!/^\d{1,2}$/.test(d.dueMonth) || dueMonth < 1 || dueMonth > 12)
      errors.dueMonth = 'Bitte einen Monat wählen.';
  }
  let shareCents: number | null = null;
  if (d.shareAmount.trim() !== '') {
    const amount = parseAmount(d.shareAmount);
    if (!amount.ok || amount.cents <= 0)
      errors.shareAmount = 'Bitte einen Betrag über 0 eintragen.';
    else shareCents = amount.cents;
  }
  if (shareCents && !d.contactId) errors.contactId = 'Für einen Anteil braucht es einen Kontakt.';
  const targetAccountId = d.kind === 'outflow' ? d.targetAccountId || null : null;
  if (targetAccountId && !d.accountId)
    errors.targetAccountId = 'Für eine Umbuchung braucht es auch ein Konto.';
  else if (targetAccountId && targetAccountId === d.accountId)
    errors.targetAccountId = 'Bitte ein anderes Konto wählen.';
  else if (targetAccountId && d.contactId)
    errors.targetAccountId = 'Eine Umbuchung hat keinen Kontakt.';
  const tolerance = readCents(d.tolerance);
  if (tolerance === undefined || tolerance < 0)
    errors.tolerance = 'Das lässt sich nicht als Betrag lesen.';
  const windowDays = Number(d.windowDays);
  if (!/^\d{1,2}$/.test(d.windowDays) || windowDays > 31) errors.windowDays = 'Null bis 31 Tage.';
  const intervalMonths = Number(d.intervalMonths);
  if (
    d.rhythm === 'monthly' &&
    (!/^\d{1,2}$/.test(d.intervalMonths.trim()) || intervalMonths < 1 || intervalMonths > 11)
  )
    errors.intervalMonths = 'Eine Zahl von 1 bis 11.';
  const intervalWeeks = Number(d.intervalWeeks);
  if (
    d.rhythm === 'weekly' &&
    (!/^\d{1,2}$/.test(d.intervalWeeks.trim()) || intervalWeeks < 1 || intervalWeeks > 52)
  )
    errors.intervalWeeks = 'Eine Zahl von 1 bis 52.';
  if ((d.rhythm === 'weekly' || needsMonthStart(d)) && !d.startDate)
    errors.startDate = 'Bitte das erste Fälligkeitsdatum wählen.';
  if (d.startDate && !isDay(d.startDate)) errors.startDate = 'Bitte ein Datum wählen.';
  if (d.endDate && !isDay(d.endDate)) errors.endDate = 'Bitte ein Datum wählen.';
  if (
    d.startDate &&
    d.endDate &&
    d.endDate < d.startDate &&
    (creating || !original || d.startDate !== original.startDate || d.endDate !== original.endDate)
  )
    errors.endDate = 'Das Ende liegt vor dem Start.';

  let version: ReadResult['version'];
  if (creating) {
    const amount = parseAmount(d.amount);
    if (!amount.ok || amount.cents <= 0) errors.amount = 'Bitte einen Betrag über 0 eintragen.';
    const max = d.amountMax.trim() === '' ? null : parseAmount(d.amountMax);
    if (max !== null && (!max.ok || max.cents <= 0))
      errors.amountMax = 'Das lässt sich nicht als Betrag lesen.';
    else if (max?.ok && amount.ok && max.cents < amount.cents)
      errors.amountMax = 'Das Maximum liegt unter dem Betrag.';
    if (d.validFrom && !isDay(d.validFrom)) errors.validFrom = 'Bitte ein Datum wählen.';
    if (!/^[A-Z]{3}$/.test(d.currency)) errors.currency = 'Ein Währungscode wie EUR.';
    if (!errors.amount && !errors.amountMax && amount.ok)
      version = {
        amountCents: Math.abs(amount.cents),
        amountMaxCents: max?.ok ? max.cents : null,
        currency: d.currency,
        ...(d.validFrom ? { validFrom: d.validFrom } : {}),
      };
  }
  if (Object.keys(errors).length > 0) return { errors };
  const inflow = d.kind === 'inflow';
  const fields: PaymentFields = {
    name,
    kind: d.kind,
    accountId: d.accountId || null,
    targetAccountId,
    amountSource: targetAccountId ? d.amountSource : 'fixed',
    payeeId: d.payeeId || null,
    contactId: d.contactId || null,
    categoryId: inflow ? null : d.categoryId || null,
    incomeTypeId: inflow || !d.categoryId ? d.incomeTypeId || null : null,
    contactShareBp: 0,
    contactShareCents: shareCents,
    amountToleranceCents: tolerance ?? 0,
    dateWindowDays: windowDays,
    rhythm: d.rhythm,
    dueDay,
    dueMonth,
    dateShift: d.dateShift,
    startDate: d.startDate || null,
    endDate: d.endDate || null,
    intervalWeeks: d.rhythm === 'weekly' && intervalWeeks > 1 ? intervalWeeks : null,
    intervalMonths: d.rhythm === 'monthly' && intervalMonths > 1 ? intervalMonths : null,
    note: d.note.trim() || null,
  };
  return { fields, ...(version ? { version } : {}), errors };
}

/** The fields of `next` that differ from the stored payment (what a PATCH sends). */
export function changedFields(p: ExpectedPayment, next: PaymentFields): Partial<PaymentFields> {
  const patch: Partial<PaymentFields> = {};
  for (const key of Object.keys(next) as Array<keyof PaymentFields>) {
    if (next[key] !== (p[key] ?? (key === 'amountSource' ? 'fixed' : null)))
      (patch as Record<string, unknown>)[key] = next[key];
  }
  return patch;
}
