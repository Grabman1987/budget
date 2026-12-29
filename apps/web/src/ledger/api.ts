import type { Rhythm } from '../expected/api';
import type {
  AccountPurpose,
  LiquidityHorizon,
  LiquidityLeverId,
  UnitsReason,
} from '@budget/domain';
import { queryString, request } from '../api/http';
import type {
  AccountLimitNote,
  AccountList,
  AccountRow,
  AccountSeriesBatch,
  BookingFilter,
  BookingFlag,
  BookingPage,
  BookingStatus,
  ListedBooking,
  Lookups,
  PayeeRow,
  ReconciliationPreview,
  ReconcileResult,
  SeriesPoint,
  WriteResult,
} from './types';

/** Typed calls of the ledger API. Pages never build URLs themselves. */

const filterParams = (filter: BookingFilter) => ({
  basis: filter.basis,
  ids: filter.id,
  accountId: filter.accountId,
  from: filter.from,
  to: filter.to,
  categoryId: filter.categoryId,
  categoryGroupId: filter.categoryGroupId,
  payeeId: filter.payeeId,
  status: filter.status,
  flag: filter.flag,
  q: filter.q,
  sort: filter.sort,
  direction: filter.direction,
});

export const filteredBookingsCsvUrl = (filter: BookingFilter) =>
  `/api/bookings/csv${queryString(filterParams(filter))}`;

export const fetchAccounts = (asOf?: string) =>
  request<AccountList>('GET', `/api/accounts${queryString({ asOf })}`);

export const fetchSeries = (
  accountId: string,
  from: string,
  to: string,
  previewDays = 0,
  forecast?: { horizon: LiquidityHorizon; levers: ReadonlyArray<LiquidityLeverId> },
) =>
  request<{
    accountId: string;
    currency: string;
    points: SeriesPoint[];
    previewPoints?: SeriesPoint[];
    unavailableCurrencies?: string[];
    /** What the account dips to before its next safe inflow, by its credit line. */
    limitNote?: AccountLimitNote;
    previewCoverage?: {
      partial: boolean;
      variableMonthlyCents: number;
      unassignedEventCount: number;
      unassignedPaymentCount: number;
      endDay: string;
      horizon: LiquidityHorizon;
    };
  }>(
    'GET',
    `/api/accounts/${encodeURIComponent(accountId)}/series${queryString({ from, to, previewDays, horizon: forecast?.horizon, levers: forecast?.levers.join(',') })}`,
  );

/** The series of all live accounts in one call (Konten), keyed by account id. */
export const fetchSeriesBatch = (from: string, to: string, options?: { quality?: true }) =>
  request<AccountSeriesBatch>(
    'GET',
    `/api/accounts/series${queryString({ from, to, ...(options?.quality ? { quality: '1' } : {}) })}`,
  );

export interface AccountInput {
  purpose?: AccountPurpose;
  allocationAssetClassId?: string | null;
  name: string;
  type: string;
  onBudget?: boolean;
  currency?: string;
  openingBalanceCents: number;
  openingDate: string;
  creditLimitCents?: number | null;
  overdraftLimitCents?: number | null;
  interestRateBp?: number | null;
  termEnd?: string | null;
  monthlyFeeCents?: number | null;
  interestKind?: 'fixed' | 'variable' | null;
  installmentCents?: number | null;
  termStart?: string | null;
  originalAmountCents?: number | null;
  /** Rename and retype: the role follows the type on the server when it is not given. */
  role?: string;
  referenceAccountId?: string | null;
}

/** The owner's account order: ids in the new order, one audit group (undoable). */
export const orderAccounts = (ids: string[]) =>
  request<{ accounts: AccountRow[] } & WriteResult>('PATCH', '/api/accounts/order', { ids });

export const createAccount = (input: AccountInput) =>
  request<{ account: AccountRow } & WriteResult>('POST', '/api/accounts', input);

export const patchAccount = (id: string, patch: Partial<AccountInput>) =>
  request<{ account: AccountRow } & WriteResult>(
    'PATCH',
    `/api/accounts/${encodeURIComponent(id)}`,
    patch,
  );

