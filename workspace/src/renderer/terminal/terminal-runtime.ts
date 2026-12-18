/**
 * The live half of a terminal pane: one xterm.js and one node-pty session per
 * pane id, kept HERE and not in a React component.
 *
 * Paradev's pane engine mounts and unmounts pane components freely: a tab
 * that is not on show is unmounted, a pane dragged to another tab is mounted
 * again somewhere else, and switching workspace swaps the whole tree. None of
 * that may end a terminal. So xterm is opened once into a wrapper element of
 * its own; the pane component only lends that wrapper a place on screen
 * (`attachTerminal`) and gives it back (`detachTerminal`), which parks it off
 * screen with its size untouched. The session ends in exactly one place,
 * `disposeTerminal`, which workspace-stores.ts calls when the pane has left
 * every store: closing a pane kills its process group, closing a tab kills
 * every pane in it, and nothing else kills anything.
 *
 * Sizing: a terminal is fitted only while its host is on screen. A hidden
 * host (another app tab is open) measures 0 and a parked wrapper is not
 * measured at all, so a terminal out of sight keeps the size it had. A split
 * or a divider drag refits; when that changes the grid, the session is
 * resized, never restarted. The session itself starts at the first fit, so
 * the shell starts at the right width.
 *
 * The parked wrapper, the attach/detach split and the fit handling follow
 * Paradev's terminal runtime (apps/desktop/src/renderer/lib/terminal/
 * terminal-runtime.ts, terminal-parking.ts and terminal-addons.ts, MIT, see
 * THIRD_PARTY_NOTICES.md), much reduced: no WebGL, no search, no persistence
 * across restarts.
 */
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import type { PtyCreate } from '../../shared/ipc-schemas';
import { founderos, isMac, ptyBus } from '../api';
import { appearance } from '../shell/appearance';
import { captureScreen } from '../space/terminal-screen';
import { decideTerminalKey } from './key-translations';
import { mediaAtPrompt, mediaInput } from './media';
import { createPaneSignals } from './pane-signals';
import { MAX_FONT, MIN_FONT, TERMINAL_OPTIONS, terminalDisplay, terminalTheme } from './theme';

export type TerminalSpec = Pick<PtyCreate, 'preset' | 'cwd' | 'attach' | 'machineKey'>;

type Runtime = {
  paneId: string;
  spec: TerminalSpec;
  term: Terminal;
  fit: FitAddon;
  /** xterm lives in here; it moves between a pane's host and the parking lot. */
  wrapper: HTMLDivElement;
  host: HTMLElement | null;
  /** xterm has been opened into the wrapper (on the pane's first mount). */
  opened: boolean;
  observer: ResizeObserver | null;
  frame: number;
  /** Frames spent waiting for xterm to measure its font before the first fit. */
  waited: number;
  /** The session was asked for (it may not have answered yet). */
  started: boolean;
  sessionId: string | null;
  sent?: { cols: number; rows: number };
  disposed: boolean;
  cleanup: Array<() => void>;
};

const runtimes = new Map<string, Runtime>();

/** Titles and ended flags of the terminals, for the tab bar. */
export const terminalSignals = createPaneSignals();

const PARKING_ID = 'terminal-parking';

/**
 * Where a terminal's wrapper waits while no pane shows it. It stays in the
 * document, so xterm keeps its state; `inert` keeps its hidden textarea from
 * taking keys meant for the pane on show.
 */
function parkingLot(): HTMLElement {
  const existing = document.getElementById(PARKING_ID);
  if (existing) return existing;
  const el = document.createElement('div');
  el.id = PARKING_ID;
  el.setAttribute('inert', '');
  el.setAttribute('aria-hidden', 'true');
  Object.assign(el.style, {
    position: 'fixed',
    left: '-9999px',
    top: '-9999px',
    width: '100vw',
    height: '100vh',
    overflow: 'hidden',
    pointerEvents: 'none',
    contentVisibility: 'hidden',
  });
  document.body.appendChild(el);
  return el;
}

const onScreen = (host: HTMLElement | null): host is HTMLElement => !!host && host.clientWidth > 0 && host.clientHeight > 0;

const localMirror = (spec: TerminalSpec) => spec.attach && !spec.attach.hostId;

