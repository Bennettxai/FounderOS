/**
 * The shortcuts of src/main/menu.ts, as shown next to the menu items and
 * buttons that do the same thing. tests/term-pane-actions.test.ts holds the
 * two together.
 */
export type ShortcutLabels = { newTab: string; splitRight: string; splitDown: string; closePane: string };

export function shortcutLabels(mac: boolean): ShortcutLabels {
  return mac
    ? { newTab: '⌘T', splitRight: '⌘D', splitDown: '⇧⌘D', closePane: '⌘W' }
    : { newTab: 'Ctrl+T', splitRight: 'Ctrl+Shift+D', splitDown: 'Ctrl+Shift+Alt+D', closePane: 'Ctrl+W' };
}

/**
 * This machine's. The same question api.ts's `isMac` asks, asked here so this
 * file loads without the preload API (a test has none).
 */
export const KEYS: ShortcutLabels = shortcutLabels(typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac'));
