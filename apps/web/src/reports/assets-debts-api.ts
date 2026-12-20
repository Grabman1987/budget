import type { AssetsDebtsBridge, AssetsDebtsBridgeRow } from '@budget/db';
import type { AssetsDebtsHistory as AssetsDebtsHistoryData } from '@budget/db';
import type { Period, BridgeKey } from '@budget/domain';
import { queryOptions } from '@tanstack/react-query';
import { request } from '../api/http';
import type { WithValuationNotes } from '../ledger/valuation-hint';
import { WEALTH_KEY } from '../wealth/api';

export type AssetsDebtsHistory = AssetsDebtsHistoryData & WithValuationNotes;

/** Under the wealth key: every booking or market write refreshes the report as well. */
export const assetsDebtsHistoryQuery = (period: Period) =>
  queryOptions({
    queryKey: [...WEALTH_KEY, 'assets-debts', period],
    retry: false,
    queryFn: () => request<AssetsDebtsHistory>('GET', `/api/assets-debts-history?period=${period}`),
  });

export const assetsDebtsBridgeQuery = (period: Period) =>
  queryOptions({
    queryKey: [...WEALTH_KEY, 'assets-debts-bridge', period],
    retry: false,
    queryFn: () =>
      request<AssetsDebtsBridge | null>('GET', `/api/assets-debts-history/bridge?period=${period}`),
  });

export const assetsDebtsBridgeRowQuery = (period: Period, row: BridgeKey) =>
  queryOptions({
    queryKey: [...WEALTH_KEY, 'assets-debts-bridge', period, row],
    retry: false,
    queryFn: () =>
      request<AssetsDebtsBridgeRow | null>(
        'GET',
        `/api/assets-debts-history/bridge?period=${period}&row=${row}`,
      ),
  });