function ptyGrid(rt: Runtime) {
  const { cols, rows } = rt.term;
  if (!localMirror(rt.spec) || (!document.hidden && document.hasFocus() && onScreen(rt.host))) {
    return { cols: Math.max(2, cols), rows: Math.max(1, rows) };
  }
  // Paradev takes the smallest connected grid. Its CLI has no hidden flag,
  // so give the bridge room for a full display without stretching xterm.
  const { availWidth, availHeight } = window.screen;
  return {
    cols: Math.min(1000, Math.max(cols, Math.ceil(availWidth / (MIN_FONT * .6)))),
    rows: Math.min(500, Math.max(rows, Math.ceil(availHeight / MIN_FONT))),
  };
}

function syncGrid(rt: Runtime) {
  if (!rt.sessionId || rt.disposed) return;
  const grid = ptyGrid(rt);
  if (grid.cols === rt.sent?.cols && grid.rows === rt.sent.rows) return;
  rt.sent = grid;
  founderos.pty.resize(rt.sessionId, grid.cols, grid.rows);
}

/** How long to wait for xterm's font measurement before starting at its default size: about two seconds. */
const MAX_FRAMES_UNMEASURED = 120;

function create(paneId: string, spec: TerminalSpec): Runtime {
  const display = terminalDisplay.getState();
  const wrapper = document.createElement('div');
  wrapper.className = 'term-host';
  wrapper.dataset.terminalFont = String(display.fontSize);
  Object.assign(wrapper.style, { width: '100%', height: '100%' });

  const { shade, transparency, color, photo } = appearance.getState();
  const term = new Terminal({ ...TERMINAL_OPTIONS, ...display, theme: terminalTheme(shade, transparency, color ?? photo?.color) });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(
    new WebLinksAddon((event, uri) => {
      event.preventDefault();
      void founderos.openExternal(uri);
    }),
  );

  const rt: Runtime = {
    paneId,
    spec,
    term,
    fit,
    wrapper,
    host: null,
    opened: false,
    observer: null,
    frame: 0,
    waited: 0,
    started: false,
    sessionId: null,
    disposed: false,
    cleanup: [],
  };

  term.attachCustomKeyEventHandler((ev) => {
    const d = decideTerminalKey(ev, { isMac, hasSelection: term.hasSelection() });
    if (d.action === 'xterm') return true;
    if (ev.type === 'keydown') {
      if (d.action === 'send') {
        if (rt.sessionId) founderos.pty.write(rt.sessionId, d.data);
        ev.preventDefault();
      } else if (d.action === 'select-all') {
        term.selectAll();
        ev.preventDefault();
      }
    }
    // 'bubble' falls through: the app menu handles copy, paste and tab keys.
    return false;
  });

  const subs = [
    term.onData((data) => {
      if (rt.sessionId) founderos.pty.write(rt.sessionId, data);
    }),
    term.onResize(() => syncGrid(rt)),
    term.onTitleChange((title) => terminalSignals.setTitle(paneId, title)),
  ];
  rt.cleanup.push(() => {
    for (const s of subs) s.dispose();
  });
  if (localMirror(spec)) {
    const sync = () => syncGrid(rt);
    window.addEventListener('blur', sync);
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    rt.cleanup.push(() => {
      window.removeEventListener('blur', sync);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    });
  }
  rt.cleanup.push(terminalDisplay.subscribe((next, before) => {
    if (next.fontSize !== before.fontSize) resizeFont(rt, next.fontSize);
    if (next.cursorStyle !== before.cursorStyle) term.options.cursorStyle = next.cursorStyle;
    if (next.cursorBlink !== before.cursorBlink) term.options.cursorBlink = next.cursorBlink;
  }));
  rt.cleanup.push(appearance.subscribe(({ shade, transparency, color, photo }) => {
    term.options.theme = terminalTheme(shade, transparency, color ?? photo?.color);
  }));

  runtimes.set(paneId, rt);
  return rt;
}

