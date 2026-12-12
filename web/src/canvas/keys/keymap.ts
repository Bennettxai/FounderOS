import { arrange, cycleFocus, fitAll, nudge, resizeBy, zoomTo100, zoomToSelection } from '../commands';
import type { CanvasEngine } from '../engine';
import { onPlane } from '../model';

/**
 * The keyboard map (C §3.6, C-25; CR53 for Shift 0/1/2). Window keys work
 * when the canvas (not a window's content) has focus. `Cmd` is the Command
 * key on a Mac and Ctrl elsewhere. Keys that belong to the Work page (the
 * conductor composer, search, the Add menu, Focus view, the rail) are
 * handed to it as intents.
 */
export type KeyIntents = {
  /** `/`: focus the conductor composer (A). */
  onComposer?: () => void;
  /** `Cmd K`: search or ask. */
  onSearch?: () => void;
  /** `N`: open the Add window menu. */
  onAddMenu?: () => void;
  /** `Cmd Enter`: Focus view on the selection. */
  onFocusView?: (ids: string[]) => void;
  /** `Cmd 1`..`Cmd 6` in the desktop app, `Alt 1`..`Alt 6` in a browser tab: the rail items. */
  onRail?: (index: number) => void;
  /** `?`: the shortcut sheet. */
  onShortcuts?: () => void;
};

/** One row per binding, for the `?` sheet and the keys spec (one test per row). */
export const KEYMAP: { keys: string[]; label: string }[] = [
  { keys: ['=', '-'], label: 'Zoom in or out a step' },
  { keys: ['Shift 0', 'Shift 1', 'Shift 2'], label: 'Fit all, 100%, zoom to selection' },
  { keys: ['Tab', 'Shift Tab'], label: 'Next or previous window' },
  { keys: ['Enter', 'Esc'], label: "Enter a window's content, leave it, then clear the selection" },
  { keys: ['Arrows', 'Shift Arrows'], label: 'Nudge by the grid, or 4 grid steps' },
  { keys: ['Alt Arrows'], label: 'Resize by the grid from the bottom right' },
  { keys: ['Cmd A', 'Shift click', 'Shift drag'], label: 'Select all, add to the selection, marquee' },
  { keys: ['Cmd G', 'Cmd Shift G', 'Cmd Shift L'], label: 'Group, ungroup, lock' },
  { keys: ['M', 'Delete', 'Cmd Enter'], label: 'Minimize, close (session kept), Focus view' },
  { keys: ['Shift A', 'N'], label: 'Arrange all, add a window' },
  { keys: ['Cmd Z', 'Cmd Shift Z'], label: 'Undo, redo' },
  { keys: ['/', 'Cmd K', '?'], label: 'Talk to the conductor, search or ask, this sheet' },
  { keys: ['Cmd 1 to 6', 'Alt 1 to 6'], label: 'Rail items (Cmd in the desktop app, Alt in a browser tab)' },
];

const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** True inside the desktop app (Electron exposes `window.fos`). */
const inDesktopApp = () => typeof window !== 'undefined' && 'fos' in window;

/**
 * Does the event come from a window's content (or a text field), where the
 * canvas keys don't apply? That includes the frame of the active window
 * (its content has input): a click on content that can't take focus leaves
 * focus on the frame itself, and the content's keys (P's scoped keys, CR75)
 * must still reach it.
 */
export function fromContent(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t || !t.closest) return false;
  if (t.closest('[data-window-content], input, textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"]')) return true;
  if (t.closest('[data-window][data-active]')) return true;
  return false;
}

