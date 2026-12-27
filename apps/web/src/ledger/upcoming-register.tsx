import {
  addDays,
  nextPayday,
  projectUpcomingRegister,
  registerOrder,
  todayInVienna,
} from '@budget/domain';
import { useAmountPrivacy, useIsPhone } from '@budget/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { registerOccurrencesQuery, type RegisterOccurrence } from '../expected/api';
import { nativeCurrency, shortDay } from './format';
import { accountsQuery, futureBookingsQuery } from './queries';
import { ErrorNote, LoadingNote } from './states';
import type { BookingFilter, ListedBooking } from './types';

/** Re-evaluate the Vienna day while a register remains open across midnight. */
export function useRegisterToday() {
  const [today, setToday] = useState(todayInVienna);
  const qc = useQueryClient();
  useEffect(() => {
    const refresh = () => {
      const next = todayInVienna();
      if (next !== today) {
        setToday(next);
        void qc.invalidateQueries({ queryKey: accountsQuery().queryKey });
      }
    };
    const timer = setInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [today, qc]);
  return today;
}

/** Same period as the account chart's warning and Heute: the next payday plus 30 days. */
export const upcomingHorizon = (today: string) => addDays(nextPayday(today).day, 30);

/** What the booking table needs to show the "Kommend" section inside its own columns. */
export interface UpcomingModel {
  today: string;
  open: boolean;
  toggle: () => void;
  /** Future captures that match the filter. */
  bookings: readonly ListedBooking[];
  /** Every open occurrence of the period that matches the filter, overdue ones included. */
  schedules: readonly RegisterOccurrence[];
  /** Projected native balance after each row, `null` when it cannot be known. */
  balances: ReadonlyMap<string, number | null>;
  count: number;
  /** Today's balance of the shown account(s). */
  balanceLabel: string;
}

export type UpcomingEntry = { date: string; id: string } & (
  | { booking: ListedBooking; schedule?: undefined }
  | { schedule: RegisterOccurrence; booking?: undefined }
);

/** Future captures and planned dates in one list, in the order the balances are projected. */
export function upcomingEntries(
  model: Pick<UpcomingModel, 'bookings' | 'schedules'> & { today?: string },
): UpcomingEntry[] {
  const entries = [
    ...model.bookings.map((b) => ({
      date: b.date,
      id: b.id,
      amountCents: b.amountCents,
      booking: b,
    })),
    ...model.schedules.map((s) => ({
      date: s.dueDate,
      id: s.occurrenceId,
      amountCents: s.accountAmountCents ?? s.amountCents,
      schedule: s,
    })),
  ];
  return entries.sort(registerOrder(model.today ?? ''));
}

/** The collapsed one-line row: `19 kommend · nächste: Miete 01.11.`. */
export function upcomingSummary(count: number, next: UpcomingEntry | undefined): string {
  if (!next) return `${count} kommend`;
  const name = next.schedule?.name ?? next.booking?.payeeName ?? next.booking?.memo ?? 'Buchung';
  return `${count} kommend · nächste: ${name} ${shortDay(next.date)}`;
}

export function useUpcomingRegister(
  filter: BookingFilter,
  today: string,
  variant: 'account' | 'all',
): { model: UpcomingModel | null; notes: ReactNode } {
  useAmountPrivacy();
  const phone = useIsPhone();
  const storageKey = `budget.register.upcoming.${variant}.${filter.accountId ?? 'all'}.${phone ? 'phone' : 'desktop'}`;
  const [remembered, setRemembered] = useState<{ key: string; open: boolean } | null>(null);
  // Account details expose future captures and planned occurrences immediately; a saved choice wins.
  let open = variant === 'account';
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored !== null) open = stored === 'open';
  } catch {
    /* Storage may be disabled. */
  }
  if (remembered?.key === storageKey) open = remembered.open;
  const accounts = useQuery({ ...accountsQuery(), queryKey: [...accountsQuery().queryKey, today] });
  const scope = filter.accountId ? { accountId: filter.accountId } : {};
  const future = useQuery(futureBookingsQuery(scope, today));
  const filtered = useQuery(futureBookingsQuery(filter, today));
  // Only the near future by default (a yearly bonus months ahead is noise); an explicit "bis"
  // filter decides instead. Captured future bookings always show.
  const horizon = filter.to ?? upcomingHorizon(today);
  const schedules = useQuery(
    registerOccurrencesQuery(today, horizon > upcomingHorizon(today) ? horizon : undefined),
  );
  const rows = projectUpcomingRegister(
    future.data ?? [],
    (schedules.data ?? []).map((s) => ({
      ...s,
      id: s.occurrenceId,
      date: s.dueDate,
      // A foreign payment counts with its converted amount, as in the chart.
      ...(s.accountAmountCents != null && s.accountCurrency
        ? { amountCents: s.accountAmountCents, currency: s.accountCurrency }
        : {}),
    })),
    accounts.data?.accounts ?? [],
    today,
  );
  const bookingIds = new Set(filtered.data?.map((b) => b.id));
  const scheduled = (schedules.data ?? []).filter(
    (s) =>
      s.dueDate <= horizon &&
      (!filter.accountId || s.accountId === filter.accountId) &&
      (!filter.categoryId ||
        s.categoryId === filter.categoryId ||
        (filter.categoryId === 'none' && !s.categoryId)) &&
      (!filter.payeeId || s.payeeId === filter.payeeId) &&
      (!filter.from || s.dueDate >= filter.from) &&
      (!filter.to || s.dueDate <= filter.to) &&
      !filter.id &&
      !filter.status &&
      !filter.flag &&
      (!filter.q ||
        [s.name, s.accountName, s.categoryName, s.payeeName]
          .join(' ')
          .toLocaleLowerCase('de-AT')
          .includes(filter.q.toLocaleLowerCase('de-AT'))),
  );
  const scheduleIds = new Set(scheduled.map((s) => s.occurrenceId));
  const visible = rows.filter((r) =>
    r.kind === 'booking' ? bookingIds.has(r.id) : scheduleIds.has(r.id),
  );
  const balances = new Map(rows.map((r) => [r.id, r.balanceAfterCents]));
  const visibleScheduleIds = new Set(visible.filter((r) => r.kind === 'schedule').map((r) => r.id));
  const visibleAccounts = (accounts.data?.accounts ?? []).filter(
    (a) => !filter.accountId || a.id === filter.accountId,
  );
  const currencies = [...new Set(visibleAccounts.map((a) => a.currency))];
  const balanceLabel = currencies
    .map((currency) =>
      nativeCurrency(
        visibleAccounts
          .filter((a) => a.currency === currency)
          .reduce((sum, a) => sum + a.balanceCents, 0),
        currency,
      ),
    )
    .join(' · ');
  const error = future.error ?? filtered.error ?? schedules.error ?? accounts.error;
  const pending =
    future.isPending || filtered.isPending || schedules.isPending || accounts.isPending;
  const refreshing =
    future.isFetching || filtered.isFetching || schedules.isFetching || accounts.isFetching;
  const notes = (
    <>
      {(pending || refreshing) && <LoadingNote what="Kommende Buchungen" />}
      {error && (
        <ErrorNote
          what="Kommende Buchungen"
          error={error}
          onRetry={() => {
            void future.refetch();
            void filtered.refetch();
            void schedules.refetch();
            void accounts.refetch();
          }}
        />
      )}
    </>
  );
  if (pending || error) return { model: null, notes };
  return {
    notes,
    model: {
      today,
      open,
      toggle: () => {
        setRemembered({ key: storageKey, open: !open });
        try {
          localStorage.setItem(storageKey, !open ? 'open' : 'closed');
        } catch {
          /* Optional preference. */
        }
      },
      bookings: filtered.data ?? [],
      schedules: scheduled.filter((s) => visibleScheduleIds.has(s.occurrenceId)),
      balances,
      count: visible.length,
      balanceLabel: balanceLabel || '–',
    },
  };
}
