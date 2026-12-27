// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** Loads the flags as a full page load of `url` would. */
async function load(url: string) {
  vi.resetModules();
  history.replaceState(null, '', url);
  return {
    astra: (await import('./astra-preview')).ASTRA_PREVIEW,
    redesign: (await import('./redesign-flag')).REDESIGN_ENABLED,
  };
}

it.each([
  ['0', '0'],
  ['0', '1'],
  ['1', '0'],
  ['1', '1'],
])('starts with build astra=%s, redesign=%s and remembers a choice', async (astra, redesign) => {
  vi.stubEnv('VITE_BUDGET_ASTRA', astra);
  vi.stubEnv('VITE_BUDGET_REDESIGN', redesign);
  for (const [url, on] of [
    ['/', astra === '1'],
    ['/?astra=01', astra === '1'],
    ['/?astra=0', false],
    ['/plan/monat', false],
    ['/?astra=1', true],
    ['/plan/monat', true],
  ] as const) {
    // An app restart keeps localStorage only.
    sessionStorage.clear();
    expect(await load(url)).toEqual({ astra: on, redesign: on || redesign === '1' });
  }
});

it('keeps the way back in a tab that still holds the old session opt-in', async () => {
  vi.stubEnv('VITE_BUDGET_ASTRA', '1');
  sessionStorage.setItem('budget.astra', '1');
  expect((await load('/?astra=0')).astra).toBe(false);
  expect((await load('/')).astra).toBe(false);
});

it.each(['0', '1'])(
  'follows the address, then build %s, when storage is blocked',
  async (build) => {
    vi.stubEnv('VITE_BUDGET_ASTRA', build);
    for (const method of ['getItem', 'setItem'] as const)
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new Error('blocked');
      });
    expect((await load('/?astra=0')).astra).toBe(false);
    expect((await load('/?astra=1')).astra).toBe(true);
    expect((await load('/')).astra).toBe(build === '1');
  },
);
