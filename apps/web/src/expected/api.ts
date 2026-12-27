import { addDays, toEurCents, todayInVienna } from '@budget/domain';
import { queryOptions, useQueries } from '@tanstack/react-query';
import { queryString, request } from '../api/http';
import type { WriteResult } from '../ledger/types';

/** Shapes and calls of the expected-payments API (`/api/expected`, docs/api-ledger.md). */

export const EXPECTED_KEY = ['expected'] as const;

export type ExpectedKind = 'outflow' | 'inflow';
export type Rhythm = 'weekly' | 'monthly' | 'quarterly' | 'semiannual' | 'yearly';
export type DateShift = 'none' | 'before' | 'after';
export type OccurrenceStatus = 'expected' | 'received' | 'deviating' | 'missed' | 'skipped';

export interface ExpectedPayment {
  id: string;
  name: string;
  kind: ExpectedKind;
  accountId: string | null;
  targetAccountId?: string | null;
  amountSource?: AmountSource;
  /** The amount should come from a card statement, but none is confirmed. */
  statementMissing?: boolean;
  payeeId: string | null;
  contactId: string | null;
  categoryId: string | null;
  incomeTypeId: string | null;
  contactShareBp: number;
  /** Fixed share in cents instead of `contactShareBp` (then 0 bp). */
  contactShareCents?: number | null;
  amountToleranceCents: number;
  dateWindowDays: number;
  rhythm: Rhythm;
  dueDay: number;
  dueMonth: number | null;
  dateShift: DateShift;
  startDate: string | null;
  endDate: string | null;
  /** Weekly rhythm: every n weeks (null = every week). */
  intervalWeeks: number | null;
  intervalMonths: number | null;
  note: string | null;
  deletedAt: string | null;
  /** The version in force today, else the next one. */
  version: {
    id: string;
    validFrom: string;
    amountCents: number;
    amountMaxCents: number | null;
    currency: string;
  } | null;
  /** Signed amount of that version (outflow negative), in its currency. */
  amountCents: number | null;
  nextDueDate: string | null;
  lifecycle?: {
    pauses: Array<{ fromDate: string; throughDate: string }>;
    endedFrom: string | null;
    endEvidence: 'none' | 'proven' | 'unavailable';
    deletion: 'neverAssigned' | 'everAssigned' | 'unavailable';
    reviewToken: string | null;
  };
  monthlyEquivalentCents: number | null;
  yearlyEquivalentCents: number | null;
}

export interface ExpectedVersion {
  id: string;
  expectedPaymentId: string;
  validFrom: string;
  amountCents: number;
  amountMaxCents: number | null;
  currency: string;
  note: string | null;
}

export interface PaymentDetailRow {
  occurrenceId: string | null;
  dueDate: string;
  source: 'stored' | 'preview';
  status: OccurrenceStatus;
  expectedAmountCents: number;
  currency: string | null;
  booking: { id: string; date: string; amountCents: number; currency: string } | null;
  actualComparableCents: number | null;
  deviationCents: number | null;
  unavailableReason:
    'missing_booking' | 'currency_mismatch' | 'missing_currency' | 'unsafe_difference' | null;
  /** Only for a moved occurrence (#1360): the rule's own date. */
  movedFrom?: string;
  /** The open task under Prüfen that proposes a booking for this date. */
  proposalId?: string;
  bookedUnlinked?: true;
}

export interface PaymentDetail {
  paymentId: string;
  asOf: string;
  history: PaymentDetailRow[];
  sparseHistory: boolean;
  hasEarlierRecorded: boolean;
  future: PaymentDetailRow[];
  hasFurtherFuture: boolean;
}

export interface Occurrence {
  occurrenceId: string;
  paymentId: string;
  name: string;
  kind: ExpectedKind;
  dueDate: string;
  status: OccurrenceStatus;
  /** Signed, in `currency`. */
  amountCents: number;
  currency: string;
  contactShareCents: number;
  accountId: string | null;
  accountName: string | null;
  /** The own account that receives a planned transfer. */
  targetAccountId?: string | null;
  payeeId: string | null;
  payeeName: string | null;
  contactId: string | null;
  contactName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  categoryClass: string | null;
  incomeTypeId: string | null;
  incomeTypeName: string | null;
  bookingId: string | null;
  bookedAmountCents: number | null;
  suggestion: { paymentId: string; fromMonth: string; amountCents: number } | null;
  /** The open task under Prüfen that proposes a booking for this date. */
  proposalId: string | null;
  /** The amount is already booked on the account, only the link is missing. */
  bookedUnlinked: boolean;
}

/** A row still to come on an account; also receipts of transfers and planned events. */
export interface RegisterOccurrence extends Occurrence {
  /** In the account's currency, `null` when a rate is missing. */
  accountAmountCents?: number | null;
  accountCurrency?: string;
  /** Set only for a row that is no planned payment: its planned event, `null` without one. */
  eventId?: string | null;
}

