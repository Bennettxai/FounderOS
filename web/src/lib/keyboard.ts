import { useEffect, useRef } from 'react';

/**
 * Global keys (SPEC §6.6): `Cmd K` search, `Cmd J` the chat dock. The rail's
 * keys (`Cmd` or `Alt` 1 to 6, C §3.6) are `railDigit` in app/nav.ts; 2.1's
 * bare digits are gone with its sidebar (CR80). `Cmd B` (the rail's icons)
 * belongs to the library sidebar.
 */

/** True while the user is typing, or inside a dialog, menu or list that owns the keys. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false;
  const el = target as HTMLElement;
  if (el.isContentEditable) return true;
  return !!el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"], [role="combobox"]');
}

/** `Cmd`/`Ctrl` + `key` (no Alt or Shift). */
export function isModKey(e: KeyboardEvent, key: string): boolean {
  return (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === key;
}

/** Listen on window for one keydown handler; the latest handler always runs. */
export function useWindowKeydown(handler: (e: KeyboardEvent) => void): void {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    const on = (e: KeyboardEvent) => ref.current(e);
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
}