export const closeAccount = (id: string, force = false) =>
  request<{ account: AccountRow } & WriteResult>(
    'POST',
    `/api/accounts/${encodeURIComponent(id)}/close`,
    { force },
  );

export const reopenAccount = (id: string) =>
  request<{ account: AccountRow } & WriteResult>(
    'POST',
    `/api/accounts/${encodeURIComponent(id)}/reopen`,
    {},
  );

export const fetchBookings = (filter: BookingFilter, cursor?: string, limit = 50) =>
  request<BookingPage>(
    'GET',
    `/api/bookings${queryString({ ...filterParams(filter), cursor, limit })}`,
  );

export const fetchLookups = (bookingId?: string) =>
  request<Lookups>('GET', `/api/lookups${queryString({ bookingId })}`);
export const fetchPayees = () => request<{ payees: PayeeRow[] }>('GET', '/api/payees');
export const createPayee = (name: string, defaultCategoryId?: string | null) =>
  request<{ payee: PayeeRow } & WriteResult>('POST', '/api/payees', {
    name,
    ...(defaultCategoryId ? { defaultCategoryId } : {}),
  });
/** A new contact (person), e.g. from "+ Neuer Kontakt…" in the booking dialog. */
export const createContact = (name: string) =>
  request<{ contact: { id: string; name: string } } & WriteResult>('POST', '/api/contacts', {
    name,
  });
export const setPayeeDefaultCategory = (id: string, defaultCategoryId: string | null) =>
  request<{ payee: PayeeRow } & WriteResult>('PATCH', `/api/payees/${encodeURIComponent(id)}`, {
    defaultCategoryId,
  });

export interface SplitInput {
  categoryId: string | null;
  amountCents: number;
  memo?: string | null;
  /** Kept on edits: the server stores a missing field as null. */
  contactId?: string | null;
  /** What an advance ("Auslagen") line was for: an expense category. */
  purposeCategoryId?: string | null;
  offsetContactCredit?: false;
  incomeTypeId?: string | null;
  /** Creating only: this line moves the money to another account (a transfer leg). */
  transferAccountId?: string | null;
}

export type BookingCreate =
  | {
      type: 'booking';
      repeat?: Rhythm;
      incomeNextMonth?: boolean;
      accountId: string;
      date: string;
      amountCents: number;
      payeeId?: string | null;
      payeeName?: string;
      memo?: string | null;
      status?: 'pending' | 'confirmed';
      flag?: BookingFlag | null;
      projectId?: string | null;
      splits: SplitInput[];
    }
  | {
      type: 'transfer';
      fromAccountId: string;
      toAccountId: string;
      date: string;
      amountCents: number;
      categoryId?: string | null;
      memo?: string | null;
      status?: 'pending' | 'confirmed';
      projectId?: string | null;
      bankStatus?: 'pending' | 'confirmed';
    };

export interface BookingPatch {
  repeat?: Rhythm;
  incomeNextMonth?: boolean;
  accountId?: string;
  date?: string;
  amountCents?: number;
  payeeId?: string | null;
  memo?: string | null;
  status?: 'pending' | 'confirmed';
  flag?: BookingFlag | null;
  projectId?: string | null;
  splits?: SplitInput[];
  unlockReconciled?: boolean;
  acceptInReview?: true;
  /** Owner confirmed editing an outlay that a contact repayment allocates (#1108). */
  unlockContactLinked?: boolean;
  unlockLinkedRepayment?: boolean;
}

export type BookingSaveResult = { bookings: ListedBooking[]; savedAt?: string } & WriteResult;

export const readBookingEditProtection = (id: string) =>
  request<{
    reconciled: boolean;
    reconciliationDates: string[];
    settlementDates: string[];
    reconciledRepayment: boolean;
    reviewedOn: string[];
  }>('GET', `/api/bookings/${encodeURIComponent(id)}/edit-protection`);

