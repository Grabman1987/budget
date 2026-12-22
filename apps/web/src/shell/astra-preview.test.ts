// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  vi.unstubAllEnvs();
  vi.resetModules();
});

it.each(['0', '1'])('previews Astra for this tab and restores build %s', async (build) => {
  vi.stubEnv('VITE_BUDGET_REDESIGN', build);
  for (const [url, preview] of [
    ['/?astra=01', false],
    ['/?astra=1', true],
    ['/plan/monat', true],
    ['/?astra=0', false],
    ['/', false],
  ] as const) {
    vi.resetModules();
    history.replaceState(null, '', url);
    const { REDESIGN_ENABLED } = await import('./redesign-flag');
    expect(REDESIGN_ENABLED).toBe(preview || build === '1');
    expect((await import('./astra-preview')).ASTRA_PREVIEW).toBe(preview);
  }
});