/** Handle a key on the canvas. Returns true when it was a canvas key (the caller prevents the default). */
export function handleKey(engine: CanvasEngine, e: KeyboardEvent, intents: KeyIntents = {}): boolean {
  const mod = e.metaKey || e.ctrlKey;
  const ui = engine.getUi();
  const sel = engine.selectedIds();
  const grid = engine.settings.grid;

  // Esc: leave the content, then clear the selection. Works from inside content too.
  if (e.key === 'Escape') {
    if (ui.activeId) {
      engine.setActive(false);
      engine.element(ui.activeId)?.focus({ preventScroll: true });
      return true;
    }
    if (ui.selection.size || ui.focusedId) {
      engine.clearSelection();
      engine.stage?.focus({ preventScroll: true });
      return true;
    }
    return false;
  }
  if (fromContent(e)) return false;
  // Under a screen layout (Grid) the camera is held and windows can't be moved: those keys do nothing here.
  const laidOut = engine.hasScreenLayout();

  // Rail keys first: Cmd 1..6 in the desktop app, Alt 1..6 in a browser tab.
  const digit = /^Digit([1-6])$/.exec(e.code);
  if (digit && !e.shiftKey && ((inDesktopApp() && mod && !e.altKey) || (!inDesktopApp() && e.altKey && !mod))) {
    intents.onRail?.(Number(digit[1]) - 1);
    return !!intents.onRail;
  }

  if (laidOut && (ARROWS[e.key] || (e.shiftKey && !mod && /^Digit[012]$/.test(e.code)) || (!mod && !e.altKey && /^[=+_-]$/.test(e.key)) || (e.key === 'A' && e.shiftKey && !mod))) return true;
  if (e.shiftKey && !mod && !e.altKey && (e.code === 'Digit0' || e.code === 'Digit1' || e.code === 'Digit2')) {
    void (e.code === 'Digit0' ? fitAll(engine) : e.code === 'Digit1' ? zoomTo100(engine) : zoomToSelection(engine));
    return true;
  }
  if (!mod && !e.altKey && (e.key === '=' || e.key === '+')) {
    engine.camera.step(1);
    return true;
  }
  if (!mod && !e.altKey && (e.key === '-' || e.key === '_')) {
    engine.camera.step(-1);
    return true;
  }
  if (e.key === 'Tab' && !mod && !e.altKey) {
    return cycleFocus(engine, e.shiftKey ? -1 : 1) !== null;
  }
  if (e.key === 'Enter' && !mod && ui.focusedId) {
    engine.setActive(true);
    // Give the content keyboard focus: its first focusable element, or the content box.
    const el = engine.element(ui.focusedId);
    // Nothing focusable inside: the frame itself (tabIndex -1), which counts as content while the window is active.
    const target = el?.querySelector<HTMLElement>('[data-window-content] :is(button, [href], input, textarea, select, iframe, [tabindex]:not([tabindex="-1"]))') ?? el;
    target?.focus({ preventScroll: true });
    return true;
  }
  if (e.key === 'Enter' && mod) {
    const ids = sel.length ? sel : ui.focusedId ? [ui.focusedId] : [];
    if (ids.length) intents.onFocusView?.(ids);
    return ids.length > 0;
  }
  const arrow = ARROWS[e.key];
  if (arrow && !mod) {
    if (!sel.length) return false;
    if (e.altKey) void resizeBy(engine, arrow[0] * grid, arrow[1] * grid);
    else {
      const step = e.shiftKey ? grid * 4 : grid;
      void nudge(engine, arrow[0] * step, arrow[1] * step);
    }
    return true;
  }
  if (mod && !e.altKey && e.key.toLowerCase() === 'a' && !e.shiftKey) {
    engine.select(
      engine
        .windows()
        .filter(onPlane)
        .map((w) => w.id),
    );
    return true;
  }
  if (mod && !e.altKey && e.key.toLowerCase() === 'g') {
    if (e.shiftKey) {
      const groups = new Set(sel.map((id) => engine.getWindow(id)?.group_id).filter((g): g is string => !!g));
      engine.ungroup([...groups]);
    } else engine.groupWindows(sel);
    return true;
  }
  if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'l') {
    const ws = sel.map((id) => engine.getWindow(id)).filter((w) => !!w);
    const lock = ws.some((w) => !w!.locked);
    void engine.setLocked(sel, lock);
    return true;
  }
  if (mod && !e.altKey && e.key.toLowerCase() === 'z') {
    if (e.shiftKey) engine.redo();
    else engine.undo();
    return true;
  }
  if (mod && !e.altKey && e.key.toLowerCase() === 'k') {
    intents.onSearch?.();
    return !!intents.onSearch;
  }
  if (mod || e.altKey) return false;
  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (!sel.length) return false;
    void engine.setWindowState(sel, 'docked', 'Close');
    return true;
  }
  if (e.key === 'm' || e.key === 'M') {
    if (e.shiftKey || !sel.length) return false;
    void engine.setWindowState(sel, 'minimized', 'Minimize');
    return true;
  }
  if (e.key === 'A' && e.shiftKey) {
    arrange(engine, 'all');
    return true;
  }
  if ((e.key === 'n' || e.key === 'N') && !e.shiftKey) {
    intents.onAddMenu?.();
    return !!intents.onAddMenu;
  }
  if (e.key === '/') {
    intents.onComposer?.();
    return !!intents.onComposer;
  }
  if (e.key === '?') {
    intents.onShortcuts?.();
    return true;
  }
  return false;
}