export const readBookingDelivery = (
  key: string,
  intent:
    | { type: 'create'; input: BookingCreate }
    | { type: 'patch'; bookingId: string; patch: BookingPatch },
) =>
  request<{ result: BookingSaveResult | null }>(
    'POST',
    `/api/bookings/delivery/${encodeURIComponent(key)}`,
    intent,
    { 'Idempotency-Key': key },
  );

export const createBooking = (input: BookingCreate, key?: string) =>
  request<BookingSaveResult>(
    'POST',
    '/api/bookings',
    input,
    key ? { 'Idempotency-Key': key } : undefined,
  );

export const patchBooking = (id: string, patch: BookingPatch, key?: string) =>
  request<BookingSaveResult>(
    'PATCH',
    `/api/bookings/${encodeURIComponent(id)}`,
    patch,
    key ? { 'Idempotency-Key': key } : undefined,
  );

export const deleteBooking = (
  id: string,
  unlock = false,
  previewRevision?: string,
  unlockLinked = false,
  unlockLinkedRepayment?: boolean,
) => {
  const query = new URLSearchParams();
  if (unlock) query.set('unlock', '1');
  if (unlockLinked) query.set('unlockLinked', '1');
  if (unlockLinkedRepayment !== undefined)
    query.set('unlockLinkedRepayment', unlockLinkedRepayment ? '1' : '0');
  if (previewRevision) query.set('previewRevision', previewRevision);
  return request<WriteResult>(
    'DELETE',
    `/api/bookings/${encodeURIComponent(id)}${query.size ? `?${query}` : ''}`,
  );
};
/** Why the server left a booking out of a bulk action. */
export type BulkSkipReason =
  | 'not_found'
  | 'reconciled_locked'
  | 'split'
  | 'transfer'
  | 'transfer_pair'
  | 'invalid'
  | 'unchanged'
  | 'linked_transfer'
  | 'linked_contact'
  | 'linked_expected'
  | 'linked_trade'
  | 'linked_payroll'
  | 'linked_statement'
  | 'linked_document'
  | 'linked_bank';
export interface BulkSelectionItem {
  id: string;
  date: string;
  description: string;
  accountId: string;
  accountName: string;
  amountCents: number | null;
  currency: string;
  projectId: string | null;
  reason: BulkSkipReason | null;
}
export interface BulkSelection {
  selectedCount: number;
  items: BulkSelectionItem[];
  missingIds: string[];
  totals: {
    currency: string;
    count: number;
    cents: number | null;
    unavailable: 'unsafe_total' | null;
  }[];
}
export const readBulkSelection = (ids: string[]) =>
  request<BulkSelection>('POST', '/api/bookings/selection', { ids });

export interface BookingDeletePreview {
  ids: string[];
  affectedIds: string[];
  affectedTotals: BulkSelection['totals'];
  selection: BulkSelection;
  eligibleIds: string[];
  eligibleTotals: BulkSelection['totals'];
  skipped: { id: string; reason: BulkSkipReason; booking?: BulkSelectionItem }[];
  revision: string;
}
export const readDeletePreview = (ids: string[]) =>
  request<BookingDeletePreview>('POST', '/api/bookings/delete-preview', { ids });
export interface BulkResult extends WriteResult {
  changed: string[];
  skipped: { id: string; reason: BulkSkipReason; message: string; booking?: BulkSelectionItem }[];
  /** Transfers with both legs in the selection (one Umbuchung each). */
  transferPairs: number;
}

export interface BookingNotePreview {
  ids: string[];
  memo: string | null;
  selection: BulkSelection;
  changed: string[];
  unchanged: string[];
  skipped: BulkResult['skipped'];
  revision: string;
}
export const readNotePreview = (ids: string[], memo: string | null) =>
  request<BookingNotePreview>('POST', '/api/bookings/note-preview', { ids, memo });

export interface BookingFieldPreview {
  ids: string[];
  selection: BulkSelection;
  changed: string[];
  unchanged: string[];
  skipped: BulkResult['skipped'];
  /** Cents moving out of (negative) and into (positive) a month; only for date changes. */
  monthShifts: { month: string; currency: string; deltaCents: number }[];
  revision: string;
}
export const readDatePreview = (ids: string[], date: string) =>
  request<BookingFieldPreview>('POST', '/api/bookings/date-preview', { ids, date });