export interface MonthIncomeLine {
  paymentId: string;
  occurrenceId: string;
  name: string;
  incomeTypeId: string | null;
  incomeTypeName: string | null;
  dueDate: string;
  status: OccurrenceStatus;
  expectedCents: number;
  receivedCents: number;
  /** The linked booking, if any. */
  bookingId: string | null;
}

export interface MonthIncome {
  month: string;
  /** Deliberately closed occurrences, excluded from expected totals and forecasts. */
  closedPayments?: Array<MonthIncomeLine & { currency: string }>;
  expectedCents: number;
  receivedCents: number;
  byIncomeType: Array<{
    incomeTypeId: string | null;
    name: string | null;
    expectedCents: number;
    receivedCents: number;
  }>;
  byPayment: MonthIncomeLine[];
}

export type AmountSource = 'fixed' | 'card_balance' | 'statement';

/** Fields of a payment that can be written (no amounts; those live in versions). */
export interface PaymentFields {
  name: string;
  kind: ExpectedKind;
  accountId: string | null;
  /** Planned transfer: the own account that receives the money. */
  targetAccountId: string | null;
  /** Transfer to a credit card: where the amount of the next date comes from. */
  amountSource: AmountSource;
  payeeId: string | null;
  contactId: string | null;
  categoryId: string | null;
  incomeTypeId: string | null;
  contactShareBp: number;
  /** Fixed euro share in cents; null = use the percentage. */
  contactShareCents: number | null;
  amountToleranceCents: number;
  dateWindowDays: number;
  rhythm: Rhythm;
  dueDay: number;
  dueMonth: number | null;
  dateShift: DateShift;
  startDate: string | null;
  endDate: string | null;
  intervalWeeks: number | null;
  intervalMonths: number | null;
  note: string | null;
}

export interface VersionFields {
  amountCents: number;
  amountMaxCents?: number | null;
  currency?: string;
  note?: string | null;
}

const url = (path = '') => `/api/expected${path}`;
const enc = encodeURIComponent;

export const expectedQuery = () =>
  queryOptions({
    queryKey: [...EXPECTED_KEY, 'list'],
    queryFn: () => request<{ payments: ExpectedPayment[] }>('GET', url()).then((r) => r.payments),
  });

/** Up to the next payday plus 30 days; `to` widens that for a later "bis" filter. */
export const registerOccurrencesQuery = (today: string, to?: string) =>
  queryOptions({
    queryKey: [...EXPECTED_KEY, 'register-next', today, ...(to ? [to] : [])],
    queryFn: () =>
      request<{ occurrences: RegisterOccurrence[] }>(
        'GET',
        url('/register-next') + queryString({ to }),
      ).then((r) => r.occurrences),
  });

/** `includeSkipped` also lists the struck (gestrichen) occurrences, so they can be brought back. */
export const occurrencesQuery = (from: string, to: string, includeSkipped = false) =>
  queryOptions({
    queryKey: [...EXPECTED_KEY, 'occurrences', from, to, ...(includeSkipped ? ['skipped'] : [])],
    queryFn: () =>
      request<{ occurrences: Occurrence[] }>(
        'GET',
        url(
          `/occurrences${queryString({ from, to, includeSkipped: includeSkipped ? '1' : undefined })}`,
        ),
      ).then((r) => r.occurrences),
  });

export const versionsQuery = (paymentId: string) =>
  queryOptions({
    queryKey: [...EXPECTED_KEY, 'versions', paymentId],
    queryFn: () =>
      request<{ versions: ExpectedVersion[] }>('GET', url(`/${enc(paymentId)}/versions`)).then(
        (r) => r.versions,
      ),
  });

export const paymentDetailQuery = (paymentId: string, asOf: string) =>
  queryOptions({
    queryKey: [...EXPECTED_KEY, 'detail', paymentId, asOf],
    queryFn: () => request<PaymentDetail>('GET', url(`/${enc(paymentId)}/detail`)),
  });

export const incomeQuery = (month: string) =>
  queryOptions({
    queryKey: [...EXPECTED_KEY, 'income', month],
    queryFn: () => request<MonthIncome>('GET', url(`/income${queryString({ month })}`)),
  });

/** Plans the occurrences and matches bookings (idempotent; the P4 worker does the same). */
export const refreshExpected = () => request<{ groupId: string }>('POST', url('/refresh'), {});

export const createPayment = (
  fields: Partial<PaymentFields>,
  version: VersionFields & { validFrom?: string },
) => request<{ payment: ExpectedPayment } & WriteResult>('POST', url(), { ...fields, ...version });

export const patchPayment = (id: string, patch: Partial<PaymentFields>) =>
  request<WriteResult>('PATCH', url(`/${enc(id)}`), patch);

export const deletePayment = (id: string, reviewToken: string) =>
  request<WriteResult>('DELETE', url(`/${enc(id)}`) + queryString({ reviewToken }));
export const pausePayment = (id: string, throughDate: string, reviewToken: string) =>
  request<WriteResult>('POST', url(`/${enc(id)}/pause`), { throughDate, reviewToken });
