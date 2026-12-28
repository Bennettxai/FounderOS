/**
 * `npm run smoke`: drive the built app through its tabs and prove each
 * one renders. BUILD waits for agent cards from the mini, then sends a chat
 * message and checks the streamed Markdown answer (smoke-chat.ts; the chat
 * plays back a recording), TERMINAL checks that Paradev's workspace screen is
 * drawn (sidebar, tab bar, presets bar, pane header, a menu on <body>), runs
 * `echo smoke-ok` in a login shell and waits for it on screen, splits the pane
 * to the right and does the same with `echo split-ok` in the new one, sees
 * the keyboard follow Previous and Next Pane, then switches workspace and
 * back, opens and closes a second tab, and opens and closes the side panel,
 * to see both terminals still running at the size they had and the closed
 * panes' shells gone, APPS opens /finances, waits for the
 * page to load and checks its own sidebar is hidden (the rail is the nav).
 * Each step saves a PNG; a JSON summary lands next to them. Never starts
 * claude or codex (main refuses both terminal presets in smoke mode, and the
 * chat is wired to the recording there) and never takes focus (the window is
 * shown inactive and cannot be focused).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { BrowserWindow, WebContents } from 'electron';
import type { MenuCommand } from '../shared/channels';
import { OPERATOR_SECTIONS } from '../shared/apps';
import { KEEPS_OS_MARK_ROUTE, OS_MARK_SELECTOR, OS_SIDEBAR_SELECTOR } from '../shared/guest-chrome';
import { smokeAde } from './smoke-ade';
import { smokeChat } from './smoke-chat';
import { smokeRightPanel } from './smoke-right-panel';
import { smokeSidebar } from './smoke-sidebar';
import { smokePageCard, smokeSpace } from './smoke-space';
import { hasOutputLine, summarizeSmoke, type SmokeStep, type SmokeStepName, type SmokeSummary } from './smoke-util';

export type GuestLoad = { url: string; code: number | null; error: string | null };

export type SmokeContext = {
  win: BrowserWindow;
  dir: string;
  baseUrl: string;
  versions: Record<string, string>;
  send(cmd: MenuCommand): void;
  /** Everything a terminal session printed so far (collected in main). */
  ptyOutput(id: string): string;
  /** The newest embedded page that is still open (APPS, or a page card on the Space), once one attached. */
  guest(): WebContents | null;
  /** The last main-frame load of a guest. */
  guestLoad(guestId: number): GuestLoad | null;
  log(line: string): void;
};

/** One terminal on screen, as the page reports it (see PANES_ON_SCREEN). */
type PaneOnScreen = {
  id: string;
  left: number;
  right: number;
  top: number;
  width: number;
  height: number;
  /** How wide xterm drew its grid; wider than the pane means it never refitted. */
  gridWidth: number;
  /** Carries the focus marker. */
  marked: boolean;
};

/**
 * Runs in the page: every started terminal of the tab on show, left to right.
 * A terminal whose tab or workspace is not on show is parked outside the
 * TERMINAL panel (terminal-runtime.ts), so it is not counted here.
 */
const PANES_ON_SCREEN = `(() =>
  [...document.querySelectorAll('[data-panel="terminal"] .term-host[data-session-id]')]
    .map((host) => {
      const r = host.getBoundingClientRect();
      const grid = host.querySelector('.xterm-screen');
      const pane = host.closest('[data-pane-id]');
      return {
        id: host.getAttribute('data-session-id'),
        left: r.left,
        right: r.right,
        top: r.top,
        width: r.width,
        height: r.height,
        gridWidth: grid ? grid.getBoundingClientRect().width : 0,
        marked: !!pane && pane.hasAttribute('data-active'),
      };
    })
    .sort((a, b) => a.left - b.left))()`;

/** What of Paradev's workspace screen TERMINAL draws, as the page reports it (see PARADEV_CHROME). */
type ParadevChrome = {
  /** Paradev's root is clear (the veil shows through) and its tokens are pointed at the glass ones. */
  rootBackground: string;
  rootAccentToken: string;
  documentAccentToken: string;
  glassPressToken: string;
  glassHoverToken: string;
  tabBarHeight: number;
  tabs: number;
  addTabButton: boolean;
  presetsBarHeight: number;
  presets: Array<{ id: string; label: string; disabled: boolean }>;
  workspaces: Array<{ id: string; current: boolean }>;
  sidebarWidth: number;
  toolbarToggle: boolean;
  rightPanelOpen: boolean;
  /** Panes with Paradev's header on them: a title and the split and close buttons. */
  paneHeaders: Array<{ title: string; height: number; split: boolean; close: boolean }>;
};

/** Runs in the page: null until Paradev's root is drawn inside the TERMINAL panel. */
const PARADEV_CHROME = `(() => {
  const root = document.querySelector('[data-panel="terminal"] .paradev');
  if (!root) return null;
  const height = (el) => (el ? el.getBoundingClientRect().height : 0);
  const tabBar = root.querySelector('[class~="group/root-tabs"]');
  const presetsBar = root.querySelector('[data-presets-bar]');
  const sidebar = root.querySelector('[data-workspace-sidebar]');
  return {
    rootBackground: getComputedStyle(root).backgroundColor,
    rootAccentToken: getComputedStyle(root).getPropertyValue('--accent').trim(),
    documentAccentToken: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    glassPressToken: getComputedStyle(document.documentElement).getPropertyValue('--gl-row-press-bg').trim(),
    glassHoverToken: getComputedStyle(document.documentElement).getPropertyValue('--gl-row-hover-bg').trim(),
    tabBarHeight: height(tabBar),
    tabs: tabBar ? tabBar.querySelectorAll('[data-tab-slot]').length : 0,
    addTabButton: !!(tabBar && tabBar.querySelector('button[aria-label="New tab"]')),
    presetsBarHeight: height(presetsBar),
    presets: presetsBar
      ? [...presetsBar.querySelectorAll('button[data-preset]')].map((b) => ({
          id: b.getAttribute('data-preset'),
          label: b.textContent.trim(),
          disabled: b.disabled,
        }))
      : [],
    workspaces: sidebar
      ? [...sidebar.querySelectorAll('button[data-workspace]')].map((b) => ({
          id: b.getAttribute('data-workspace'),
          current: b.getAttribute('aria-current') === 'true',
        }))
      : [],
    sidebarWidth: sidebar ? sidebar.getBoundingClientRect().width : 0,
    toolbarToggle: !!root.querySelector('[data-right-panel-toggle]'),
    rightPanelOpen: !!root.querySelector('[data-right-panel]'),
    paneHeaders: [...root.querySelectorAll('[data-pane-id]')].map((body) => {
      const pane = body.closest('[class~="@container/pane-header"]');
      const header = pane ? pane.firstElementChild : null;
      return {
        title: header ? header.textContent.trim() : '',
        height: height(header),
        split: !!(header && header.querySelector('button[aria-label="Split pane"]')),
        close: !!(header && header.querySelector('button[aria-label="Close pane"]')),
      };
    }),
  };
})()`;

/**
 * Runs in the page: is a drag over this element cancelled? Paradev's drag
 * backend (react-dnd) cancels every drag it does not know, wherever it
 * listens; it must listen inside Paradev's root only, or text and files could
 * no longer be dropped anywhere in BUILD or APPS.
 */
const dragOverCancelled = (selector: string) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return null;
  const event = new DragEvent('dragover', { bubbles: true, cancelable: true });
  el.dispatchEvent(event);
  return event.defaultPrevented;
})()`;

/** One of Radix's menus, mounted on <body> outside Paradev's root, as the page reports it. */
type MenuOnBody = { background: string; color: string; glassLayer: string; glassInk: string; fontFamily: string; itemFontSize: string; items: string[] };

/** Runs in the page: press the tab bar's "+", so its menu opens. */
const OPEN_ADD_TAB_MENU = `(() => {
  const button = document.querySelector('[data-panel="terminal"] button[aria-label="New tab"]');
  if (!button) return false;
  button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }));
  return true;
})()`;

/** Runs in the page: the open menu, or null. It is on <body>, so it only looks right if Paradev's tokens reach it there. */
const ADD_TAB_MENU = `(() => {
  const menu = document.querySelector('body > [data-radix-popper-content-wrapper] [data-slot="dropdown-menu-content"]');
  if (!menu) return null;
  const style = getComputedStyle(menu);
  const items = [...menu.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]')];
  // A glass token as the browser paints it, to compare with what the menu shows.
  const painted = (token) => {
    const probe = document.createElement('span');
    probe.style.color = 'var(' + token + ')';
    document.body.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  };
  return {
    background: style.backgroundColor,
    color: style.color,
    glassLayer: painted('--gl-layer'),
    glassInk: painted('--g-ink'),
    fontFamily: style.fontFamily,
    itemFontSize: items[0] ? getComputedStyle(items[0]).fontSize : '',
    items: items.map((i) => i.textContent.trim()),
  };
})()`;

/** Runs in the page: close the open menu the way the Escape key does. */
const CLOSE_MENU = `(() => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  return true;
})()`;

/** Runs in the page: pick a workspace in the sidebar. */
const selectWorkspace = (id: string) => `(() => {
  const row = document.querySelector('[data-panel="terminal"] button[data-workspace=${JSON.stringify(id)}]');
  if (!row) return false;
  row.click();
  return true;
})()`;

/** Runs in the page: the session whose terminal has the keyboard, or null when no terminal has it. */
const FOCUSED_SESSION = `(() => {
  const host = document.activeElement && document.activeElement.closest('.term-host[data-session-id]');
  return host ? host.getAttribute('data-session-id') : null;
})()`;

/** Runs in the page: note every session that ends from here on, whoever was listening to it. */
const WATCH_EXITS = `(() => {
  if (!window.__smokeExits) {
    window.__smokeExits = [];
    window.founderos.pty.onExit((id) => window.__smokeExits.push(id));
  }
  return true;
})()`;

/** Runs in the page: true once the session has ended (main says so when its process is gone). */
const hasExited = (id: string) => `(window.__smokeExits || []).includes(${JSON.stringify(id)})`;

/** Runs in the page: put a mark on the tab on show's place in the tab bar, to find that tab again wherever it goes. */
const MARK_LAST_TAB = `(() => {
  const slots = document.querySelectorAll('[data-panel="terminal"] [data-tab-slot]');
  const last = slots[slots.length - 1];
  if (!last) return false;
  last.setAttribute('data-smoke-tab', '');
  return true;
})()`;

/** Runs in the page: where the marked tab stands in the tab bar, -1 when it is gone. */
/** A little over one character column of a terminal, in px. */
const ONE_COLUMN = 10;

const MARKED_TAB_INDEX = `[...document.querySelectorAll('[data-panel="terminal"] [data-tab-slot]')].findIndex((slot) => slot.hasAttribute('data-smoke-tab'))`;

/**
 * Runs in the page: drag the marked tab onto the left edge of the first tab
 * and drop it, with the events a real drag sends (the window cannot take a
 * real one here). react-dnd reads the pointer from them; its hover runs once
 * per frame, hence the waits.
 */
const DRAG_MARKED_TAB_TO_FRONT = `(async () => {
  const slots = [...document.querySelectorAll('[data-panel="terminal"] [data-tab-slot]')];
  const marked = slots.find((slot) => slot.hasAttribute('data-smoke-tab'));
  const source = marked && marked.firstElementChild;
  const target = slots[0];
  if (!source || !target || target === marked) return false;
  const data = new DataTransfer();
  const fire = (el, type, x, y) =>
    el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer: data, clientX: x, clientY: y }));
  const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const from = source.getBoundingClientRect();
  const to = target.getBoundingClientRect();
  const x = to.left + 4;
  const y = to.top + to.height / 2;
  fire(source, 'dragstart', from.left + from.width / 2, from.top + from.height / 2);
  await new Promise((done) => setTimeout(done, 50));
  fire(target, 'dragenter', x, y);
  fire(target, 'dragover', x, y);
  await frames();
  fire(target, 'dragover', x, y);
  await frames();
  fire(target, 'drop', x, y);
  fire(source, 'dragend', x, y);
  return true;
})()`;

/** Runs in the page: press the close button of the marked tab in Paradev's tab bar. */
const CLOSE_MARKED_TAB = `(() => {
  const slot = document.querySelector('[data-panel="terminal"] [data-tab-slot][data-smoke-tab]');
  const button = slot ? slot.querySelector('button[aria-label^="Close"]') : null;
  if (!button) return false;
  button.click();
  return true;
})()`;

/** Runs in the page: press the toolbar's side panel button. */
const TOGGLE_RIGHT_PANEL = `(() => {
  const button = document.querySelector('[data-panel="terminal"] [data-right-panel-toggle]');
  if (!button) return false;
  button.click();
  return true;
})()`;

/** Runs in the page: the side panel's width, 0 while it is closed. */
const RIGHT_PANEL_WIDTH = `(() => {
  const panel = document.querySelector('[data-panel="terminal"] [data-right-panel]');
  return panel ? panel.getBoundingClientRect().width : 0;
})()`;

/** Runs in the page: true when a terminal shows `line` on a row of its own. */
const rowOnScreen = (id: string, line: string) => `(() => {
  const rows = document.querySelector('[data-session-id=${JSON.stringify(id)}] .xterm-rows');
  return !!rows && [...rows.children].some((r) => r.textContent.trim() === ${JSON.stringify(line)});
})()`;

/** A failure that should end a wait at once, not after its timeout. */
class Fatal extends Error {}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function waitFor<T>(
  what: string,
  probe: () => Promise<T | null | undefined | false> | T | null | undefined | false,
  timeoutMs: number,
  everyMs = 150,
): Promise<T> {
  const until = Date.now() + timeoutMs;
  let last = '';
  for (;;) {
    try {
      const v = await probe();
      if (v !== null && v !== undefined && v !== false) return v as T;
    } catch (err) {
      if (err instanceof Fatal) throw err;
      last = msg(err);
    }
    if (Date.now() > until) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}${last ? ` (${last})` : ''}`);
    await sleep(everyMs);
  }
}

