/** A full navigation with ?astra=1 opts this tab in, ?astra=0 returns to the build default. */
function preview() {
  if (typeof window === 'undefined') return false;
  const choice = new URLSearchParams(window.location.search).get('astra');
  const key = 'budget.astra';
  try {
    if (choice === '1') sessionStorage.setItem(key, '1');
    if (choice === '0') sessionStorage.removeItem(key);
    return sessionStorage.getItem(key) === '1';
  } catch {
    return choice === '1';
  }
}

export const ASTRA_PREVIEW = preview();
