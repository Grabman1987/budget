/**
 * Astra is on when the build says so (VITE_BUDGET_ASTRA=1, production). A full navigation with
 * ?astra=0 returns this device to the previous design, ?astra=1 brings Astra back.
 * An installed app loses sessionStorage on restart, so the choice lives in localStorage. The
 * session value of the earlier preview is ignored: it only ever meant "on".
 */
function astraEnabled() {
  const standard = import.meta.env['VITE_BUDGET_ASTRA'] === '1';
  if (typeof window === 'undefined') return standard;
  const key = 'budget.astra';
  const choice = new URLSearchParams(window.location.search).get('astra');
  if (choice === '0' || choice === '1') {
    try {
      localStorage.setItem(key, choice);
    } catch {
      // Blocked storage: the choice holds until the next full load.
    }
    return choice === '1';
  }
  try {
    const stored = localStorage.getItem(key);
    return stored === null ? standard : stored === '1';
  } catch {
    return standard;
  }
}

export const ASTRA_PREVIEW = astraEnabled();
