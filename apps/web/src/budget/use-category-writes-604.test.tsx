// @vitest-environment jsdom
import { ToastProvider } from '@budget/ui';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it } from 'vitest';
import { useBudgetWrite } from './use-category-writes';

// #604 flake: a write while a list is still on its first load must not keep the pre-write answer.
it('reads again when the write lands during the first load of an affected query', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let release: (value: string[]) => void = () => {};
  const answers = [
    new Promise<string[]>((resolve) => {
      release = resolve;
    }),
    Promise.resolve(['new goal']),
  ];
  let calls = 0;
  const observer = new QueryObserver(client, {
    queryKey: ['ledger', 'goals-progress-report', '2026-10'],
    queryFn: () => answers[calls++]!,
  });
  const unsubscribe = observer.subscribe(() => {});
  expect(calls).toBe(1);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
  const { result } = renderHook(() => useBudgetWrite(), { wrapper });
  setTimeout(() => release([]), 20);
  await result.current(
    async () => ({ groupId: 'g1' }),
    () => 'angelegt',
  );
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(calls).toBe(2);
  expect(client.getQueryData(['ledger', 'goals-progress-report', '2026-10'])).toEqual(['new goal']);
  unsubscribe();
});
