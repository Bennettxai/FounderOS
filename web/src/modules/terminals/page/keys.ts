/**
 * The Terminals keys (T-16, T §3.4), only while a terminal has focus:
 * New terminal ⌘T, Split right ⌘D, Split down ⇧⌘D, Close pane ⌘W, focus
 * ⌘[ and ⌘]. Outside a terminal they do nothing here (the app and the
 * browser keep them).
 */
export type TermKeyIntent = 'new' | 'split-right' | 'split-down' | 'close' | 'prev' | 'next';

export function termKeyIntent(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>, terminalFocused: boolean): TermKeyIntent | null {
  if (!terminalFocused) return null;
  const mod = e.metaKey || e.ctrlKey;
  if (!mod || e.altKey) return null;
  const k = e.key.toLowerCase();
  if (k === 't' && !e.shiftKey) return 'new';
  if (k === 'd') return e.shiftKey ? 'split-down' : 'split-right';
  if (k === 'w' && !e.shiftKey) return 'close';
  if (e.key === '[' || e.key === '{') return 'prev';
  if (e.key === ']' || e.key === '}') return 'next';
  return null;
}