/** Start the pane's session, once, at the size the terminal has now. */
function start(rt: Runtime): void {
  if (rt.started || rt.disposed) return;
  rt.started = true;
  const { term } = rt;
  rt.sent = ptyGrid(rt);
  void founderos.pty.create({ ...rt.spec, ...rt.sent }).then(
    (r) => {
      if (rt.disposed) {
        // The pane closed while its session was starting.
        if (r.ok) {
          ptyBus().discard(r.session.id);
          void founderos.pty.kill(r.session.id);
        }
        return;
      }
      if (!r.ok) {
        term.write(`\r\n\x1b[31mCould not start the terminal: ${r.error}\x1b[0m\r\n`);
        terminalSignals.setEnded(rt.paneId, true);
        return;
      }
      const id = r.session.id;
      rt.sessionId = id;
      rt.wrapper.dataset.sessionId = id;
      rt.cleanup.push(
        ptyBus().attach(id, {
          data: (data) => term.write(data),
          exit: (info) => {
            const how = info.exitCode !== null ? ` with code ${info.exitCode}` : '';
            term.write(rt.spec.attach ? '\r\n[Paradev disconnected]\r\n' : `\r\n\x1b[2m[process exited${how}; close this pane or open a new one]\x1b[0m\r\n`);
            terminalSignals.setEnded(rt.paneId, true);
          },
        }),
      );
      // The pane may have been resized while the session was starting.
      syncGrid(rt);
    },
    (err: unknown) => {
      if (rt.disposed) return;
      term.write(`\r\n\x1b[31mCould not start the terminal: ${String(err)}\x1b[0m\r\n`);
      terminalSignals.setEnded(rt.paneId, true);
    },
  );
}

/**
 * Fit to the host if it is on screen; the first fit starts the session.
 * xterm cannot say how many columns fit until it has measured its font, which
 * it does when it first becomes visible; until then this asks again each
 * frame, so the session starts at the pane's real width.
 */
function fitNow(rt: Runtime): void {
  if (rt.disposed || !rt.opened) return;
  if (!onScreen(rt.host) || rt.wrapper.parentElement !== rt.host) return syncGrid(rt);
  let measured = false;
  try {
    const size = rt.fit.proposeDimensions();
    measured = !!size && Number.isFinite(size.cols) && Number.isFinite(size.rows);
    if (measured) {
      // A terminal following its output keeps following it at the new size.
      const buffer = rt.term.buffer.active;
      const atBottom = buffer.viewportY >= buffer.baseY;
      rt.fit.fit();
      if (atBottom) rt.term.scrollToBottom();
    }
  } catch {
    measured = false;
  }
  if (!measured && !rt.started && rt.waited < MAX_FRAMES_UNMEASURED) {
    rt.waited += 1;
    scheduleFit(rt);
    return;
  }
  if (rt.started) syncGrid(rt);
  else start(rt);
}

/** One fit per frame, whoever asks. */
function scheduleFit(rt: Runtime): void {
  cancelAnimationFrame(rt.frame);
  rt.frame = requestAnimationFrame(() => fitNow(rt));
}

/**
 * Show the pane's terminal in `host`, making the terminal on the pane's first
 * mount. Mounting the same pane again (after a tab switch, a move, a
 * workspace switch) finds the terminal it had.
 */
export function attachTerminal(paneId: string, spec: TerminalSpec, host: HTMLElement): void {
  const rt = runtimes.get(paneId) ?? create(paneId, spec);
  if (rt.disposed) return;
  if (rt.host === host && rt.wrapper.parentElement === host && rt.observer) return;
  rt.observer?.disconnect();
  rt.host = host;
  host.appendChild(rt.wrapper);
  if (!rt.opened) {
    // Opened in place, on screen, so xterm can measure its font at once.
    rt.term.open(rt.wrapper);
    rt.opened = true;
  } else {
    // Back from the parking lot: repaint what was written while it was away.
    rt.term.refresh(0, Math.max(0, rt.term.rows - 1));
  }
  // Fit now when we can, so the first frame is already the right size.
  fitNow(rt);
  rt.observer = new ResizeObserver(() => scheduleFit(rt));
  rt.observer.observe(host);
}

/** The pane's component is leaving `host`: park the terminal, running, at the size it has. */
export function detachTerminal(paneId: string, host: HTMLElement): void {
  const rt = runtimes.get(paneId);
  // Already shown somewhere else (the pane moved): that mount owns it now.
  if (!rt || rt.disposed || rt.host !== host) return;
  cancelAnimationFrame(rt.frame);
  rt.observer?.disconnect();
  rt.observer = null;
  rt.host = null;
  parkingLot().appendChild(rt.wrapper);
  syncGrid(rt);
}

