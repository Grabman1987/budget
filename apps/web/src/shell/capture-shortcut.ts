import { useNavigate } from '@tanstack/react-router';
import { useEffect } from 'react';

/** Controls that take plain keys themselves: text fields, selects, comboboxes and their lists. */
const OWN_KEYS =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), ' +
  '[role="textbox"], [role="searchbox"], [role="combobox"], [role="listbox"]';

/**
 * The one check of every global shortcut that is a plain key (sync finding F27): it never fires
 * while a control that takes keys has the focus or a dialog is open. Chords with Ctrl, Cmd or Alt
 * cannot be typed by accident and keep working there (search, hiding amounts).
 */
export const plainKeyBlocked = (target: EventTarget | null): boolean =>
  (target instanceof Element && target.closest(OWN_KEYS) !== null) ||
  document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') !== null;

/**
 * `N` opens "Buchung erfassen" from anywhere (the panel with `?panel=buchung`), unless the user is
 * typing or another panel is open. Ctrl, Alt and Cmd combinations stay with the browser.
 */
export function useCaptureShortcut(): void {
  const navigate = useNavigate();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'n' || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.defaultPrevented || event.repeat || plainKeyBlocked(event.target)) return;
      event.preventDefault();
      void navigate({
        to: '.',
        search: ((prev: Record<string, unknown>) => ({ ...prev, panel: 'buchung' })) as never,
        state: { panelOpenedInApp: true } as never,
      });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate]);
}