export const readPayeePreview = (ids: string[], payeeId: string | null) =>
  request<BookingFieldPreview>('POST', '/api/bookings/payee-preview', { ids, payeeId });

export const bulkUpdateBookings = (
  ids: string[],
  set: {
    memo?: string | null;
    date?: string;
    payeeId?: string | null;
    categoryId?: string | null;
    flag?: BookingFlag | null;
    status?: 'pending' | 'confirmed';
    projectId?: string | null;
  },
  previewRevision?: string,
) =>
  request<BulkResult>('POST', '/api/bookings/bulk', {
    action: 'update',
    ids,
    set,
    previewRevision,
  });

export const bulkDeleteBookings = (ids: string[], previewRevision: string) =>
  request<BulkResult>('POST', '/api/bookings/bulk', { action: 'delete', ids, previewRevision });

export const undoGroup = (groupId: string) =>
  request<WriteResult>('POST', '/api/undo', { groupId });

export type { BookingStatus };

export const previewReconciliation = (
  accountId: string,
  input: { date: string; statementBalanceCents?: number },
) =>
  request<{ preview: ReconciliationPreview }>(
    'POST',
    `/api/accounts/${encodeURIComponent(accountId)}/reconciliation/preview`,
    input,
  ).then((r) => r.preview);

export interface ReconcileRequest {
  note?: string;
  date: string;
  statementBalanceCents: number;
  removeBookingIds?: string[];
  confirmBookingIds?: string[];
  adjust?: boolean;
  /** The Ausgleich shown to the owner; the server refuses when it would book another amount. */
  expectedAdjustmentCents?: number;
  /** Separate confirmation of a large difference. */
  confirmLargeDifference?: boolean;
  adjustDate?: string;
  categoryId?: string;
  /** Allow the adjustment inside an already checked period. */
  unlockReconciled?: boolean;
}

export interface ReconcileOverview {
  date: string;
  accounts: {
    accountId: string;
    bookedBalanceCents: number;
    pendingIds: string[];
    pendingCents: number;
    /** Bookings up to the day that no check has locked yet. */
    openCount: number;
  }[];
}

/** The app side of "Alle Konten abgleichen" for every open account with a closing balance. */
export const fetchReconcileOverview = () =>
  request<ReconcileOverview>('GET', '/api/accounts/reconciliation');

/** Checks every listed account or, on any refusal, none; one undo. */
export const reconcileAccounts = (input: {
  date: string;
  accounts: { accountId: string; statementBalanceCents: number; confirmBookingIds: string[] }[];
}) =>
  request<{ groupId: string; accountCount: number; reconciledCount: number }>(
    'POST',
    '/api/accounts/reconciliation',
    input,
  );

/** "Werte aktualisieren": several manual values of one day, all or none; `previous…` is on screen. */
export const saveValuations = (input: {
  date: string;
  values: {
    accountId: string;
    valueCents: number;
    previousValueCents: number;
    previousDate: string | null;
  }[];
}) => request<{ groupId: string; count: number }>('PUT', '/api/accounts/valuations', input);

/** Check of a depot with a settlement account by quantity (1e-8 units). */
export const reconcileUnits = (
  accountId: string,
  input: {
    date: string;
    units: {
      securityId: string;
      unitsE8: number;
      /** Books the difference first; `appUnitsE8` is the quantity on screen. */
      adjust?: { reason: UnitsReason; appUnitsE8: number };
    }[];
  },
) =>
  request<{ result: ReconcileResult; account: AccountRow }>(
    'POST',
    `/api/accounts/${encodeURIComponent(accountId)}/reconciliation/units`,
    input,
  );

export const reconcileAccount = (accountId: string, input: ReconcileRequest) =>
  request<{ result: ReconcileResult; account: AccountRow }>(
    'POST',
    `/api/accounts/${encodeURIComponent(accountId)}/reconciliation`,
    input,
  );
