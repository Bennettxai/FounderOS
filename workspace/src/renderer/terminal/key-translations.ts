// Adapted from Paradev apps/desktop/src/renderer/lib/terminal/
// line-edit-translations.ts, clipboard-shortcuts.ts and
// terminal-key-event-handler.ts (MIT, Copyright (c) 2025-2026 Superset Inc.,
// see THIRD_PARTY_NOTICES.md). Changed: one pure decision function over a
// plain key object; no kitty-keyboard app-owned-selection case, no hotkey
// registry (the app menu owns Cmd chords here).

export type KeyLike = {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
};

export type KeyDecision =
  /** Write these bytes to the PTY and swallow the key. */
  | { action: 'send'; data: string }
  /** Let the app have it (menu accelerators, copy/paste); xterm ignores it. */
  | { action: 'bubble' }
  | { action: 'select-all' }
  /** Normal typing: xterm encodes it. */
  | { action: 'xterm' };

/** True when `mod` is the only non-shift modifier held. */
function onlyMod(e: KeyLike, mod: 'meta' | 'alt' | 'ctrl'): boolean {
  return e.metaKey === (mod === 'meta') && e.altKey === (mod === 'alt') && e.ctrlKey === (mod === 'ctrl') && !e.shiftKey;
}

function onlyShift(e: KeyLike): boolean {
  return e.shiftKey && !e.metaKey && !e.altKey && !e.ctrlKey;
}

/**
 * Mac Cmd/Option arrow and backspace chords as the bytes shells expect.
 * Only stable named keys are matched by `key`; printable keys go by `code`.
 */
function translateLineEditChord(e: KeyLike, isMac: boolean): string | null {
  // Shift+Enter and Cmd+Enter send ESC+CR, the newline Claude Code and Codex
  // read as "insert newline" in their prompt boxes.
  if (e.key === 'Enter' && onlyShift(e)) return '\x1b\r';
  if (isMac && onlyMod(e, 'meta')) {
    if (e.key === 'Backspace') return '\x15';
    if (e.key === 'ArrowLeft') return '\x01';
    if (e.key === 'ArrowRight') return '\x05';
    if (e.key === 'Enter') return '\x1b\r';
  }
  if (isMac && onlyMod(e, 'alt')) {
    if (e.key === 'ArrowLeft') return '\x1bb';
    if (e.key === 'ArrowRight') return '\x1bf';
  }
  if (!isMac && onlyMod(e, 'ctrl')) {
    if (e.key === 'ArrowLeft') return '\x1bb';
    if (e.key === 'ArrowRight') return '\x1bf';
  }
  return null;
}

export function decideTerminalKey(e: KeyLike, opts: { isMac: boolean; hasSelection: boolean }): KeyDecision {
  const data = translateLineEditChord(e, opts.isMac);
  if (data !== null) return { action: 'send', data };

  if (opts.isMac) {
    if (e.code === 'KeyA' && onlyMod(e, 'meta')) return { action: 'select-all' };
    // Ghostty's rule: on macOS, Cmd chords never encode text. They belong to
    // the menu (Cmd+1/2/3, Cmd+T, Cmd+W) and the clipboard (Cmd+C, Cmd+V).
    return e.metaKey ? { action: 'bubble' } : { action: 'xterm' };
  }

  const ctrlShift = e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey;
  if (ctrlShift && (e.code === 'KeyC' || e.code === 'KeyV')) return { action: 'bubble' };
  if (e.code === 'Insert' && onlyShift(e)) return { action: 'bubble' };
  // Ctrl+C copies only when there is a selection; otherwise it is SIGINT.
  if (e.code === 'KeyC' && onlyMod(e, 'ctrl') && opts.hasSelection) return { action: 'bubble' };
  return { action: 'xterm' };
}