/** The pane is gone for good: end its session (main hangs up its process group) and drop the terminal. */
export function disposeTerminal(paneId: string): void {
  const rt = runtimes.get(paneId);
  terminalSignals.clear(paneId);
  if (!rt) return;
  rt.disposed = true;
  runtimes.delete(paneId);
  cancelAnimationFrame(rt.frame);
  rt.observer?.disconnect();
  rt.observer = null;
  rt.host = null;
  for (const off of rt.cleanup.splice(0)) off();
  if (rt.sessionId) void founderos.pty.kill(rt.sessionId);
  rt.term.dispose();
  rt.wrapper.remove();
}

// A parked tab has no xterm host but may still be open in Build and the ADE.
const remoteViews = new Map<string, number>();
export function retainRemoteView(paneId: string) {
  remoteViews.set(paneId, (remoteViews.get(paneId) ?? 0) + 1);
  return () => {
    const remaining = remoteViews.get(paneId)! - 1;
    if (remaining) {
      remoteViews.set(paneId, remaining);
      return;
    }
    remoteViews.delete(paneId);
    // A move can mount a new view in the same React commit.
    queueMicrotask(() => {
      const rt = runtimes.get(paneId);
      if (!remoteViews.has(paneId) && rt?.spec.attach?.hostId && !rt.host) disposeTerminal(paneId);
    });
  };
}

/** Give the pane's terminal the keyboard. */
export function focusTerminal(paneId: string): void {
  runtimes.get(paneId)?.term.focus();
}

/** Paste into this prompt only. A clipboard file can finish saving after a tab switch. */
export async function pasteTerminalMedia(paneId: string, files: File[]) {
  const rt = runtimes.get(paneId);
  if (!rt || !onScreen(rt.host)) return;
  const { host, term, wrapper } = rt;
  term.focus();
  wrapper.querySelector('[data-media-error]')?.remove();
  try {
    if (!rt.sessionId || terminalSignals.get(paneId).ended) throw new Error('Attach files to a running terminal.');
    const text = await mediaAtPrompt(term, mediaInput(rt.spec, files, founderos.pty.mediaPath));
    if (rt.disposed || rt.host !== host || !onScreen(host) || terminalSignals.get(paneId).ended) return;
    if (text && document.activeElement === term.textarea) term.paste(text);
  } catch (error) {
    const notice = document.createElement('div');
    notice.dataset.mediaError = '';
    notice.setAttribute('role', 'alert');
    notice.className = 'pointer-events-none absolute inset-x-3 bottom-3 z-10 rounded-input bg-g-card-2 px-3 py-2 text-cap text-g-ink';
    notice.textContent = error instanceof Error ? error.message : 'Could not attach media.';
    wrapper.appendChild(notice);
    setTimeout(() => notice.remove(), 5000);
  }
}

/** True when `target` is inside the pane's xterm (so a click there is xterm's to handle). */
export function terminalContains(paneId: string, target: Node | null): boolean {
  const el = runtimes.get(paneId)?.term.element;
  return !!el && !!target && el.contains(target);
}

/** A detached or exited terminal has no current screen to share. */
export function terminalScreen(paneId: string): string | null {
  const rt = runtimes.get(paneId);
  if (!rt?.sessionId || !onScreen(rt.host) || terminalSignals.get(paneId).ended) return null;
  return captureScreen(rt.term.buffer.active, rt.term.rows, rt.term.cols) || null;
}

function resizeFont(rt: Runtime, font: number): void {
  rt.term.options.fontSize = font;
  rt.wrapper.dataset.terminalFont = String(font);
  scheduleFit(rt);
}

/** Font zoom belongs to the terminal and travels with its xterm wrapper. */
export function zoomTerminal(paneId: string, direction: -1 | 0 | 1): void {
  const rt = runtimes.get(paneId);
  if (!rt) return;
  const base = terminalDisplay.getState().fontSize;
  resizeFont(rt, direction ? Math.min(MAX_FONT, Math.max(MIN_FONT, (rt.term.options.fontSize ?? base) + direction)) : base);
  rt.term.focus();
}