// Isolated wallpaper fixture. Only the disposable smoke profile gets a theme.
async function smokeToolContrast(wc: WebContents, dir: string) {
  for (const shade of [100, 0]) {
    await wc.executeJavaScript(`(() => {
      const c = document.createElement('canvas'), p = c.getContext('2d');
      const sky = p.createLinearGradient(0, ${shade === 100 ? '5, 0, 100' : '100, 0, 5'});
      sky.addColorStop(0, '#d6edff'); sky.addColorStop(.45, '#94a5b5'); sky.addColorStop(1, '#182030');
      p.fillStyle = sky;
      p.fillRect(0, 0, c.width, c.height);
      localStorage.setItem('founderos.window.photo', JSON.stringify({ src: c.toDataURL('image/jpeg'), color: '#9fc6ff' }));
      localStorage.setItem('founderos.window.shade', '${shade}');
      localStorage.setItem('founderos.window.transparency', '50');
    })()`);
    await wc.loadURL(wc.getURL());
    const rect = await waitFor('tools over a test wallpaper', () => wc.executeJavaScript(`(() => {
      const tools = document.querySelector('[data-canvas-tools]');
      if (!tools || !document.querySelector('[data-window-photo]')?.naturalWidth) return;
      const { x, y, width, height } = tools.getBoundingClientRect();
      return { x: Math.round(x)-12, y: Math.round(y)-12, width: Math.round(width)+24, height: Math.round(height)+24 };
    })()`), 5_000);
    await sleep(350);
    await fs.writeFile(path.join(dir, 'canvas-tools-' + shade + '.png'), (await wc.capturePage(rect)).toPNG());
    const hud = await wc.executeJavaScript(`(() => {
      const { x, y, width, height } = document.querySelector('[data-space-controls]').getBoundingClientRect();
      return { x: Math.round(x)-8, y: Math.round(y)-8, width: Math.round(width)+16, height: Math.round(height)+16 };
    })()`);
    await fs.writeFile(path.join(dir, 'canvas-controls-' + shade + '.png'), (await wc.capturePage(hud)).toPNG());
    if (!await wc.executeJavaScript(`(() => {
      const name = document.querySelector('[data-space-sidebar] [data-canvas-picker] span');
      const original = name.textContent;
      name.textContent = 'FounderOS (Macbook)';
      const fits = name.scrollWidth <= name.clientWidth;
      name.textContent = original;
      return fits;
    })()`)) throw new Error('Project name clipped in the default Build sidebar');
    if (!await wc.executeJavaScript(`['[data-space-zoom-label]', '[data-stack-canvas]', '[data-space-status] span:last-child',
      '[data-space-ui][data-sidebar-toggle]', '[data-canvas-select] svg'].every(selector => {
        const ink = getComputedStyle(document.querySelector(selector)).color;
        return Number(ink.match(/\\d+/)?.[0]) ${shade === 100 ? '< 80' : '> 180'};
      })`)) throw new Error('Canvas controls should contrast with the photo at shade ' + shade);
    if (!await wc.executeJavaScript(`[...document.querySelectorAll('[data-canvas-tools] button, [data-space-controls] button')].every(button =>
      (!button.querySelector('svg') || getComputedStyle(button.querySelector('svg')).filter === 'none') &&
      getComputedStyle(button).backgroundColor === 'rgba(0, 0, 0, 0)' &&
      getComputedStyle(button).boxShadow === 'none' &&
      getComputedStyle(button, '::after').display === 'none' &&
      getComputedStyle(button).textShadow === 'none'
    )`)) throw new Error('Shadow or fill on canvas tool');
  }
  await wc.executeJavaScript("for (const k of ['shade','photo','transparency']) localStorage.removeItem('founderos.window.' + k)");
  await wc.loadURL(wc.getURL());
}

// Optional local build fixture. This exercises the WebView and protocol with no team writes.
export async function smokeContent(ctx: SmokeContext): Promise<void> {
  const wc = ctx.win.webContents;
  await smokeToolContrast(wc, ctx.dir);
  await waitFor('the desktop', () => wc.executeJavaScript("!!document.querySelector('[data-settings-trigger]')"), 15_000);
  ctx.send({ type: 'open-app', route: '/content' });
  const guest = await waitFor('Content OS', () => ctx.guest(), 8_000);
  guest.on('console-message', (e) => { if (e.level === 'error') ctx.log('Content fixture: ' + e.message.slice(0, 220)); });
  const has = (selector: string) => guest.executeJavaScript('!!document.querySelector(' + JSON.stringify(selector) + ')');
  await waitFor('signed out Content OS', () => has('[data-content-login]'), 7_000);
  if (guest.getURL() !== 'founderos-content://app/' || await has('.cc-nav')) throw new Error('wrong guest or local owner fallback');
  await fs.writeFile(path.join(ctx.dir, 'content-login.png'), (await wc.capturePage()).toPNG());
  if (!await guest.executeJavaScript("document.querySelector('main img[alt=FounderOS]')?.naturalWidth > 0")) throw new Error('Missing calendar wordmark');
  const login = (value: string) => guest.executeJavaScript(`
    document.querySelector('[data-content-login] input').value=${JSON.stringify(value)};
    document.querySelector('[data-content-login]').requestSubmit();
  `);
  await login('wrong');
  await waitFor('rejected calendar sign-in', () => guest.executeJavaScript("document.querySelector('main [role=status]')?.textContent.includes('Check your calendar password')"), 5_000);
  await login('fixture');
  await waitFor('signed in local calendar', async () => {
    if (await has('.cc-nav')) return true;
    const status = await guest.executeJavaScript(`document.querySelector('main [role="status"]')?.textContent`);
    if (status && !status.startsWith('Connecting')) throw new Error(status);
    return false;
  }, 7_000);
  await waitFor('the selected local tab', () => wc.executeJavaScript(`!!document.querySelector('[data-app-route="/content"][aria-current="page"]') && document.querySelector('.apps-url')?.innerText.includes('Local')`), 3_000);
  await fs.writeFile(path.join(ctx.dir, 'content.png'), (await wc.capturePage()).toPNG());
  if (!await guest.executeJavaScript(`
    document.querySelector('.cc-side').getBoundingClientRect().height < 90 &&
    getComputedStyle(document.querySelector('.cc-mode')).display === 'none' &&
    document.querySelector('.cc-main').clientWidth >= document.documentElement.clientWidth - 4
  `)) throw new Error('Content still has a full sidebar or its own theme control');
  if (!await guest.executeJavaScript(`(() => {
    const week = document.querySelector('.cc-week-scroll');
    return week && week.scrollWidth <= week.clientWidth + 1 && week.querySelectorAll('.cc-dayhead').length === 7;
  })()`)) throw new Error('The desktop calendar cuts off part of the week');
  await guest.executeJavaScript("document.querySelector('.cc-add-big').click()");
  await waitFor('new post form', () => has('.cc-addform input'), 3_000);
  await guest.executeJavaScript(`
    const input = document.querySelector('.cc-addform input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Local test post');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.form.requestSubmit();
  `);
  await waitFor('team receipt for new post', () => guest.executeJavaScript(`
    fetch('/api/state').then(r=>r.json()).then(result=>result.state.added[0]?.title === 'Local test post')
  `), 4_000);
  await guest.executeJavaScript("location.reload()");
  await waitFor('persisted calendar session', () => has('.cc-nav'), 7_000);
  await guest.executeJavaScript(`document.querySelector('a[href="/__logout"]').click()`);
  await waitFor('signed out again', () => has('[data-content-login]'), 7_000);
  if (await guest.executeJavaScript("fetch('/api/state').then(r=>r.status)") !== 401) throw new Error('calendar session survived sign-out');
}

