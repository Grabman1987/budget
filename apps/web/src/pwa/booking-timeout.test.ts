// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { request } from '../api/http';
import { withQueueLock } from './queue-store';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(['headers', 'body'])('aborts a booking PATCH stalled at %s', async (stage) => {
  vi.useFakeTimers();
  const stalled = new Promise<never>(() => undefined);
  const response = Response.json({});
  vi.spyOn(response, 'json').mockReturnValue(stalled);
  const fetch = vi.fn<(path: string, init: RequestInit) => Promise<Response>>(() =>
    stage === 'headers' ? stalled : Promise.resolve(response),
  );
  vi.stubGlobal('fetch', fetch);
  const outcome = request(
    'PATCH',
    '/api/bookings/booking-a',
    {},
    {
      'Idempotency-Key': 'synthetic-intent-a',
    },
  ).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(fetch.mock.calls[0]?.[1].signal?.aborted).toBe(true);
  await expect(outcome).resolves.toMatchObject({ status: 0, code: 'booking_timeout' });
});

it('cancels a lock acquisition that outlives its deadline', async () => {
  vi.useFakeTimers();
  const acquire = vi.fn<
    (name: string, options: LockOptions, callback: () => Promise<string>) => Promise<string>
  >(() => new Promise<never>(() => undefined));
  vi.stubGlobal('navigator', { locks: { request: acquire } });
  const work = vi.fn(async () => 'saved');
  const outcome = withQueueLock(work).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(25_000);
  expect(acquire.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  await expect(outcome).resolves.toMatchObject({ message: expect.stringContaining('Zeitlimit') });
  expect(() => acquire.mock.calls[0]?.[2]()).toThrow('Zeitlimit');
  expect(work).not.toHaveBeenCalled();
});

it('does not execute expired work in the page-local lock queue', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('navigator', {});
  let finish!: () => void;
  const running = withQueueLock(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const expired = vi.fn(async () => 'late');
  const outcome = withQueueLock(expired).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(25_000);
  await expect(outcome).resolves.toMatchObject({ code: 'queue_lock_timeout' });
  finish();
  await running;
  await expect(withQueueLock(async () => 'next')).resolves.toBe('next');
  expect(expired).not.toHaveBeenCalled();
});