export const endPayment = (id: string, fromDate: string, reviewToken: string) =>
  request<WriteResult>('POST', url(`/${enc(id)}/end`), { fromDate, reviewToken });

export const addVersion = (id: string, version: VersionFields & { validFrom: string }) =>
  request<WriteResult>('POST', url(`/${enc(id)}/versions`), version);

export const linkOccurrence = (id: string, bookingId: string) =>
  request<WriteResult>('POST', url(`/occurrences/${enc(id)}/link`), { bookingId });
export const bookOccurrence = (id: string, date: string) =>
  request<{ bookingId: string } & WriteResult>('POST', url(`/occurrences/${enc(id)}/book`), {
    date,
  });
export const unlinkOccurrence = (id: string) =>
  request<WriteResult>('POST', url(`/occurrences/${enc(id)}/unlink`), {});
export const markMissed = (id: string) =>
  request<WriteResult>('POST', url(`/occurrences/${enc(id)}/missed`), {});

/** Strike one occurrence from the plan without touching the rule (also one not stored yet). */
export const skipOccurrence = (paymentId: string, dueDate: string) =>
  request<{ occurrence: { id: string } } & WriteResult>('POST', url(`/${enc(paymentId)}/skip`), {
    dueDate,
  });
/** Move one open occurrence to another day; the rule stays (#1360). */
export const moveOccurrence = (id: string, date: string) =>
  request<WriteResult>('POST', url(`/occurrences/${enc(id)}/move`), { date });
/** Bring a struck occurrence back into the plan. */
export const unskipOccurrence = (id: string) =>
  request<WriteResult>('POST', url(`/occurrences/${enc(id)}/unskip`), {});

/** Latest known rate (EUR per unit, micro) of every foreign currency in `currencies`. */
export function useFxRates(currencies: ReadonlyArray<string>): Record<string, number> {
  const today = todayInVienna();
  const foreign = [...new Set(currencies.filter((c) => c !== 'EUR'))].sort();
  const results = useQueries({
    queries: foreign.map((currency) => ({
      queryKey: ['fx', currency, today],
      queryFn: () =>
        request<{ rates: Array<{ rateMicro: number }> }>(
          'GET',
          `/api/fx${queryString({ currency, from: addDays(today, -30), to: today })}`,
        ),
      staleTime: 600_000,
    })),
  });
  const rates: Record<string, number> = {};
  foreign.forEach((currency, i) => {
    const last = results[i]?.data?.rates.at(-1);
    if (last) rates[currency] = last.rateMicro;
  });
  return rates;
}

/** EUR cents of an amount in `currency`, or null without a rate. */
export function eurOf(
  cents: number,
  currency: string,
  rates: Record<string, number>,
): number | null {
  if (currency === 'EUR') return cents;
  const rate = rates[currency];
  return rate === undefined ? null : toEurCents(cents, rate);
}

export const incomeReceiptCandidatesQuery = (paymentId: string, dueDate: string) =>
  queryOptions({
    queryKey: [...EXPECTED_KEY, 'receipt-candidates', paymentId, dueDate],
    queryFn: () =>
      request<{
        candidates: Array<{
          bookingId: string;
          date: string;
          amountCents: number;
          currency: string;
        }>;
      }>('GET', url(`/${enc(paymentId)}/receipt-candidates${queryString({ dueDate })}`)).then(
        (r) => r.candidates,
      ),
  });

export const acknowledgeIncomeReceipt = (paymentId: string, dueDate: string, bookingId: string) =>
  request<WriteResult>('POST', url(`/${enc(paymentId)}/acknowledge-receipt`), {
    dueDate,
    bookingId,
  });

/** Detected recurring bookings without an expected payment (read-only until accepted). */
export interface RecurringSuggestion {
  id: string;
  name: string;
  kind: ExpectedKind;
  accountId: string;
  payeeId: string | null;
  categoryId: string | null;
  incomeTypeId: string | null;
  rhythm: Rhythm;
  intervalWeeks: number | null;
  intervalMonths: number | null;
  dueDay: number;
  dueMonth: number | null;
  startDate: string | null;
  /** Positive cents. */
  amountCents: number;
  toleranceCents: number;
  currency: string;
  count: number;
  lastDate: string;
}

export const recurringSuggestionsQuery = () =>
  queryOptions({
    queryKey: [...EXPECTED_KEY, 'suggestions'],
    queryFn: () =>
      request<{ suggestions: RecurringSuggestion[] }>('GET', url('/suggestions')).then(
        (r) => r.suggestions,
      ),
  });
export const acceptRecurringSuggestion = (id: string) =>
  request<{ paymentId: string } & WriteResult>('POST', url(`/suggestions/${enc(id)}/accept`), {});
export const dismissRecurringSuggestion = (id: string) =>
  request<WriteResult>('POST', url(`/suggestions/${enc(id)}/dismiss`), {});