// Use a throwaway session and a loopback fixture to check Electron's real handling of cookies on 303.
export async function simulatedContent(send: (url: string, init: RequestInit) => Promise<Response>) {
  const { createServer } = await import('node:http');
  const added: unknown[] = [];
  const server = createServer(async (req, res) => {
    const route = req.url;
    let body = '';
    for await (const chunk of req) body += chunk;
    if (route === '/__auth' && body !== 'password=fixture') return res.writeHead(401).end();
    if (route === '/__auth' || route === '/__logout') {
      res.writeHead(303, { location: '/', 'set-cookie': 'calendar=fixture; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + (route === '/__auth' ? 60 : 0) });
      return res.end();
    }
    if (!req.headers.cookie?.includes('calendar=fixture')) return res.writeHead(401).end();
    if (route === '/api/state' && req.method === 'POST') {
      const op = JSON.parse(body);
      if (op.type === 'add') added.push(op.item);
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ me: { id: 'test', name: 'Test', role: 'editor' }, state: { edits: {}, added } }));
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  server.unref();
  const address = server.address();
  if (!address || typeof address !== 'object') throw new Error('No local calendar fixture');
  return (url: string, init: RequestInit) => send('http://127.0.0.1:' + address.port + new URL(url).pathname, init);
}

export async function runSmoke(ctx: SmokeContext): Promise<SmokeSummary> {
  const startedAt = Date.now();
  const wc = ctx.win.webContents;
  const js = <T>(code: string): Promise<T> => wc.executeJavaScript(code, true) as Promise<T>;
  await fs.mkdir(ctx.dir, { recursive: true });

  const capture = async (name: SmokeStepName | 'terminal-settings' | 'apps-customize' | 'apps-settings' | 'build-settings' | 'system-settings' | 'apps-compact' | 'plugins' | 'theme' | 'theme-light' | 'theme-photo' | 'apps-photo' | 'doop' | 'agents' | 'orbit-chat' | 'branches' | 'memory' | 'studio' | 'board' | 'computers' | 'live' | 'mac-vms'): Promise<string> => {
    const img = await wc.capturePage();
    if (img.isEmpty()) throw new Error('the window capture came back empty');
    const file = path.join(ctx.dir, `${name}.png`);
    await fs.writeFile(file, img.toPNG());
    return file;
  };

  const settle = async (ms: number) => {
    await js('document.fonts.ready.then(() => true)');
    await sleep(ms);
  };

  const accent = "document.documentElement.style.getPropertyValue('--g-accent')";
  const press = (selector: string) => js(`document.querySelector('${selector}').click()`);
  const visible = (selector: string) => waitFor(selector, () => js<boolean>(`!!document.querySelector('${selector}')?.getClientRects().length`), 3000);
  const input = (selector: string, value: string) => js(`(() => {
    const field = document.querySelector('${selector}');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '${value}');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  async function loadThemePhoto() {
    await input('#window-transparency', '50');
    await js(`(async () => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      const colors = ctx.createLinearGradient(0, 0, 260, 140);
      colors.addColorStop(0, '#0f2352');
      colors.addColorStop(.5, '#7953ba');
      colors.addColorStop(1, '#f88356');
      ctx.fillStyle = colors;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const transfer = new DataTransfer();
      transfer.items.add(new File([await new Promise(resolve => canvas.toBlob(resolve))], 'glass.png', { type: 'image/png' }));
      const field = document.querySelector('[data-theme-photo]');
      field.files = transfer.files;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor('local wallpaper and photo palette', () => js<boolean>(`
      document.querySelector('html[data-theme-photo-active] [data-window-photo]')?.naturalWidth > 0 &&
      localStorage.getItem('founderos.window.photo')?.includes('data:image/jpeg;base64,') &&
      ${accent} !== '#9fc6ff' && document.querySelector('#window-transparency').value === '50'`), 3000);
  }

  const step = async (name: SmokeStepName, run: () => Promise<string>): Promise<SmokeStep> => {
    const t0 = Date.now();
    try {
      const detail = await run();
      const png = await capture(name);
      ctx.log(`smoke: ${name} ok in ${Date.now() - t0} ms: ${detail}`);
      return { name, ok: true, ms: Date.now() - t0, detail, png, error: null };
    } catch (err) {
      let png: string | null = null;
      try {
        png = await capture(name); // what it looked like when it failed
      } catch {
        // nothing to show
      }
      ctx.log(`smoke: ${name} FAILED after ${Date.now() - t0} ms: ${msg(err)}`);
      return { name, ok: false, ms: Date.now() - t0, detail: '', png, error: msg(err) };
    }
  };

  // Exercise the same delegated pointer handler on all three desktop surfaces.
  const hover = async (selector: string) => {
    const result = await js<boolean>(`(async () => {
      const el = document.querySelector('${selector}');
      if (!el?.clientWidth) return false;
      const rect = el.getBoundingClientRect();
      const move = target => target.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, pointerType: 'mouse', isPrimary: true,
        clientX: rect.x + rect.width * 0.75, clientY: rect.y + rect.height * 0.25,
      }));
      move(el);
      await new Promise(requestAnimationFrame);
      const glare = getComputedStyle(el, '::after').backgroundImage.includes('radial-gradient');
      const x = el.style.getPropertyValue('--lens-x');
      const y = el.style.getPropertyValue('--lens-y');
      move(document.body);
      await new Promise(requestAnimationFrame);
      const reduce = document.documentElement.dataset.motion === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches;
      return !glare && (reduce ? !x && !y : Math.abs(Number(x) - 75) < 2 && Math.abs(Number(y) - 25) < 2)
        && !el.style.getPropertyValue('--lens-x') && !el.style.getPropertyValue('--lens-y');
    })()`);
    if (!result) throw new Error('unexpected cursor glow or tilt in ' + selector);
  };

  const steps: SmokeStep[] = [];

  await waitFor('the app page', () => js<boolean>(`document.readyState === 'complete' && !!document.querySelector('[data-tab]')`), 20_000);

  steps.push(
    await step('build', async () => {
      if (process.argv.includes('--live-machines')) {
        await visible('[data-live-machines] [data-live-activity]');
        await press('[data-tab="build"]');
      } else if (process.argv.includes('--agent-memory')) {
        await visible('[data-panel="memory"] [data-memory-atlas]');
        await press('[data-tab="build"]');
      }
      await waitFor('Orbit on the canvas', () => js<boolean>(`!!document.querySelector('[data-panel="build"] [data-orbit]')`), 9_000);
      await js(`document.querySelector('[data-panel="build"] [data-agent-view="board"]').click()`);
      const org = await waitFor(
        'agent cards from FounderOS',
        async () => {
          const s = await js<{ state: string | null; text: string; cards: number; total: number }>(`(() => {
            const root = document.querySelector('[data-org-state]');
            return {
              state: root && root.getAttribute('data-org-state'),
              text: root ? root.innerText.replace(/\\s+/g, ' ').slice(0, 300) : '',
              cards: document.querySelectorAll('[data-agent-card]').length,
              total: Number(root && root.getAttribute('data-agent-total')) || 0,
            };
          })()`);
          if (s.state === 'unreachable') throw new Fatal(`FounderOS unreachable: ${s.text.trim()}`);
          return s.state === 'ok' && s.cards > 0 ? s : null;
        },
        25_000,
      );
      if (org.cards !== org.total) throw new Error(`${org.cards} cards drawn for ${org.total} agents`);
      await press('[data-panel="build"] [data-agent-view="orbit"]');
      const agentCard = '[data-tile-kind="agents"]';
      const mapEvent = (selector: string, event: 'click' | 'dblclick' | 'Escape') => js(`
        document.querySelector('${selector}').dispatchEvent(${event === 'Escape'
          ? "new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })"
          : "new MouseEvent('" + event + "', { bubbles: true })"})`);
      await visible(agentCard + ' [data-orbit-team]');
      await mapEvent(agentCard + ' [data-orbit-team]', 'dblclick');
      await settle(100);
      if (await js<boolean>(`!!document.querySelector('${agentCard}[data-expanded]')`))
        throw new Error('Double-clicking an Orbit control also expanded its canvas tile');
      await press(agentCard + ' [data-tile-expand]');
      await visible(agentCard + '[data-expanded]');
      await mapEvent(agentCard + ' [data-orbit-team]', 'click');
      const branch = agentCard + ' [data-branch-name]';
      await visible(branch);
      await mapEvent(branch, 'click');
      await visible(agentCard + ' [data-orbit-profile]');
      await mapEvent(agentCard + ' [data-orbit-profile] button', 'Escape');
      await settle(100);
      if (await js<boolean>(`!!document.querySelector('${agentCard} [data-orbit-profile]')`))
        throw new Error('Escape left the agent details open');
      await visible(agentCard + '[data-expanded] [data-branch-name]');
      await mapEvent(branch, 'Escape');
      await visible(agentCard + '[data-expanded] [data-orbit-team]');
      await mapEvent(agentCard + ' [data-orbit]', 'Escape');
      await visible(agentCard + ':not([data-expanded])');
      await press(agentCard + ' [data-agent-view="memory"]');
      await visible(agentCard + ' [data-memory-atlas]');
      const controlsFit = (root: string, compact = false) => js<boolean>(`(() => {
        const panel = document.querySelector('${root} [data-memory-depth]');
        const style = panel.style.cssText;
        try {
          if (${compact}) panel.style.cssText += ';position:absolute;width:360px;height:420px';
          const map = panel.querySelector('[data-memory-atlas]');
          const bounds = map.getBoundingClientRect();
          const groups = [...map.querySelectorAll('.atlas-tools[role="group"]')];
          return groups.length === 3 && groups.every(el => {
            const r = el.getBoundingClientRect();
            const topic = el.querySelector('select');
            return r.left >= bounds.left && r.right <= bounds.right && el.scrollWidth <= el.clientWidth + 1 &&
              el.clientHeight <= 42 && (!topic || topic.clientWidth >= 90);
          });
        } finally { if (${compact}) panel.style.cssText = style; }
      })()`);
      if (!await controlsFit(agentCard)) throw new Error('Map controls extend outside the Build card');
      const beforeZoom = await js<string>(`document.querySelector('[data-space]').dataset.spaceZoom`);
      await js(`(() => {
        const svg = document.querySelector('[data-tile-kind="agents"] [data-memory-zoom]');
        const r = svg.getBoundingClientRect();
        svg.dispatchEvent(new WheelEvent('wheel', {ctrlKey:true, deltaY:-40, bubbles:true, cancelable:true,
          clientX:r.x+r.width/2, clientY:r.y+r.height/2}));
        svg.dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowLeft', bubbles:true}));
      })()`);
      await visible(agentCard + ' [data-memory-zoom]:not([data-memory-zoom="100"])');
      if (beforeZoom !== await js<string>(`document.querySelector('[data-space]').dataset.spaceZoom`))
        throw new Error('Zooming Memory changed the canvas zoom');
      await press(agentCard + ' [data-agent-view="orbit"]');
      await visible('[data-miosa-meter]');
      await press('[data-miosa-meter]');
      await visible('[data-computers] [data-miosa-tokens="estimated"]');
      await waitFor('one live VM and one sandbox', () => js<boolean>(`document.querySelectorAll('[data-computer-row]').length === 2`), 3000);
      await visible('[data-machine-auto-stop][aria-checked="false"]');
      await press('[data-machine-auto-stop]');
      await visible('[data-computer-row="vm"] [data-machine-idle="17"]');
      await settle(250);
      await capture('computers');
      await press('[data-computers-filter="all"]');
      await waitFor('stopped machines on request', () => js<boolean>(`document.querySelectorAll('[data-computer-row]').length === 3`), 3000);
      await press('[data-computer-row] [data-machine-edit="' + 'c'.repeat(64) + '"]');
      await visible('[data-vm-resize]');
      await press('[data-vm-resize]');
      await visible('[data-mac-submit="resize"]');
      await visible('[data-mac-host="local"][aria-pressed="true"]');
      if (!await js<boolean>(`document.querySelector('[data-mac-ram]').value === '8' && document.querySelector('[data-mac-cpus]').value === '4'`))
        throw new Error('VM editor opened the wrong hardware settings');
      await press('[data-mac-cancel]');
      await press('[data-close-macs]');
      await visible('[data-computer-row="vm"] [data-machine-action="stop"]');
      await press('[data-computer-row="vm"] [data-machine-action="stop"]');
      await waitFor('safe default for Stop', () => js<boolean>(`document.activeElement.matches('[data-computers] [data-machine-cancel]')`), 3000);
      await press('[data-computers] [data-machine-cancel]');
      const sandbox = '[data-computer-row="sandbox"] ';
      for (const action of ['pause', 'stop', 'resume']) {
        const control = sandbox + '[data-machine-action="' + action + '"]';
        await visible(control);
        await press(control);
        await visible(sandbox + '[data-machine-confirm]');
        await press(sandbox + '[data-machine-confirm]');
      }
      await visible(sandbox + '[data-machine-action="pause"]');
      await press('[data-computers-filter="live"]');
      await visible('[data-live-machines] [data-live-activity]');
      if (await js<boolean>(`!!document.querySelector('[data-miosa-tokens]')`))
        throw new Error('The monthly usage panel should be hidden while monitoring live machines');
      await capture('live');
      await visible('[data-live-kind="vm"] [data-machine-idle="17"]');
      await press('[data-machine-auto-stop]');
      await visible('[data-machine-auto-stop][aria-checked="false"]');
      await press('[data-live-kind="vm"] [data-machine-action="stop"]');
      await visible('[data-live-kind="vm"] [data-machine-cancel]');
      await press('[data-live-kind="vm"] [data-machine-cancel]');
      await press('[data-live-kind="sandbox"] [data-live-focus]');
      await visible('[data-live-kind="sandbox"] [data-live-back]');
      await press('[data-live-back]');
      await visible('[data-live-kind="vm"] [data-live-focus]');
      await press('[data-open-macs]');
      await visible('[data-mac-ram][max="40"]');
      await capture('mac-vms');
      await press('[data-mac-resize]');
      await visible('[data-mac-submit="resize"]');
      await js(`(() => {
        const ram = document.querySelector('[data-mac-ram]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(ram, '12');
        ram.dispatchEvent(new Event('input', { bubbles:true }));
      })()`);
      await press('[data-mac-submit="resize"]');
      await visible('[data-mac-submit="create"]');
      await waitFor('updated allocation', () => js<boolean>(`document.querySelector('[data-mac-vm]')?.textContent.includes('12 GiB')`), 3000);
      await press('[data-mac-host="mini"]');
      await visible('[data-mac-ram][max="16"]');
      await press('[data-close-macs]');
      await visible('[data-live-machines]');
      if (await js<boolean>(`[...document.querySelectorAll('[data-tab] > span')].some(s => s.scrollWidth > s.clientWidth)`))
        throw new Error('Main sidebar clips a screen name');
      await press('[data-tab="agents"]');
      await visible('[data-agents-tab] [data-orbit]');
      await settle(380);
      await capture('agents');
      const suite = '[data-agents-tab] ';
      await mapEvent(suite + '[data-orbit] [aria-label="Ask Conductor"]', 'click');
      await visible(suite + '[aria-label="Orbit conversation"] [aria-label="Message Conductor"]');
      await visible(suite + '[data-conductor-tether][d]');
      await settle(240);
      if (!await js<boolean>(`(() => {
        const root = document.querySelector('[data-agents-tab]');
        const card = root.querySelector('[aria-label="Orbit conversation"]').getBoundingClientRect();
        const map = root.querySelector('[data-orbit]').getBoundingClientRect();
        return map.right <= card.left || map.bottom <= card.top;
      })()`)) throw new Error('The floating chat obscured the Orbit map');
      await capture('orbit-chat');
      await mapEvent(suite + '[aria-label="Message Conductor"]', 'Escape');
      if (await js<boolean>(`!!document.querySelector('${suite}[aria-label="Orbit conversation"]')`))
        throw new Error('Escape did not close the Orbit chat');
      const deckAligned = await js<boolean>(`(() => {
        const cards = document.querySelectorAll('[data-agents-tab] [data-agent-project]');
        return new Set([...cards].map(c => c.clientHeight)).size <= 1;
      })()`);
      if (!deckAligned) throw new Error('Agent project cards change height with the number of sessions');
      await js(`document.querySelector('[data-agents-tab] [data-map-agent]').dispatchEvent(new MouseEvent('mouseover', {bubbles:true}))`);
      await visible(suite + '[data-agent-preview]');
      await js(`document.querySelector('[data-agents-tab] [data-map-agent]').dispatchEvent(new MouseEvent('mouseout', {bubbles:true}))`);
      const continuous = await js<boolean>(`(async () => {
        const root = document.querySelector('[data-agents-tab] [data-orbit]');
        if (!root.querySelector('[data-orbit-guide]') || root.querySelector('[data-orbit-network]'))
          throw new Error('Expected the department rings without the old network');
        if ([...root.querySelectorAll('[data-agent-tool]')].some(tool => !tool.closest('[data-map-agent]')?.querySelector('[data-agent-path]')))
          throw new Error('Detached tool in Orbit');
        const team = [...root.querySelectorAll('[data-orbit-team]')]
          .filter(t => t.parentElement.parentElement.querySelector('[data-agent-path]'))
          .sort((a,b) => b.ariaLabel.length - a.ariaLabel.length)[0];
        const path = team.parentElement.parentElement.querySelector('[data-agent-path]');
        const start = getComputedStyle(path).d;
        team.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await new Promise(r => setTimeout(r, 210));
        const middle = getComputedStyle(path).d;
        const connected = document.contains(path);
        await new Promise(r => setTimeout(r, 635));
        const end = getComputedStyle(path).d;
        return connected && start !== end && (root.hasAttribute('data-static') || (middle !== start && middle !== end));
      })()`);
      if (!continuous) throw new Error('The department did not open along its existing paths');
      await visible(suite + '[data-branch-name]');
      await visible(suite + '[data-orbit] [data-department-backdrop]');
      if (await js<boolean>(`!!document.querySelector('[data-agents-tab] [data-orbit-network]')`))
        throw new Error('An expanded department kept the overview network');
      await capture('branches');
      if (await js<boolean>(`(() => {
        const root = document.querySelector('[data-agents-tab] [data-orbit]');
        const labels = [...root.querySelectorAll('[data-branch-name], .orbit-caption > text:not([data-department-backdrop])')]
          .map(n => n.getBoundingClientRect());
        return labels.some((a,i) => labels.slice(i+1).some(b => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom));
      })()`)) throw new Error('Expanded department labels overlap');
      const width = await js<number>(`document.querySelector('[data-agents-tab] [data-orbit] [data-department-backdrop]').getComputedTextLength()`);
      if (width > 440) throw new Error('The department name extends under the outer agents at width ' + width);
      const title = () => js<string>(`document.querySelector('${suite}[data-orbit] [data-department-backdrop]')?.textContent`);
      const opened = await title();
      await mapEvent(suite + '[data-orbit] [aria-label^="Next department"]', 'click');
      await waitFor('adjacent department', async () => !!await title() && await title() !== opened, 2_000);
      await mapEvent(suite + '[data-orbit] [aria-label^="Previous department"]', 'click');
      await waitFor('original department', async () => await title() === opened, 2_000);
      await press(suite + '[data-orbit-back]');
      await press(suite + '[data-agent-view="memory"]');
      await visible(suite + '[data-knowledge-map]');
      const chooseTestProject = (root: string) => js(`(() => {
        const field = document.querySelector('${root}[aria-label="Workspaces"]');
        field.value = 'Test project';
        field.dispatchEvent(new Event('change', {bubbles:true}));
      })()`);
      await visible(suite + '[aria-label="Workspaces"]');
      await chooseTestProject(suite);
      await visible(suite + '[data-memory-node]');
      await visible(suite + '[data-memory-section="Test project"][data-flight="idle"]');
      await capture('memory');
      await press(suite + '[aria-label="Zoom in"]');
      await visible(suite + '[data-memory-zoom="125"]');
      await press(suite + '[aria-label="Fit graph"]');
      await visible(suite + '[data-memory-zoom="100"]');
      const pinned = await js<boolean>(`(async () => {
        const root = document.querySelector('[data-agents-tab] [data-knowledge-map]');
        const [a, b] = root.querySelectorAll('[data-memory-node] [role="button"]');
        if (!b) return true;
        a.dispatchEvent(new MouseEvent('click', {bubbles:true}));
        await new Promise(r => setTimeout(r, 60));
        const name = root.querySelector('[data-memory-topic]')?.textContent;
        b.dispatchEvent(new MouseEvent('mouseover', {bubbles:true}));
        await new Promise(r => setTimeout(r, 60));
        return !!name && root.querySelector('[data-memory-topic]')?.textContent === name &&
          root.querySelector('[data-memory-preview]')?.textContent === b.ariaLabel.split(' · ')[0];
      })()`);
      if (!pinned) throw new Error('Memory must preview the hovered topic without replacing the selected one');
      await mapEvent(suite + '[data-memory-node] [role="button"]', 'Escape');
      await visible(suite + '[aria-label="Workspaces"]');
      await input(suite + '[aria-label="Find a topic"]', 'Release brief');
      await visible(suite + '[data-memory-result]');
      await press(suite + '[data-memory-result]');
      await visible(suite + '[data-memory-topic]');
      await press(suite + '[aria-label="Local graph"]');
      await visible(suite + '[aria-label="Graph depth"]');
      await input(suite + '[aria-label="Graph depth"]', '2');
      await visible(suite + '[data-memory-depth="2"]');
      await visible(suite + '[data-memory-outgoing]');
      await press('[data-tab="build"]');
      await visible('[data-side-theme]');
      await press('[data-tab="agents"]');
      await visible(suite + '[data-memory-depth="2"] [data-memory-topic]');
      await press(suite + '[data-memory-related]');
      await visible(suite + '[data-memory-backlinks]');
      if (await js<boolean>(`document.querySelector('[data-agents-tab] [data-memory-topic]')?.textContent === 'Release brief'`))
        throw new Error('Could not follow a related memory');
      await press(suite + '[aria-label="Previous topic"]');
      await visible(suite + '[data-memory-outgoing]');
      await press(suite + '[aria-label="Full graph"]');
      await press(suite + '[aria-label="Clear selection"]');
      await visible(suite + '[data-memory-result]');
      await mapEvent(suite + '[aria-label="Find a topic"]', 'Escape');
      await visible(suite + '[aria-label="Workspaces"]');
      await press(suite + '[data-agent-view="studio"]');
      await visible(suite + '[data-agent-studio]');
      await settle(320);
      if (await js<boolean>(`!!document.querySelector('[data-agents-tab] [data-orbit-network]')`))
        throw new Error('Studio kept the overview network');
      await capture('studio');
      await mapEvent(suite + '[data-agent-studio] [aria-label^="Open "]:not([data-live-project])', 'click');
      await visible(suite + '[data-branch-name]');
      await press(suite + '[data-orbit-back]');
      await visible(suite + '[data-agent-studio]');
      await press(suite + '[data-agent-view="relay"]');
      await press(suite + 'section button');
      await visible(suite + '[data-branch-name]');
      await press(suite + '[data-orbit-back]');
      await visible(suite + '[data-agent-view="relay"][aria-pressed="true"]');
      await press(suite + '[data-agent-view="board"]');
      await visible(suite + '[data-agent-card]');
      if (await js<number>(`document.querySelectorAll('[data-agents-tab] [data-agent-card]').length`) !== org.cards)
        throw new Error('Agents and Build show different rosters');
      await visible(suite + '[data-pillar] [data-department-backdrop]');
      await capture('board');
      await press(suite + '[data-agent-card]');
      await visible(suite + '[data-agent-details]');
      await mapEvent(suite + '[data-agent-details] button', 'Escape');
      await settle(100);
      if (await js<boolean>(`!!document.querySelector('[data-agents-tab] [data-agent-details]')`))
        throw new Error('Escape left the Board details open');
      for (const page of ['/skills', '/org']) {
        await press(suite + '[data-agent-section="' + page + '"]');
        await visible(suite + '[data-page-route="' + page + '"] webview');
      }
      await press(suite + '[data-agent-section="/agents"]');
      await press(suite + '[data-agents-graph]');
      const memory = '[data-panel="memory"] ';
      await visible(memory + '[data-memory-atlas]');
      const snapshot = async (name: string) => {
        await settle(160);
        await fs.writeFile(path.join(ctx.dir, name + '.png'), (await wc.capturePage()).toPNG());
      };
      await snapshot('atlas');
      const pauseOrbit = memory + '[aria-label="Pause automatic orbit"]';
      if (await js<boolean>(`!!document.querySelector('${pauseOrbit}')`)) {
        await press(pauseOrbit);
        await visible(memory + '[aria-label="Resume automatic orbit"]');
        await press(memory + '[aria-label="Resume automatic orbit"]');
        await visible(pauseOrbit);
      }
      if (await js<number>(`document.querySelectorAll('${memory}[data-memory-atlas] [data-glass-agent]').length`) !== 1)
        throw new Error('The Memory overview should have just one Conductor badge');
      await visible(memory + '[data-memory-conductor] [data-glass-agent="conductor"]');
      const arrived = (name: string) => visible(memory + '[data-memory-section="' + name + '"][data-flight="idle"]');
      const growth = memory + '[data-memory-workspace="Growth"]';
      const campaign = memory + '[data-memory-folder="Campaigns"]';
      await js(`document.querySelector('${campaign}').dispatchEvent(new MouseEvent('mouseover', {bubbles:true}))`);
      await visible(memory + '[data-memory-hover="Campaigns"]');
      await js(`document.querySelector('${growth}').dispatchEvent(new MouseEvent('mouseover', {bubbles:true}))`);
      await visible(memory + '[data-memory-hover="Growth"]');
      await snapshot('atlas-hover');
      const tracked = await js<boolean>(`(async () => {
        const svg = document.querySelector('${memory}[data-memory-elevation]');
        const before = svg.dataset.ground;
        document.querySelector('${growth}').dispatchEvent(new MouseEvent('click', {bubbles:true}));
        await new Promise(r => setTimeout(r, 310));
        const middle = svg.dataset.ground;
        const marker = svg.querySelector('[data-memory-tracking]');
        const tracking = marker?.textContent?.includes('Growth') && Number(getComputedStyle(marker).opacity) > .5 &&
          parseFloat(getComputedStyle(marker).animationDuration) >= 1.25;
        await new Promise(r => setTimeout(r, 820));
        return svg.isConnected && svg.dataset.memoryElevation === '27' && svg.dataset.ground !== before &&
          (svg.hasAttribute('data-static') || (tracking && middle !== before && middle !== svg.dataset.ground));
      })()`);
      if (!tracked) throw new Error('Atlas replaced or jumped between views');
      await arrived('Growth');
      await visible(memory + '[aria-label="Jump to topic"]');
      await snapshot('atlas-section');
      await mapEvent(campaign, 'click');
      await arrived('Campaigns');
      if (!await js<boolean>(`document.activeElement?.matches('[data-memory-elevation]')`))
        throw new Error('Atlas lost keyboard navigation on entering a topic');
      await snapshot('atlas-topic');
      await mapEvent(memory + '[data-memory-label]', 'click');
      await visible(memory + '[data-memory-topic]');
      await press(memory + '[aria-label="Clear selection"]');
      await press(memory + '[aria-label="Next section"]');
      await visible(memory + '[data-memory-section]:not([data-memory-section="Campaigns"])[data-flight="idle"]');
      await press(memory + '[aria-label="Previous section"]');
      await arrived('Campaigns');
      await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}))`);
      await arrived('Growth');
      await press(memory + '[aria-label="Next section"]');
      await settle(220);
      await js(`document.querySelector('${memory}[data-memory-elevation]').dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'ArrowLeft'}))`);
      await visible(memory + '[data-memory-section]:not([data-memory-section="Growth"])[data-flight="idle"]');
      if (!await js<boolean>(`(() => {
        const map = document.querySelector('${memory}[data-memory-atlas]');
        const field = document.querySelector('${memory}[aria-label="Workspaces"]');
        return map.dataset.spread === field.selectedOptions[0].textContent.match(/\\((\\d+)\\)$/)?.[1];
      })()`)) throw new Error('Stopping a flight left the previous section open');
      await press(memory + '[data-memory-overview]');
      await arrived('');
      await visible(growth);
      const priorMotion = await js<string|null>(`document.documentElement.getAttribute('data-motion')`);
      try {
        await js(`document.documentElement.dataset.motion = 'reduced'`);
        await visible(memory + '[data-static]');
        await mapEvent(growth, 'click');
        await arrived('Growth');
        await js(`(() => {
          const go = document.querySelector('${memory}[aria-label="Jump to topic"]');
          go.value = 'Leads';
          go.dispatchEvent(new Event('change',{bubbles:true}));
        })()`);
        await arrived('Leads');
        if (!await controlsFit(memory, true)) throw new Error('Opened topic controls overflow compact Memory');
        await press(memory + '[data-memory-overview]');
        await arrived('');
      } finally {
        await js(priorMotion === null ? `document.documentElement.removeAttribute('data-motion')` :
          `document.documentElement.dataset.motion = ${JSON.stringify(priorMotion)}`);
      }
      await input(memory + '[aria-label="Table angle"]','5');
      await visible(memory + '[data-memory-elevation="5"]');
      await press(memory + '[aria-label="Fit graph"]');
      await visible(memory + '[data-memory-elevation="27"]');
      await mapEvent(memory + '[data-memory-conductor]', 'click');
      const field=memory + '[aria-label="Message Conductor"]';
      await visible(field);
      await visible(memory + '[data-conductor-tether][d]');
      await input(field,'Show me Growth');
      await press(memory + '[aria-label="Send to Conductor"]');
      await arrived('Growth');
      await snapshot('atlas-conductor');
      await press(memory + '[data-chat-home]');
      await arrived('');
      await mapEvent(field,'Escape');
      await press(memory + '[data-memory-ask]');
      if (!await js<boolean>(`document.querySelector('${memory}[role="log"]').textContent.includes('Growth · 380 items')`))
        throw new Error('Missing map result after closing Conductor');
      await press(memory + '[aria-label="Close Conductor"]');
      await press(memory + '[data-memory-mode="list"]');
      await visible(memory + '[data-memory-base="Growth"]');
      if (await js<boolean>(`!!document.querySelector('${memory}[data-memory-row]')`))
        throw new Error('The knowledge base index dumped individual files');
      await snapshot('memory-bases');
      await press(memory + '[data-memory-base="Growth"]');
      await visible(memory + '[data-memory-folder="Campaigns"]');
      await snapshot('memory-folders');
      await press(memory + '[data-memory-folder="Campaigns"]');
      await visible(memory + '[aria-label="Next page"]');
      await press(memory + '[aria-label="Next page"]');
      await waitFor('the remaining 15 campaign items', () => js<boolean>(`
        document.querySelectorAll('${memory}[data-memory-row]').length === 15`), 2_000);
      await press(memory + '[data-memory-home]');
      await press(memory + '[data-memory-base="Finance"]');
      await press(memory + '[data-memory-folder="Statements"]');
      await press(memory + '[data-memory-folder="2026"]');
      await press(memory + '[data-memory-kind="Spreadsheet"]');
      await waitFor('only the two spreadsheets in this subfolder', () => js<boolean>(`(() => {
        const rows = [...document.querySelectorAll('${memory}[data-memory-row]')];
        return rows.length === 2 && rows.every(r => r.textContent.includes('Statements/2026/') && r.textContent.includes('Spreadsheet'));
      })()`), 2_000);
      await snapshot('memory-sheets');
      await press(memory + '[data-memory-home]');
      await press(memory + '[data-memory-all]');
      await visible(memory + '[aria-label="Next page"]');
      await snapshot('memory-list');
      await chooseTestProject(memory);
      await input(memory + '[data-memory-search]','Release brief');
      await waitFor('only the requested record',()=>js<boolean>(`
        document.querySelectorAll('${memory}[data-memory-row]').length===1 &&
        document.querySelector('${memory}[data-memory-row]').textContent.includes('Release brief')`),2000);
      await press(memory + '[aria-label="Clear filters"]');
      await press(memory + '[data-memory-all]');
      await waitFor('all five rows after clearing the search', () => js<boolean>(`
        document.querySelectorAll('${memory}[data-memory-row]').length === 5`), 2_000);
      await press(memory + '[data-memory-row]');
      await press(memory + '[data-memory-mode="atlas"]');
      await visible(memory + '[data-memory-topic]');
      await press(memory + '[aria-label="Clear selection"]');
      await press('[data-tab="build"]');
      await visible('[data-side-theme]');
      await press('[data-side-theme]');
      await visible('#window-shade');
      await input('#window-transparency', '40');
      await settle(240);
      await fs.writeFile(path.join(ctx.dir, 'glass-desktop.png'), (await wc.capturePage()).toPNG());
      await input('#window-transparency', '32');
      await input('#window-shade', '82');
      await waitFor('two live theme sliders', () => js<boolean>(`
        document.documentElement.style.getPropertyValue('--window-shade') === '82%' &&
        document.documentElement.style.getPropertyValue('--window-transparency') === '32%'`), 2000);
      await settle(300);
      await capture('theme');
      for (const id of ['pandemonium', 'roman-triumph']) {
        const choice = `[data-wallpaper="${id}"]`;
        await press(choice);
        await waitFor(id + ' wallpaper', () => js<boolean>(`(() => {
          const image = document.querySelector('[data-window-photo]');
          const preview = document.querySelector('${choice}[aria-pressed="true"] img');
          return image?.naturalWidth > 0 && image.src === preview?.src &&
            document.querySelector('#window-transparency').value === '32' &&
            document.querySelector('#window-shade').value === '82';
        })()`), 3000);
        await snapshot(id);
      }
      await loadThemePhoto();
      const sampled = await js<string>(accent);
      await settle(250);
      await capture('theme-photo');
      // Both the open header and the slider's empty top inset reveal the bright wallpaper.
      const strip = await js<{ x: number; y: number } | null>(`(() => {
        if (matchMedia('(prefers-reduced-transparency: reduce)').matches) return null;
        const zoom = document.querySelector('[data-space-controls] input').getBoundingClientRect();
        const bar = document.querySelector('[data-space-controls]').getBoundingClientRect();
        return { x: Math.round(zoom.x + zoom.width / 2) - 10, y: Math.round(bar.y) };
      })()`);
      if (strip) {
        const brightness = async (dy: number) => {
          const area = await wc.capturePage({ x: strip.x, y: strip.y + dy, width: 20, height: 3 });
          const pixel = area.resize({ width: 1, height: 1 }).toBitmap();
          return pixel[0]! + pixel[1]! + pixel[2]!;
        };
        const sky = await brightness(-8), toolbar = await brightness(4), canvas = await brightness(144);
        if (!(Math.min(sky, toolbar) > canvas * 1.15))
          throw new Error(`Wallpaper obscured: header ${sky}, zoom controls ${toolbar}, canvas ${canvas}`);
      }
      await input('#window-transparency', '0');
      await waitFor('opaque toolbar hides the photo', () => js<boolean>(`
        getComputedStyle(document.querySelector('[data-space-controls]')).backgroundImage === 'none' &&
        getComputedStyle(document.querySelector('[data-main-nav]')).backgroundImage === 'none'`), 2000);
      await input('#window-transparency', '50');
      await input('[data-theme-color]', '#10c8f0');
      await waitFor('glass color override', () => js<boolean>(`${accent} === '#10c8f0'`), 2000);
      await press('[data-theme-auto]');
      await waitFor('sampled color restored', () => js<boolean>(`${accent} === '${sampled}'`), 2000);
      await press('[data-theme-remove]');
      await waitFor('photo removed without moving sliders', () => js<boolean>(`
        !document.querySelector('[data-window-photo]') && !localStorage.getItem('founderos.window.photo') &&
        getComputedStyle(document.querySelector('[data-space-controls]')).backgroundImage === 'none' &&
        document.querySelector('#window-transparency').value === '50' && document.querySelector('#window-shade').value === '82'`), 2000);
      await input('#window-transparency', '32');
      await input('#window-shade', '0');
      await waitFor('light canvas with a visible chat edge', () => js<boolean>(`
        document.documentElement.dataset.ground === 'white' &&
        document.querySelector('[data-orbit] [data-glass-agent="conductor"]') &&
        ['[data-main-nav] img', '.chat-prompt img'].every(selector => {
          const mark = document.querySelector(selector + '.founderos-mark');
          return mark && getComputedStyle(mark).filter.startsWith('brightness');
        }) &&
        getComputedStyle(document.querySelector('.chat-prompt')).outlineStyle === 'solid'`), 2000);
      await settle(250);
      await capture('theme-light');
      await press('[aria-label="Reset shade"]');
      await press('[aria-label="Reset transparency"]');
      await press('[data-side-theme]');
      await waitFor('theme reset', () => js<boolean>(`
        !document.querySelector('#window-shade') && document.documentElement.dataset.ground === 'black' &&
        localStorage.getItem('founderos.window.shade') === '100' && localStorage.getItem('founderos.window.transparency') === '20'`), 2000);
      await press('[data-side-plugins]');
      await visible('[data-plugin-id^="frontend-design@"]');
      await settle(220);
      await capture('plugins');
      await press('[data-plugin-agent="codex"]');
      await visible('[data-plugin-id^="documents@"]');
      await input('[data-plugin-search]', 'doop');
      await waitFor('Doop search', () => js<boolean>(`
        !!document.querySelector('[data-doop-setup]') && !document.querySelector('[data-plugin-id]')`), 2000);
      await press('[data-doop-setup]');
      await waitFor('Codex setup without running any commands', () => js<boolean>(`
        document.querySelector('[data-plugin-setup="doop"] code')?.textContent === 'codex mcp add doop --url https://doop.design/mcp'`), 2000);
      await settle(190);
      await capture('doop');
      await press('[aria-label="Close setup"]');
      await input('[data-plugin-search]', '');
      await press('[data-plugin-agent="claude"]');
      await press('[data-plugin-installed]');
      await visible('[data-plugin-id^="frontend-design@"]');
      if (await js<boolean>(`!!document.querySelector('[data-connection]')`)) throw new Error('Setup links mixed in with installed plugins');
      await press('[data-settings-close]');
      await waitFor('return to canvas from Plugins', () => js<boolean>(`!document.querySelector('[data-settings-popup]')`), 2000);
      ctx.send({ type: 'terminal-settings' });
      await waitFor('Build settings from the canvas', () => js<boolean>(`
        document.querySelectorAll('[data-settings-area]').length === 4 &&
        document.querySelectorAll('[data-settings-page="build"] input[role=switch]').length === 3`), 3_000);
      await settle(180);
      await capture('build-settings');
      for (const enabled of [false, true]) {
        await js(`document.querySelectorAll('[data-settings-page="build"] input[role=switch]').forEach(control => control.click())`);
        await waitFor('the grid, snapping and chat light to follow preferences', () => js<boolean>(`
          document.querySelector('[data-space]').style.backgroundImage.startsWith('none,') === ${!enabled} &&
          document.querySelector('[data-canvas-snap]')?.getAttribute('aria-pressed') === '${enabled}' &&
          !!document.querySelector('[data-space] .chat-orbit') === ${enabled}`), 3_000);
      }
      await js(`document.querySelector('[data-settings-close]').click()`);
      await waitFor('the canvas to return', () => js<boolean>(`
        !document.querySelector('[data-settings-popup]') && !document.querySelector('[data-main-nav]').closest('[inert]') &&
        getComputedStyle(document.querySelector('[data-main-nav]')).visibility === 'visible'`), 2_000);
      await hover('[data-main-nav] [data-tab="build"]');
      await hover('[data-space-zoom-in]');
      const saved = await js<string | null>(`document.documentElement.getAttribute('data-motion')`);
      try {
        await js(`document.documentElement.dataset.motion = 'reduced'`);
        await waitFor('motion to stop', () => js<boolean>(`!document.body.classList.contains('desktop-motion')`), 2_000);
        await hover('[data-space-zoom-in]');
      } finally {
        await js(saved === null ? `document.documentElement.removeAttribute('data-motion')` :
          `document.documentElement.dataset.motion = ${JSON.stringify(saved)}`);
      }
      // The Space around them, and the chat inside it: a message is typed and
      // sent, the streamed answer checked. It plays back a recording here,
      // never claude (src/main/chat/wiring.ts); build.png shows the Space at the end.
      const chat = await smokeSpace(wc, ctx.dir, { whileChatExpanded: () => smokeChat(wc, ctx.dir) });
      await settle(600);
      return `${org.cards} agent cards for ${org.total} agents; ${chat}`;
    }),
  );

  steps.push(
    await step('terminal', async () => {
      // Build already visited Workspaces and explicitly ended all its test shells.
      ctx.send({ type: 'new-terminal' });
      const id = await waitFor(
        'a shell session',
        () =>
          js<string | null>(
            `document.querySelector('[data-panel="terminal"] [data-session-id]')?.getAttribute('data-session-id') ?? null`,
          ),
        15_000,
      );

      // Paradev's workspace screen around it: sidebar, toolbar, tab bar, presets bar, pane header.
      let chromeSeen = '';
      const chrome = await waitFor(
        "Paradev's tab bar, presets bar and pane header",
        async () => {
          const c = await js<ParadevChrome | null>(PARADEV_CHROME);
          chromeSeen = JSON.stringify(c);
          if (!c) throw new Error('no Paradev root in the TERMINAL panel');
          const [header] = c.paneHeaders;
          const drawn =
            c.tabs === 1 &&
            c.addTabButton &&
            c.tabBarHeight === 48 && // h-12: Tailwind's classes are compiled and applied
            c.presetsBarHeight === 40 && // h-10
            c.presets.map((p) => p.label).join(',') === 'Shell,claude,codex' &&
            c.workspaces.length >= 1 &&
            c.workspaces[0]?.id === 'home' &&
            c.workspaces[0].current &&
            c.sidebarWidth > 100 &&
            c.toolbarToggle &&
            !c.rightPanelOpen &&
            c.paneHeaders.length === 1 &&
            !!header &&
            header.title === 'Shell' &&
            header.height === 28 && // h-7
            header.split &&
            header.close;
          if (!drawn) throw new Error(chromeSeen);
          return c;
        },
        10_000,
      );
      // One look, two token maps: inside its root Paradev's names carry the glass values we point them at
      // (glass.css), on the document the same names carry the kit's own. The root itself is clear.
      const scoped =
        chrome.rootBackground === 'rgba(0, 0, 0, 0)' &&
        chrome.glassPressToken !== '' &&
        chrome.rootAccentToken === chrome.glassPressToken &&
        chrome.documentAccentToken === chrome.glassHoverToken &&
        chrome.rootAccentToken !== chrome.documentAccentToken;
      if (!scoped) throw new Fatal(`Paradev's theme tokens are not the glass ones under its root: ${chromeSeen}`);
      // Nor does Paradev's drag handling reach past its root: it answers a drag over TERMINAL, not one over the app's tab bar.
      await hover('[data-presets-bar] button[data-preset]');
      const dragInside = await js<boolean | null>(dragOverCancelled('[data-panel="terminal"] .paradev [data-presets-bar]'));
      const dragOutside = await js<boolean | null>(dragOverCancelled('[data-tab]'));
      if (dragInside !== true || dragOutside !== false) {
        throw new Fatal(`Paradev's drag backend is not scoped to its root: a drag over TERMINAL cancelled=${dragInside}, over the app tab bar cancelled=${dragOutside}`);
      }
      // The smoke run must not be able to start an agent from the bar.
      if (chrome.presets.some((p) => p.id !== 'shell' && !p.disabled)) {
        throw new Fatal(`an agent preset is enabled in the smoke run: ${chromeSeen}`);
      }

      // A menu mounts on <body>, outside Paradev's root; its tokens have to reach it there.
      if (!(await js<boolean>(OPEN_ADD_TAB_MENU))) throw new Error('no "+" in the tab bar');
      let menuSeen = '';
      const menu = await waitFor(
        'the add-tab menu',
        async () => {
          const m = await js<MenuOnBody | null>(ADD_TAB_MENU);
          menuSeen = JSON.stringify(m);
          return m && m.items.length >= 2 ? m : null;
        },
        5_000,
      );
      // The glass layer and ink, the kit's sans UI font (not the terminals' mono) and Tailwind's text-sm on the items.
      const themed =
        menu.background === menu.glassLayer &&
        menu.color === menu.glassInk &&
        menu.fontFamily.includes('sans-serif') &&
        !menu.fontFamily.includes('JetBrains') &&
        menu.itemFontSize === '14px';
      if (!themed || menu.items[0] !== `Terminal${process.platform === 'darwin' ? '⌘T' : 'Ctrl+T'}`) {
        throw new Fatal(`the add-tab menu is not drawn in glass: ${menuSeen}`);
      }
      await js(CLOSE_MENU);
      await waitFor('the add-tab menu to close', async () => (await js<MenuOnBody | null>(ADD_TAB_MENU)) === null, 5_000);
      await smokeAde(wc);
      ctx.send({ type: 'terminal-settings' });
      await waitFor('Cmd+, to open Terminal settings', () => js<boolean>(`!!document.querySelector('[data-settings-page="terminal"]')`), 2_000);
      await settle(120);
      await capture('terminal-settings');
      await js(`document.querySelector('[data-settings-close]').click()`);
      await waitFor('Back to restore the same shell and keyboard focus', async () =>
        await js<boolean>(`!document.querySelector('[data-settings-popup]')`) && (await js<string | null>(FOCUSED_SESSION)) === id, 2_000);
      for (const [trigger, popup] of [
        ['[data-settings-trigger]', '[data-settings-popup]'],
        ['[data-usage-trigger]', '[data-usage-popup]'],
        ['[data-machine-picker="vm"]', '[data-machine-menu="vm"]'],
        ['[data-machine-picker="sandbox"]', '[data-machine-menu="sandbox"]'],
        ['[data-panel="terminal"] [aria-label="Terminal presets"]', '[data-preset-options]'],
      ]) {
        await js(`document.querySelector('${trigger}').click()`);
        await waitFor('settings to open', () => js<boolean>(`!!document.querySelector('${popup}')`), 2_000);
        ctx.send({ type: 'close-terminal' });
        await waitFor('Cmd+W to dismiss ' + popup, () => js<boolean>(`!document.querySelector('${popup}')`), 2_000);
        if (!(await js<PaneOnScreen[]>(PANES_ON_SCREEN)).some(p => p.id === id)) throw new Error('Settings closed the shell');
      }

      await waitFor('the shell to print anything', () => ctx.ptyOutput(id).length > 0, 20_000);
      await js(`window.founderos.pty.write(${JSON.stringify(id)}, ${JSON.stringify('echo smoke-ok\r')}), true`);
      await waitFor('"smoke-ok" from the shell', () => hasOutputLine(ctx.ptyOutput(id), 'smoke-ok'), 20_000);
      await waitFor('"smoke-ok" on screen', () => js<boolean>(rowOnScreen(id, 'smoke-ok')), 5_000);

      // Split right: a second shell beside the first, both laid out and refitted.
      ctx.send({ type: 'split-terminal', direction: 'right' });
      let seen = '';
      const [left, right] = await waitFor(
        'two terminals side by side',
        async () => {
          const panes = await js<PaneOnScreen[]>(PANES_ON_SCREEN);
          seen = JSON.stringify(panes);
          const [a, b] = panes;
          if (panes.length !== 2 || !a || !b) throw new Error(`${panes.length} started terminal(s) on screen`);
          const sized = panes.every((p) => p.width > 0 && p.height > 0 && p.gridWidth > 0);
          const beside = a.right <= b.left && Math.abs(a.top - b.top) < 1;
          const refitted = panes.every((p) => p.gridWidth <= p.width + 1);
          if (!sized || !beside || !refitted || a.id !== id || !b.marked || a.marked) throw new Error(seen);
          return [a, b] as const;
        },
        15_000,
      );
      const second = right.id;
      await waitFor('the second shell to print anything', () => ctx.ptyOutput(second).length > 0, 20_000);
      await js(`window.founderos.pty.write(${JSON.stringify(second)}, ${JSON.stringify('echo split-ok\r')}), true`);
      await waitFor('"split-ok" from the second shell', () => hasOutputLine(ctx.ptyOutput(second), 'split-ok'), 20_000);
      await waitFor(
        '"smoke-ok" and "split-ok" on screen, one in each pane',
        async () => (await js<boolean>(rowOnScreen(id, 'smoke-ok'))) && (await js<boolean>(rowOnScreen(second, 'split-ok'))),
        5_000,
      );
      if (hasOutputLine(ctx.ptyOutput(id), 'split-ok')) throw new Error('"split-ok" went to the first pane, not the new one');

      // The pane a split adds takes the keyboard; Previous Pane and Next Pane hand it over and back.
      const focused = (what: string, session: string) =>
        waitFor(
          what,
          async () => {
            const panes = await js<PaneOnScreen[]>(PANES_ON_SCREEN);
            const marked = panes.filter((p) => p.marked).map((p) => p.id);
            return (await js<string | null>(FOCUSED_SESSION)) === session && marked.length === 1 && marked[0] === session;
          },
          5_000,
        );
      await focused('the new pane to have the keyboard', second);
      ctx.send({ type: 'focus-pane', step: 'previous' });
      await focused('Previous Pane to give the first pane the keyboard', id);
      ctx.send({ type: 'focus-pane', step: 'next' });
      await focused('Next Pane to give it back to the second', second);

      // Each pane has Paradev's header; the tab is named after its focused pane.
      const split = await js<ParadevChrome | null>(PARADEV_CHROME);
      if (!split || split.tabs !== 1 || split.paneHeaders.length !== 2 || !split.paneHeaders.every((h) => h.height === 28 && h.split && h.close)) {
        throw new Error(`after the split: ${JSON.stringify(split)}`);
      }

      // Both terminals on show again, as they were: same sessions, same size, same text.
      // `gridSlack`: how far a terminal's grid may be off, in px. Nothing refits a parked terminal, so by
      // default none; a pane that was resized and came back may land one column over at the same width.
      const asTheyWere = (what: string, gridSlack = 1) =>
        waitFor(
          what,
          async () => {
            const panes = await js<PaneOnScreen[]>(PANES_ON_SCREEN);
            seen = `${JSON.stringify(panes)}; they were ${left.width} and ${right.width} px wide, grids ${left.gridWidth} and ${right.gridWidth}`;
            const [a, b] = panes;
            if (panes.length !== 2 || !a || !b) throw new Error(`${panes.length} terminal(s) on screen`);
            const same =
              a.id === id &&
              b.id === second &&
              Math.abs(a.width - left.width) < 1 &&
              Math.abs(b.width - right.width) < 1 &&
              Math.abs(a.gridWidth - left.gridWidth) < gridSlack &&
              Math.abs(b.gridWidth - right.gridWidth) < gridSlack;
            if (!same) throw new Error(seen);
            return (await js<boolean>(rowOnScreen(id, 'smoke-ok'))) && (await js<boolean>(rowOnScreen(second, 'split-ok')));
          },
          15_000,
        );
      const known = new Set([id, second]);
      // A terminal opened in Terminal and shown on the canvas is still one shell.
      const pane = await js<string>(`document.querySelector('[data-session-id="${id}"]').closest('[data-pane-id]').dataset.paneId`);
      ctx.send({ type: 'select-tab', tab: 'build' });
      await waitFor('the existing split in the Build sidebar', () => js<boolean>(`
        !!document.querySelector('[data-session-row="${pane}"] [draggable=true]')?.getClientRects().length`), 5_000);
      await js(`document.querySelector('[data-session-row="${pane}"] [draggable=true]').click()`);
      await waitFor('the original shell and its text in Build', async () =>
        await js<boolean>(`!!document.querySelector('[data-space-terminal="${pane}"] [data-session-id="${id}"]')`) &&
        await js<boolean>(rowOnScreen(id, 'smoke-ok')), 5_000);
      await js(`document.querySelector('[data-space-terminal="${pane}"]').closest('[data-tile]').querySelector('[data-tile-close]').click()`);
      await waitFor('the split still listed after closing the card', () => js<boolean>(`
        !document.querySelector('[data-space-terminal="${pane}"]') && !!document.querySelector('[data-session-row="${pane}"]')`), 3_000);
      ctx.send({ type: 'select-tab', tab: 'terminal' });
      await asTheyWere('both splits after returning from Build', ONE_COLUMN);

      /** The terminals on show, once there are `count` of them and none is one already seen. */
      const fresh = (what: string, count: number, besides: string[] = []) =>
        waitFor(
          what,
          async () => {
            const panes = await js<PaneOnScreen[]>(PANES_ON_SCREEN);
            const added = panes.filter((p) => !known.has(p.id) && !besides.includes(p.id));
            return panes.length === count + besides.length && added.length === count ? added : null;
          },
          15_000,
        );

      // Another workspace has its own tabs; coming back finds both terminals
      // as they were, still taking input.
      let roundTrip = 'one workspace';
      const other = split.workspaces.find((w) => !w.current);
      if (other) {
        await js(selectWorkspace(other.id));
        const [elsewhere] = await fresh(`the ${other.id} workspace's own shell`, 1);
        if (!elsewhere) throw new Error('no shell in the other workspace');
        known.add(elsewhere.id);
        await js(selectWorkspace('home'));
        await asTheyWere('both terminals back from the other workspace, as they were');
        await js(`window.founderos.pty.write(${JSON.stringify(id)}, ${JSON.stringify('echo back-ok\r')}), true`);
        await waitFor('"back-ok" from the first shell', () => hasOutputLine(ctx.ptyOutput(id), 'back-ok'), 20_000);
        await waitFor('"back-ok" on screen', () => js<boolean>(rowOnScreen(id, 'back-ok')), 5_000);
        roundTrip = `${other.id} workspace opened ${elsewhere.id} and back, both still running`;
      }

      // A second tab hides the first, whose terminals keep running. Closing a
      // pane ends its shell; closing the tab ends the shells of what is left
      // in it; the first tab comes back as it was.
      await js(WATCH_EXITS);
      ctx.send({ type: 'new-terminal' });
      const [third] = await fresh('a shell in a second tab', 1);
      if (!third) throw new Error('no shell in the second tab');
      known.add(third.id);
      await js(`window.founderos.pty.write(${JSON.stringify(id)}, ${JSON.stringify('echo hidden-ok\r')}), true`);
      await waitFor('"hidden-ok" from the shell in the hidden tab', () => hasOutputLine(ctx.ptyOutput(id), 'hidden-ok'), 20_000);
      ctx.send({ type: 'split-terminal', direction: 'down' });
      const [fourth] = await fresh('a second shell in the second tab', 1, [third.id]);
      if (!fourth) throw new Error('no second shell in the second tab');
      known.add(fourth.id);
      ctx.send({ type: 'close-terminal' }); // the focused pane: the one the split added
      await waitFor(`${fourth.id} to end with its pane`, () => js<boolean>(hasExited(fourth.id)), 10_000);
      const alone = await js<PaneOnScreen[]>(PANES_ON_SCREEN);
      if (alone.length !== 1 || alone[0]?.id !== third.id || (await js<boolean>(hasExited(third.id)))) {
        throw new Error(`closing one pane did not leave exactly its neighbour running: ${JSON.stringify(alone)}`);
      }
      // Tabs reorder by dragging: the second tab, dropped on the left edge of the first, becomes the first.
      if (!(await js<boolean>(MARK_LAST_TAB)) || (await js<number>(MARKED_TAB_INDEX)) !== 1) throw new Error('the second tab is not second in the tab bar');
      if (!(await js<boolean>(DRAG_MARKED_TAB_TO_FRONT))) throw new Error('nothing to drag in the tab bar');
      await waitFor('the dragged tab to stand first', async () => (await js<number>(MARKED_TAB_INDEX)) === 0, 5_000);
      const afterDrag = await js<PaneOnScreen[]>(PANES_ON_SCREEN);
      if (afterDrag.length !== 1 || afterDrag[0]?.id !== third.id) throw new Error(`reordering tabs changed what is on show: ${JSON.stringify(afterDrag)}`);

      if (!(await js<boolean>(CLOSE_MARKED_TAB))) throw new Error('no close button on the second tab');
      await waitFor(`${third.id} to end with its tab`, () => js<boolean>(hasExited(third.id)), 10_000);
      await asTheyWere('both terminals back from the hidden tab, as they were');
      await waitFor('"hidden-ok" on screen', () => js<boolean>(rowOnScreen(id, 'hidden-ok')), 5_000);
      if ((await js<boolean>(hasExited(id))) || (await js<boolean>(hasExited(second)))) {
        throw new Error('a terminal of the first tab ended while its tab was hidden');
      }
      const tabsLeft = (await js<ParadevChrome | null>(PARADEV_CHROME))?.tabs;
      if (tabsLeft !== 1) throw new Error(`${tabsLeft} tabs left after closing the second`);
      const closing = `a second tab was dragged to the front, its panes closed and ${fourth.id}, ${third.id} ended, ${id} ran on while hidden`;

      // The side panel opens from the toolbar and takes its room from the
      // panes, which refit; closed again, they are as they were.
      if (!(await js<boolean>(TOGGLE_RIGHT_PANEL))) throw new Error('no side panel button in the toolbar');
      const panelWidth = await waitFor(
        'the side panel to open and the panes to refit',
        async () => {
          const width = await js<number>(RIGHT_PANEL_WIDTH);
          const panes = await js<PaneOnScreen[]>(PANES_ON_SCREEN);
          seen = JSON.stringify({ width, panes });
          const [a, b] = panes;
          if (width < 100 || panes.length !== 2 || !a || !b) return null;
          const narrower = a.width + b.width < left.width + right.width - width / 2;
          const refitted = panes.every((p) => p.gridWidth > 0 && p.gridWidth <= p.width + 1);
          return a.id === id && b.id === second && narrower && refitted ? width : null;
        },
        10_000,
      );
      await js(TOGGLE_RIGHT_PANEL);
      await waitFor('the side panel to close', async () => (await js<number>(RIGHT_PANEL_WIDTH)) === 0, 5_000);
      await asTheyWere('both terminals as they were once the side panel closed', ONE_COLUMN);
      await smokeRightPanel(wc, ctx);
      await smokeSidebar(ctx);
      await settle(300);
      return `Paradev tab bar, presets bar (${chrome.presets.map((p) => p.label).join(', ')}) and pane headers drawn; ${id} printed smoke-ok; split right, ${second} printed split-ok (panes ${Math.round(left.width)} and ${Math.round(right.width)} px wide), keyboard followed Previous and Next Pane; ${roundTrip}; ${closing}; side panel opened ${Math.round(panelWidth)} px wide and closed`;
    }),
  );

  steps.push(
    await step('apps', async () => {
      // A saved opt-in from an older build must not bring back a second list.
      await js("localStorage.setItem('founderos.apps.os-nav', '1')");
      ctx.send({ type: 'open-app', route: '/finances' });
      const guest = await waitFor('the APPS webview', () => ctx.guest(), 15_000);
      // Visibility and a populated DOM don't guarantee the guest was composited.
      const paintedApp = async () => {
        const corner = await js<{x:number; y:number}>(`(() => {
          const r = document.querySelector('.apps-view webview').getBoundingClientRect();
          return {x:Math.ceil(r.x)+12,y:Math.ceil(r.y)+12};
        })()`);
        const pixels = (await wc.capturePage({ ...corner, width:320, height:218 })).toBitmap();
        let contrast = 0;
        for (let i = 2; i + 16 < pixels.length; i+=4) if (Math.abs(pixels[i]! - pixels[i+16]!) > 80) contrast++;
        if (contrast < 60) {
          const state = await guest.executeJavaScript(`[document.visibilityState, document.body.innerText.length,innerWidth,innerHeight]`);
          ctx.log(`smoke: Guest paint ${contrast}, window ${ctx.win.isVisible()}, webview ${JSON.stringify(state)}`);
        }
        return contrast >= 60;
      };
      const load = await waitFor(
        '/finances to load',
        () => {
          const l = ctx.guestLoad(guest.id);
          if (l?.error) throw new Fatal(`${l.url}: ${l.error}`);
          if (!l || guest.isLoading()) return null;
          return new URL(l.url).pathname === '/finances' ? l : null;
        },
        45_000,
      );
      if (load.code !== null && load.code >= 400) throw new Error(`${load.url} answered HTTP ${load.code}`);
      const page = await waitFor(
        'the page to render',
        async () => {
          const p = (await guest.executeJavaScript(
            `({ ready: document.readyState, title: document.title, chars: (document.body && document.body.innerText || '').length })`,
          )) as { ready: string; title: string; chars: number };
          return p.ready === 'complete' && p.chars > 0 ? p : null;
        },
        20_000,
      );
      const singleSidebar = () => waitFor(
        "FounderOS's own sidebar to be hidden",
        async () => {
          if (!await js<boolean>(`getComputedStyle(document.querySelector('.apps-view webview')).visibility === 'visible'`)) return false;
          const chrome = (await guest.executeJavaScript(
            `(() => {
              const aside = document.querySelector(${JSON.stringify(OS_SIDEBAR_SELECTOR)});
              const shell = document.querySelector('.os-shell');
              return {
                aside: !!aside,
                display: aside ? getComputedStyle(aside).display : null,
                margin: shell ? getComputedStyle(shell).marginLeft : null,
              };
            })()`,
          )) as { aside: boolean; display: string | null; margin: string | null };
          if (!chrome.aside) throw new Fatal(`no ${OS_SIDEBAR_SELECTOR} in the page: the root sidebar markup changed`);
          return chrome.display === 'none' && chrome.margin === '0px';
        },
        10_000,
      );
      await singleSidebar();
      await waitFor('visible app in the desktop', paintedApp, 5000);
      const desktopAccent = await js<string>("document.documentElement.style.getPropertyValue('--g-accent')");
      await waitFor('single desktop palette in Apps', () => guest.executeJavaScript(`(() => {
        const picker = document.querySelector('button[aria-label="Choose a theme"]');
        return (!picker || getComputedStyle(picker).display === 'none') &&
          getComputedStyle(document.documentElement).getPropertyValue('--desktop-accent').trim() === ${JSON.stringify(desktopAccent)} &&
          [document.documentElement, document.body].every(el => getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)');
      })()`), 5000);
      if (!await js<boolean>(`(() => {
        const pages = [...document.querySelectorAll('[data-app-route]')];
        return !document.querySelector('[data-os-nav]') &&
          !!document.querySelector('[data-app-route="/finances"][aria-current="page"] svg.lucide-wallet') &&
          pages.every(page => page.querySelector('svg[aria-hidden="true"]') && page.scrollWidth <= page.clientWidth);
      })()`)) throw new Error('Apps should have one rail of labeled icons with Finances selected');
      // The v3 operator renders the brand directly. Older operators need the inline replacement.
      const emblem = (what: string) =>
        waitFor(
          what,
          async () => {
            const branded = await guest.executeJavaScript(`(() => {
              const img = document.querySelector(${JSON.stringify(OS_MARK_SELECTOR)});
              if (img) return getComputedStyle(img).content.startsWith('url("data:image/png');
              const mark = document.querySelector('.os-shell img[data-l="OsMark"]');
              return mark ? mark.complete && mark.naturalWidth > 0 && decodeURIComponent(mark.src).includes('/brand/founderos-mark.png') : null;
            })()`);
            if (branded === null) throw new Fatal('The operator has no recognized brand image');
            return branded;
          },
          10_000,
        );
      await emblem('the FounderOS mark in Apps');
      const zoomed = (pct: number) => waitFor('embedded zoom ' + pct, () => js<boolean>(`
        document.querySelector('[data-app-zoom-reset]').textContent === '${pct}%' &&
        Math.abs(document.querySelector('.apps webview').getZoomFactor() - ${pct / 100}) < .001`), 4_000);
      await zoomed(90);
      await press('[data-app-zoom-out]');
      await zoomed(85);
      if (!await js<boolean>(`localStorage.getItem('founderos:apps:zoom') === '85'`)) throw new Error('Apps zoom did not persist');
      await press('[data-app-zoom-reset]');
      await zoomed(90);
      // Legacy links switch to Memory and keep the business page ready for the return.
      let replaced = false;
      const trackReturn = (e: {isMainFrame:boolean; isSameDocument:boolean}) => {
        if (e.isMainFrame && !e.isSameDocument) replaced = true;
      };
      guest.on('did-start-navigation', trackReturn);
      await guest.executeJavaScript(`history.pushState({}, '', ${JSON.stringify(KEEPS_OS_MARK_ROUTE)}), true`);
      await visible('[data-panel="memory"] [data-memory-atlas]');
      await press('[data-tab="apps"]');
      await waitFor('Finances after the Memory link', () => !guest.isLoading() && new URL(guest.getURL()).pathname === '/finances', 4_000);
      guest.off('did-start-navigation', trackReturn);
      if (replaced) throw new Error('Opening Memory from a page should preserve the original app document');
      await emblem('the FounderOS mark on the business page');
      await singleSidebar();
      const previous = await guest.executeJavaScript('performance.timeOrigin');
      ctx.send({ type: 'reload-app' });
      await waitFor('Finances to reload', async () =>
        !guest.isLoading() && (await guest.executeJavaScript('performance.timeOrigin')) !== previous, 45_000);
      await singleSidebar();

      await hover('[data-app-route]');
      if (!await js<boolean>(`getComputedStyle(document.querySelector('[data-app-card]')).position === 'absolute'`)) {
        throw new Error('the page shortcut moved out of its row');
      }
      // Customize Apps: the flyout and Settings edit the same live rail.
      const options = '[data-apps-options]';
      await js(`document.querySelector('[data-apps-customize]').click(), true`);
      const optionsFit = () => js<boolean>(`(() => {
        const box = document.querySelector('${options}')?.getBoundingClientRect();
        const footer = document.querySelector('[data-apps-settings]')?.getBoundingClientRect();
        return box && box.left >= document.querySelector('nav.rail').getBoundingClientRect().right &&
          box.right <= innerWidth && box.bottom <= innerHeight && box.top >= 0 && footer?.bottom <= box.bottom &&
          document.querySelectorAll('${options} [data-app-option] input[type="checkbox"]').length === ${OPERATOR_SECTIONS.flatMap(s => s.apps).length} &&
          ['/agents', '/org', '/skills', '/brain', '/personas', '/doctor', '/blueprint', '/usage', '/integrations', '/analytics']
            .every(route => !document.querySelector('[data-app-route="' + route + '"], [data-app-option="' + route + '"]'));
      })()`);
      await waitFor('Apps settings to fit beside the rail', optionsFit, 5_000);
      const webSettings = await guest.executeJavaScript('!!document.querySelector(\'button[aria-label="App settings"]\')');
      const bounds = ctx.win.getBounds();
      try {
        ctx.win.setSize(1024, 640);
        await waitFor('the last app and settings shortcut at minimum size', async () =>
          await optionsFit() && await js<boolean>(`(() => {
            if (innerWidth > 1024) return false;
            const last = document.querySelector('[data-app-option="/adpilot"]');
            last.scrollIntoView({ block: 'nearest' });
            return last.getBoundingClientRect().bottom <= document.querySelector('[data-apps-settings]').getBoundingClientRect().top;
          })()`), 3_000);
        await settle(180);
        await capture('apps-compact');
        if (webSettings) {
          // Exercise the standalone sidebar in the narrow guest, then restore embedded mode.
          await guest.executeJavaScript(`
            document.querySelector('${OS_SIDEBAR_SELECTOR}').style.setProperty('display', 'flex', 'important');
            window.dispatchEvent(new Event('conductor:open'));
            document.querySelector('button[aria-label="App settings"]').click(); true`);
          await settle(550);
          const reachable = await guest.executeJavaScript(`(() => {
            const check = document.querySelector('#app-settings input');
            const box = check.getBoundingClientRect();
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            check.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            return hit === check;
          })()`);
          await settle(100);
          const keptDock = await guest.executeJavaScript(`
            !document.querySelector('#app-settings') && !!document.querySelector('aside.right-0[aria-hidden="false"]')`);
          if (!reachable || !keptDock) throw new Error(`Checklist above chat: ${reachable}, Escape kept chat open: ${keptDock}`);
          await guest.executeJavaScript(`
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            document.querySelector('${OS_SIDEBAR_SELECTOR}').style.removeProperty('display'); true`);
        }
      } finally {
        ctx.win.setBounds(bounds);
      }
      await waitFor('Apps settings to stay open on resize', optionsFit, 3_000);
      await js(`document.querySelector('${options} [data-app-option="/trading"] input[type="checkbox"]').click(), true`);
      await js(`(() => {
        const input = document.querySelector('${options} [data-app-option="/finances"] input[type="text"]');
        input.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Money');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.blur();
        return true;
      })()`);
      const railShows = (trading: boolean, finances: string) => js<boolean>(`(() => {
        const row = document.querySelector('[data-app-route="/finances"]');
        return !!document.querySelector('[data-app-route="/trading"]') === ${trading} && row?.textContent.trim() === ${JSON.stringify(finances)};
      })()`);
      await waitFor('the rail to drop Trading and call Finances "Money"', () => railShows(false, 'Money'), 5_000);
      await settle(300);
      await capture('apps-customize');
      if (webSettings) {
        await guest.executeJavaScript("window.dispatchEvent(new KeyboardEvent('keydown', { key: '9' }))");
        await waitFor('digit 9 in the guest to skip hidden Trading', () => new URL(guest.getURL()).pathname.endsWith('/clients'), 8_000);
      }
      await js(`document.querySelector('[data-apps-settings]').click()`);
      const apps = '[data-settings-page="apps"]';
      await waitFor('the same choices in full Apps settings', () => js<boolean>(`
        !document.querySelector('${options}') &&
        document.querySelector('${apps} [data-app-option="/trading"] input[type="checkbox"]')?.checked === false &&
        document.querySelector('${apps} [data-app-option="/finances"] input[type="text"]')?.value === 'Money'`), 3_000);
      await settle(180);
      await capture('apps-settings');
      if (!await js<boolean>(`getComputedStyle(document.querySelector('.apps webview')).visibility === 'hidden'`)) {
        throw new Error('the web page is still visible through Settings');
      }
      await js(`[...document.querySelectorAll('${apps} button')].find(b => b.textContent.trim() === 'Reset').click(), true`);
      await waitFor('Reset to bring the rail back', () => railShows(true, 'Finances'), 5_000);
      await js(`document.querySelector('[data-settings-area="system"]').click()`);
      await waitFor('Connections and Analytics inside System', () => js<boolean>(`
        ['/integrations', '/analytics'].every(route =>
          document.querySelector('[data-settings-page="system"] [data-settings-route="' + route + '"]'))`), 3_000);
      await settle(180);
      await capture('system-settings');
      await js(`document.querySelector('[data-settings-route="/integrations"]').click()`);
      await waitFor('Settings to close and restore the web page', async () => await js<boolean>(`
        !document.querySelector('[data-settings-popup]') && getComputedStyle(document.querySelector('.apps webview')).visibility === 'visible'`) &&
        new URL(guest.getURL()).pathname.endsWith('/integrations'), 25_000);
      await js(`document.querySelector('[data-app-route="/finances"]').click()`);
      await waitFor('Finances to return after visiting System', () =>
        !guest.isLoading() && new URL(guest.getURL()).pathname.endsWith('/finances'), 25_000);

      const pref = await guest.executeJavaScript('document.documentElement.dataset.theme');
      await press('[data-settings-trigger]');
      await visible('[data-settings-area="system"]');
      await press('[data-settings-area="system"]');
      await visible('#window-transparency');
      await loadThemePhoto();
      const sampled = await js<string>(accent);
      const matchesDesktop = (color:string) => guest.executeJavaScript(`
        getComputedStyle(document.documentElement).getPropertyValue('--desktop-accent').trim() === ${JSON.stringify(color)} &&
        document.documentElement.dataset.theme === ${JSON.stringify(pref)} &&
        !localStorage.getItem('founderos.window.photo')`);
      await waitFor('photo tint in an already open app', () => matchesDesktop(sampled), 3000);
      await press('[data-settings-close]');
      await singleSidebar();
      await waitFor('visible app over the wallpaper', paintedApp, 5000);
      await settle(350);
      await capture('apps-photo');
      await press('[data-app-route="/social"]');
      await waitFor('Social over the wallpaper', () =>
        !guest.isLoading() && new URL(guest.getURL()).pathname === '/social', 30_000);
      await singleSidebar();
      await zoomed(90);
      const glassSurface = (selector: string, palette = false) => guest.executeJavaScript(`(() => {
        const tile = document.querySelector(${JSON.stringify(selector)});
        if (!tile) return false;
        const s = getComputedStyle(tile);
        const frosted = s.backdropFilter.includes('blur') || matchMedia('(prefers-reduced-transparency: reduce)').matches;
        const v3 = tile.matches('.glass-face, .glass-face--strong');
        return s.boxShadow.includes('inset') && (v3 ? frosted : s.backgroundImage.includes('linear-gradient') && (${!palette} || frosted));
      })()`);
      await waitFor('Social cards on glass', () => glassSurface('.rise.bg-os-surface, .l-rise-card.glass-face'), 5_000);
      await settle(500);
      await fs.writeFile(path.join(ctx.dir, 'social.png'), (await wc.capturePage()).toPNG());
      await guest.executeJavaScript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',metaKey:true,cancelable:true}))");
      await waitFor('the glass command palette', () =>
        glassSurface('.rounded-tile[data-spot], .glass-face--strong[aria-label="Command palette"]', true), 4_000);
      await settle(350);
      await fs.writeFile(path.join(ctx.dir, 'apps-palette.png'), (await wc.capturePage()).toPNG());
      await guest.executeJavaScript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
      await press('[data-app-route="/finances"]');
      await waitFor('Finances after Social', () =>
        !guest.isLoading() && new URL(guest.getURL()).pathname === '/finances', 30_000);
      await singleSidebar();
      await press('[data-settings-trigger]');
      await visible('[data-settings-area="system"]');
      await press('[data-settings-area="system"]');
      await visible('[data-theme-reset]');
      await press('[data-theme-reset]');
      await press('[aria-label="Reset transparency"]');
      await waitFor('FounderOS default in Apps', () => matchesDesktop(desktopAccent), 3000);
      await press('[data-settings-close]');
      await singleSidebar();

      const card = await smokePageCard(wc);
      await waitFor('app content after returning from Build', paintedApp, 5000);
      await sleep(1500); // client-side data and fonts
      return `${load.url} HTTP ${load.code ?? '?'}, "${page.title}", ${page.chars} chars of text, own sidebar hidden, FounderOS mark, saved app zoom, glass Social and command palette, Memory links, Customize Apps hides, renames and resets; ${card}`;
    }),
  );

  const summary = summarizeSmoke(steps, {
    startedAt,
    finishedAt: Date.now(),
    baseUrl: ctx.baseUrl,
    versions: ctx.versions,
  });
  await fs.writeFile(path.join(ctx.dir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  return summary;
}
