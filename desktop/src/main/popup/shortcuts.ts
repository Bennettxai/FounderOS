// Global shortcuts (W02-23). Pure, so shortcuts.test.ts runs without Electron.
//
// A global shortcut takes a key away from every app on the Mac, so FounderOS
// takes exactly one: Quick Chat on Cmd+Shift+Space, which macOS doesn't use,
// and only while it is on. Upstream's Cmd+Space (Spotlight), Cmd+D (voice)
// and Option+Space are never registered, whatever an older version stored.

export const QUICK_CHAT_ACCELERATOR = "CommandOrControl+Shift+Space";

// Never registered, by any path (the test checks these).
export const NEVER_GLOBAL = ["CommandOrControl+Space", "CommandOrControl+D", "Alt+Space"] as const;

export interface ShortcutSettings {
  quickChatEnabled: boolean;
}

// The stored settings (electron-store "shortcuts"). Quick Chat is on unless
// it was turned off; upstream's `shortcuts` accelerators are ignored.
export function readShortcutSettings(stored: unknown): ShortcutSettings {
  const value = stored && typeof stored === "object" ? (stored as Record<string, unknown>).quickChatEnabled : undefined;
  return { quickChatEnabled: value !== false };
}

export function globalShortcutsToRegister(stored: unknown, env: NodeJS.ProcessEnv): string[] {
  // FOUNDEROS_NO_GLOBAL_SHORTCUTS=1: automated runs leave the keyboard alone.
  if (env.FOUNDEROS_NO_GLOBAL_SHORTCUTS === "1") return [];
  return readShortcutSettings(stored).quickChatEnabled ? [QUICK_CHAT_ACCELERATOR] : [];
}
