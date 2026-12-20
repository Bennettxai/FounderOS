/**
 * The smoke run's checks of the Space, BUILD's canvas of cards: what it
 * draws at start, the main sidebar folding BUILD's layer, a card filling the
 * Space and going back, a message sent from the bar at the bottom, a card
 * added from the sidebar and closed, and the view controls; and, from APPS,
 * a FounderOS page sent over as a card. Driven through the page's own DOM,
 * like the rest of the smoke run; nothing here takes the pointer or the
 * keyboard.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { WebContents } from 'electron';
import { CH } from '../shared/channels';
import type { OptimalMapResult } from '../shared/optimal-map';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// The public demo exposes aggregate usage only. Exercise the daily view without reading an operator's accounts.
export async function smokeUsage() {
  const generatedAt = new Date().toISOString();
  const days = [{ day: generatedAt.slice(0, 10), in: 40, out: 15, cacheRead: 30, cacheWrite: 20 }];
  const official = { weekly: { usedPercent: 14, resetsAt: null } };
  return Response.json({ generatedAt, claude: { plan: 'Sample', days, official }, codex: null, ollama: null });
}

export async function smokeOptimalMap(): Promise<OptimalMapResult> {
  const nodes = ['Release brief', 'Prototype', 'Review', 'Test notes', 'Launch'].map((title, i) => ({
    title, folder: 'Development', id: String(i),
  }));
  const library = [
    ['Product', 'Engineering', 'Architecture', 'Releases', 'Features', 'Changelog', 'Issues'],
    ['Company library', 'Research', 'Onboarding', 'Interviews', 'Guides', 'Experiments', 'Insights'],
    ['Growth', 'Outreach', 'Leads', 'Campaigns', 'Metrics'],
    ['Directory', 'People', 'Offers', 'Tools', 'Teams'],
    ['Studio', 'Planning', 'Recordings', 'Briefs'],
    ['Finance', 'Statements', 'Invoices'], ['Design', 'Brand', 'Assets'],
    ['Partners', 'Pitch decks', 'Notes'], ['Operations', 'Daily'],
  ].map(([name, ...topics], index) => {
    const total = [1750, 1450, 380, 130, 90, 20, 17, 7, 6][index]!;
    const items = Array.from({length: total}, (_, i) => ({
      id: index + ':' + i, folder: topics[i % topics.length]!, title: topics[i % topics.length]! + ' ' + (i + 1),
      ...(name === 'Finance' && i % 2 === 0 && i <= 6 ? {
        path: 'Statements/' + ['2026/Costs.xlsx', '2026/Budget.csv', '2026/Notes.md', '2025/Costs.xlsx'][i/2],
        kind: i === 4 ? 'markdown' as const : 'document' as const,
      } : {}),
    }));
    const edges = items.slice(1).flatMap((m, i) => i % 67 === 0 ? [] :
      Array.from({length: 1 + i % Math.min(i+1, 4)}, (_, j) => ({
        source: items[Math.floor(i / (7 + j * 17)) + j]!.id, target: m.id,
      })));
    return { name: name!, nodes: items, edges, total };
  });
  return {
    ok: true, fetchedAt: new Date().toISOString(), partial: false,
    workspaces: [{ name: 'Test project', total: nodes.length, nodes,
      edges: nodes.slice(1).map(n => ({ source: '0', target: n.id })) }, ...library],
  };
}

// Device discovery is deterministic in smoke. Main still denies every external attach, create and close.
export const smokeDevices = {
  hosts: async () => ({
    ok: true as const, hosts: [
      { id: 'mac', name: 'Founder MacBook', local: true, online: true },
      { id: 'mini', name: 'Founder Mac mini', local: false, online: true },
      { id: 'studio', name: 'Mac Studio', local: false, online: false },
    ],
  }),
  remote: async () => ({
    ok: true as const, projects: [{
      name: 'FounderOS', id: 'project', workspaces: [{
        id: 'remote', name: 'Desktop', projectId: 'project', projectName: 'FounderOS', type: 'worktree',
        path: '/remote', exists: true, lastActivityAt: null, branch: 'desktop',
      }],
    }],
    terminals: ['alpha', 'beta'].map(id => ({
      terminalId: id, workspaceId: 'remote', title: id === 'alpha' ? 'Shell' : 'Claude', agent: null, state: 'idle',
    })),
  }),
};

type SpaceSeen = {
  tiles: Array<{ id: string; kind: string; expanded: boolean; focused: boolean; title: string }>;
  zoom: number;
  zoomLabel: string;
  status: string | null;
  sidebar: boolean;
  dock: boolean;
  /** The main sidebar, with BUILD as the open screen. */
  nav: boolean;
  /** FounderOS pages listed anywhere on the page. */
  modules: number;
  /** The page itself paints nothing, so a see-through window shows the desktop; .app lays the veil. */
  pageBackground: string;
  veil: string;
  ground: string | null;
};

const SPACE = `(() => {
  const space = document.querySelector('[data-space]');
  if (!space) return null;
  const app = document.querySelector('.app');
  return {
    tiles: [...space.querySelectorAll('[data-tile]')].map((t) => ({
      id: t.getAttribute('data-tile'),
      kind: t.getAttribute('data-tile-kind'),
      expanded: t.hasAttribute('data-expanded'),
      focused: t.hasAttribute('data-focused'),
      title: t.querySelector('[data-tile-title]')?.textContent ?? '',
    })),
    zoom: Number(space.getAttribute('data-space-zoom')),
    zoomLabel: document.querySelector('[data-space-zoom-label]')?.textContent?.trim() ?? '',
    status: document.querySelector('[data-space-status]')?.getAttribute('data-space-status') ?? null,
    sidebar: !!document.querySelector('[data-space-sidebar]')?.getClientRects().length,
    dock: !!document.querySelector('[data-dock] [data-dock-input]'),
    nav: !!document.querySelector('[data-main-nav] [data-tab="build"][data-tab-selected]'),
    modules: document.querySelectorAll('[data-app-route], [data-app-card]').length,
    pageBackground: getComputedStyle(document.body).backgroundColor + ' / ' + getComputedStyle(document.documentElement).backgroundColor,
    veil: app ? getComputedStyle(app).backgroundColor : '',
    ground: document.documentElement.getAttribute('data-ground'),
  };
})()`;

const click = (selector: string) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el || el.disabled) return false;
  el.click();
  return true;
})()`;

const DOCK_MESSAGE = 'Say hello from the bar.';

// React reads a textarea through its value setter, so type the way the DOM does.
const DOCK_TYPE = `(() => {
  const input = document.querySelector('[data-dock-input]');
  if (!input) return 'the bar has no input';
  if (input.disabled) return 'the input in the bar is disabled: ' + (input.getAttribute('title') ?? '');
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(DOCK_MESSAGE)});
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return null;
})()`;

type DockSeen = { running: boolean; user: string | null; answer: string; cardMessages: number };

const DOCK = `(() => {
  const dock = document.querySelector('[data-dock]');
  return {
    running: dock?.getAttribute('data-dock-running') === 'true',
    user: document.querySelector('[data-dock-user]')?.textContent ?? null,
    answer: document.querySelector('[data-dock-answer]')?.textContent?.trim() ?? '',
    cardMessages: document.querySelectorAll('[data-tile-kind="chat"] .msg-user').length,
  };
})()`;

export type SpaceSmoke = {
  /** Run once the Space is up and the chat card fills it; the chat's own checks go here. */
  whileChatExpanded(): Promise<string>;
};

/** The page, driven through its DOM. */
function drive(wc: WebContents) {
  const js = <T>(code: string): Promise<T> => wc.executeJavaScript(code, true) as Promise<T>;
  const until = async <T>(what: string, probe: () => Promise<T | null | false>, timeoutMs: number): Promise<T> => {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const v = await probe();
      if (v != null && v !== false) return v;
      if (Date.now() > end) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
      await sleep(60);
    }
  };
  const seen = async () => {
    const s = await js<SpaceSeen | null>(SPACE);
    if (!s) throw new Error('the Space is not on the page');
    return s;
  };
  const press = async (what: string, selector: string) => {
    if (!(await js<boolean>(click(selector)))) throw new Error(`could not press ${what} (${selector})`);
  };
  return { js, until, seen, press };
}

const PAGES = `(() => ({
  build: !!document.querySelector('[data-main-nav] [data-tab="build"][data-tab-selected]'),
  apps: !!document.querySelector('[data-main-nav] [data-tab="apps"][data-tab-selected]'),
  rail: document.querySelectorAll('[data-panel="apps"] [data-app-route]').length,
  cards: document.querySelectorAll('[data-tile-kind="page"]').length,
  loaded: document.querySelectorAll('[data-tile-kind="page"] [data-page-route]:not([data-page-loading])').length,
}))()`;
type PagesSeen = { build: boolean; apps: boolean; rail: number; cards: number; loaded: number };

/**
 * Run with APPS on show. A row's card button puts its page on the Space and
 * opens BUILD; asking again brings that card forward instead of adding one;
 * closing it leaves none. Ends back on APPS.
 */
export async function smokePageCard(wc: WebContents): Promise<string> {
  const { js, until, press } = drive(wc);
  const pages = () => js<PagesSeen>(PAGES);
  const toApps = async () => {
    await press('Apps in the main sidebar', '[data-main-nav] [data-tab="apps"]');
    await until('APPS and its list of pages', async () => {
      const p = await pages();
      return p.apps && p.rail > 0;
    }, 5_000);
  };
  const before = await pages();
  if (!before.apps || before.rail === 0) throw new Error(`APPS and its list of pages are not on show: ${JSON.stringify(before)}`);

  await press('a page\'s card button in APPS', '[data-app-card="/"]');
  await until('BUILD to open with the page as a card, loaded', async () => {
    const p = await pages();
    return p.build && p.cards === before.cards + 1 && p.loaded === p.cards;
  }, 30_000);
  await toApps();
  await press('the same page\'s card button', '[data-app-card="/"]');
  await until('BUILD to open again', async () => (await pages()).build, 5_000);
  await sleep(150);
  const again = await pages();
  if (again.cards !== before.cards + 1) throw new Error(`asking for a page that is already on the Space left ${again.cards} page cards`);
  await press('the page card\'s close button', '[data-tile-kind="page"] [data-tile-close]');
  await until('the page card to close', async () => (await pages()).cards === before.cards, 3_000);
  await toApps();
  return 'a page sent from APPS to the Space as a card (once, however often asked) and closed';
}

async function smokeChatTabs(wc: WebContents, shot: (name: string) => Promise<void>, ids: string[]) {
  const { js, until, press } = drive(wc);
  const frame = '[data-tile-kind="terminal"]:not([hidden])';
  const tabs = frame + ' [data-chat-tab]';
  const count = (sel: string) => js<number>(`document.querySelectorAll('${sel}').length`);
  const grouped = async () => await count(frame) === 1 && await count(tabs) === 3;
  const drag = (from: string, to?: string, mode: 'drag' | 'cancel' | 'quick' = 'drag', fraction = .5) => js(`(() => {
    const el = document.querySelector('${from}');
    const rect = el.getBoundingClientRect();
    const area = document.querySelector('[data-space]').getBoundingClientRect();
    const dest = ${to ? `document.querySelector('${to}').getBoundingClientRect()` : 'null'};
    const x = dest ? dest.x + dest.width * ${fraction} : area.x + area.width * .75;
    const y = dest ? dest.y + dest.height / 2 : area.y + area.height * .58;
    const fire = (type, clientX, clientY, target = el) => target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 79, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY,
    }));
    fire('pointerdown', rect.x + rect.width/2, rect.y + rect.height/2);
    // On macOS a quick pull can arrive as just down on the tab and up over the canvas.
    if (${mode !== 'quick'}) fire('pointermove', x, y);
    fire('${mode === 'cancel' ? 'pointercancel' : 'pointerup'}', x, y, ${mode === 'quick'} ? document.elementFromPoint(x,y) : el);
  })()`);
  const fromSidebar = (panel: string, pane: string, to: string) => js(`(() => {
    const button = document.querySelector('${panel} [data-session-row="${pane}"] [draggable=true]');
    const target = document.querySelector('${to}');
    if (!button || !target) throw new Error('Missing workspace drag source or tab slot');
    const box = target.getBoundingClientRect();
    const dataTransfer = new DataTransfer();
    const ev = type => new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: box.x + 5, clientY: box.y + box.height/2 });
    button.dispatchEvent(ev('dragstart'));
    if (target.dispatchEvent(ev('dragover'))) throw new Error('Cannot drop a workspace session on this pane');
    target.dispatchEvent(ev('drop'));
    button.dispatchEvent(ev('dragend'));
  })()`);
  const controls = '[data-build] [data-group-chats]';
  await drag(frame + ':nth-of-type(2) [data-tile-bar]', frame + ':first-of-type [data-tile-bar]');
  await until('join just two of the stacked chats', async () => await count(frame) === 2 && await count(tabs) === 3, 2_000);
  await press('return to three columns', '[data-build] [data-stack-three]');
  await until('three columns again', async () => await count(frame) === 3, 2_000);
  await press('combine the three live shells into tabs', controls);
  await until('one bubble with three tabs', grouped, 3_000);
  await sleep(160);
  await shot('canvas-chat-tabs.png');
  await press('select first chat', tabs + ':first-child');
  await until('first original shell', () => js<boolean>(`!!document.querySelector('${frame} [data-session-id="${ids[0]}"]')`), 2_000);
  await js(`document.querySelector('${tabs}:first-child').focus()`);
  await press('reselect the active chat', tabs + ':first-child');
  await until('the selected shell to have keyboard focus', () => js<boolean>(`document.activeElement.closest('[data-session-id]')?.dataset.sessionId === '${ids[0]}'`), 2_000);
  await js(`window.founderos.pty.write('${ids[1]}', 'echo $((7380+12))-tab-output\\r')`);
  await drag(tabs + ':nth-child(2)', undefined, 'cancel');
  await sleep(100);
  if (!await grouped()) throw new Error('Canceled drag detached a tab');
  await drag(tabs + ':nth-child(2)', undefined, 'quick');
  await until('separate bubble with output received while parked', async () => await count(frame) === 2 && await count(tabs) === 3 &&
    await js<boolean>(`document.querySelector('${frame} [data-session-id="${ids[1]}"] .xterm-rows')?.textContent.includes('7392-tab-output')`), 4_000);
  await sleep(160);
  await shot('canvas-detached-chat.png');
  const single = frame + ':not(:has([data-pop-tab]))';
  const pair = frame + ':has([data-pop-tab])';
  await drag(single + ' [data-tile-bar]', pair + ' [data-tile-bar]');
  await until('drag title bar to rejoin', grouped, 2_000);
  const last = await js<string>(`document.querySelector('${frame} [data-space-terminal]').dataset.spaceTerminal`);
  await drag(tabs + ':last-child', tabs + ':first-child', 'quick', .1);
  await until('reorder tab to the front', () => js<boolean>(`document.querySelector('${tabs}:first-child').ariaSelected === 'true' &&
    document.querySelector('${frame} [data-space-terminal]').dataset.spaceTerminal === '${last}'`), 2_000);
  await press('separate the first chat', frame + ' [data-pop-tab]');
  await until('visible solo tab and paired tabs', async () => await count(single + ' [data-chat-tab]') === 1, 2_000);
  await fromSidebar('[data-build]', last, pair + ' [data-tab-slot]');
  await until('drop Build workspace session into the strip', grouped, 2_000);
  await press('show shared tabs in Terminal', '[data-main-nav] [data-tab="terminal"]');
  const pane = '[data-canvas-pane]:not([hidden])';
  const adeTabs = pane + ' [data-chat-tab]';
  const allTogether = async () => await count(pane) === 1 && await count(adeTabs) === 3;
  await until('tabs in the ADE', allTogether, 3_000);
  await drag(adeTabs + ':last-child', pane + ' .term-host');
  await until('pull one chat into an adjacent pane in the ADE', async () => await count(pane) === 2, 2_000);
  await drag(pane + ':not(:has([data-pop-tab])) [data-chat-tab]', pane + ':has([data-pop-tab]) [data-chat-tab]', 'quick', .15);
  await until('drop onto the first ADE tab', async () => await allTogether() &&
    await js<boolean>(`document.querySelector('${adeTabs}').dataset.chatTab === '${last}'`), 2_000);
  await press('remove active tab from the mirror', pane + ' [data-canvas-pane-close]');
  await until('park the unplaced session', async () => await count(adeTabs) === 2, 3_000);
  await fromSidebar('[data-panel="terminal"]', last, pane + ' .term-host');
  await until('restore workspace session into an ADE pane', allTogether, 3_000);
  await press('select last terminal tab', adeTabs + ':last-child');
  await sleep(160);
  await shot('terminal-chat-tabs.png');
  // Exercise real Electron File handoff and xterm input on the disposable Home shell.
  for (const event of ['paste', 'drop', 'change']) {
    const target = pane + ' [data-session-id]';
    const suffix = event === 'paste' ? '.png' : '.mp4';
    await js(`(() => {
      const pane = document.querySelector('${pane}');
      const data = new DataTransfer();
      const img = new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aVEAAAAASUVORK5CYII='), c => c.charCodeAt(0))], 'preview.png', { type:'image/png' });
      const video = new File([new Uint8Array([0,0,0,24]), 'ftypisom', '0000isommp41'], 'demo.mp4', {type:'video/mp4'});
      data.items.add('${event}' === 'paste' ? img : video);
      const input = pane.querySelector('[data-terminal-media]');
      const term = pane.querySelector('.xterm-helper-textarea');
      if ('${event}' === 'change') {
        input.files = data.files;
        input.dispatchEvent(new Event('change', { bubbles:true }));
      } else if ('${event}' === 'paste') term.dispatchEvent(new ClipboardEvent('paste', {bubbles:true, cancelable:true, clipboardData:data}));
      else term.dispatchEvent(new DragEvent('drop', {bubbles:true, cancelable:true, dataTransfer:data}));
    })()`);
    await until(event + ' puts the media path in the active prompt only', () => js<boolean>(`(() => {
      const rows = document.querySelector('${target} .xterm-rows')?.textContent ?? '';
      return rows.includes('founderos-terminal-') && rows.includes("${suffix}'") && !rows.includes('permission denied');
    })()`), 3_000);
    await js(`window.founderos.pty.write(document.querySelector('${target}').dataset.sessionId, '\\x15')`);
    await until('clear unsubmitted path', () => js<boolean>(`!document.querySelector('${target} .xterm-rows').textContent.includes('founderos-terminal-')`), 2_000);
  }
  await press('back to Build tabs', '[data-main-nav] [data-tab="build"]');
  await until('same active tab on canvas', () => js<boolean>(`!!document.querySelector('${tabs}:last-child[aria-selected=true]')`), 3_000);
  const strip = frame + ' [role=tablist]';
  await js(`document.querySelector('${strip}').style.maxWidth = '128px'`);
  await drag(tabs + ':last-child', tabs + ':first-child', 'quick', .1);
  await until('moving selected tab into first position', () => js<boolean>(`document.querySelector('${tabs}:first-child').ariaSelected === 'true'`), 2_000);
  await drag(tabs + ':first-child', frame + ' [data-tab-slot]', 'quick');
  await until('moving selected tab into last position', () => js<boolean>(`document.querySelector('${tabs}:last-child').ariaSelected === 'true'`), 2_000);
  const tabInView = await js<boolean>(`(() => {
    const list = document.querySelector('${strip}');
    const tab = list.querySelector('[aria-selected=true]');
    return list.scrollWidth > list.clientWidth && tab.offsetLeft + tab.offsetWidth <= list.scrollLeft + list.clientWidth + 1;
  })()`);
  await js(`document.querySelector('${strip}').style.maxWidth = ''`);
  await press('pop out the selected tab', frame + ' [data-pop-tab]');
  await until('two cards', async () => await count(frame) === 2, 2_000);
  await press('pop the last pair apart', frame + ' [data-pop-tab]');
  await press('open the side pane for workspace drops', '[data-toggle-stack]');
  await until('three available side panes', async () => await count('[data-stack-pane]') === 3, 3_000);
  const sideChat = await js<string>(`document.querySelector('[data-stack-pane]').dataset.stackPane`);
  if (!tabInView) throw new Error('Reordered active chat left outside the visible tab strip');
  await fromSidebar('[data-build]', sideChat, '[data-stack-pane] .term-host');
  await until('keep a side pane on self-drop', async () => await count('[data-stack-pane]') === 3, 2_000);
  await fromSidebar('[data-build]', sideChat, '[data-stack-pane]:last-child header');
  await until('join a workspace chat with a side pane', async () => await count(frame) === 2 && await count(tabs) === 3, 2_000);
  await press('separate the side pane pair', frame + ' [data-pop-tab]');
  await until('three original shells after splitting', () => js<boolean>(`[...document.querySelectorAll('${frame} [data-session-id]')]
    .map(el => el.dataset.sessionId).sort().join(',') === '${[...ids].sort().join(',')}'`), 3_000);
}

/** Runs the Space's checks and returns a line about them; throws with what was wrong. */
export async function smokeSpace(wc: WebContents, dir: string, hooks: SpaceSmoke): Promise<string> {
  const { js, until, seen, press } = drive(wc);
  const shot = async (name: string) => {
    const img = await wc.capturePage();
    if (!img.isEmpty()) await fs.writeFile(path.join(dir, name), img.toPNG());
  };
  // Check the rendered alpha. A second backdrop blur can hide the desktop even
  // when the computed background colors are all transparent.
  const checkGlass = async (selector: string) => {
    if (process.platform !== 'darwin') return;
    const spot = await js<{x: number; y: number} | null>(`(() => {
      if (matchMedia('(prefers-reduced-transparency: reduce)').matches) return null;
      const r = document.querySelector('${selector} .term-host').getBoundingClientRect();
      return {x: Math.floor(r.left + r.width / 2), y: Math.floor(r.top + r.height / 2)};
    })()`);
    if (!spot) return;
    const pixels = (await wc.capturePage({ ...spot, width: 16, height: 16 })).toBitmap();
    let clear = 0;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i]! <= 220) clear++;
    if (!clear || clear < pixels.length / 8) throw new Error('Terminal background obscures the desktop in ' + selector);
  };

  // What a new Space draws: the agents board and the chat, fitted; the sidebar, the pills and the bar.
  const first = await seen();
  const kinds = first.tiles.map((t) => t.kind).sort().join(',');
  if (kinds !== 'agents,chat') throw new Error(`a new Space should hold the agents board and the chat, not: ${kinds || 'nothing'}`);
  if (!first.sidebar || !first.dock || !first.nav) throw new Error(`part of BUILD is missing: ${JSON.stringify(first)}`);
  const fits = await js<boolean>(`(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const canvas = rect('[data-space]');
    const toggle = rect('[data-build] [data-sidebar-toggle]');
    const sidebar = document.querySelector('[data-space-sidebar]');
    return sidebar.scrollHeight <= sidebar.clientHeight &&
      toggle.left > canvas.left && toggle.right < rect('[data-space-status]').left &&
      [...document.querySelectorAll('[data-tile]')].every(tile => {
        const r = tile.getBoundingClientRect();
        return r.left >= canvas.left && r.right <= canvas.right;
      });
  })()`);
  if (!fits) throw new Error('Build actions scroll away, controls overlap or cards extend outside the canvas');
  // FounderOS's pages are listed nowhere until Apps is pressed.
  if (first.modules !== 0) throw new Error(`${first.modules} FounderOS pages are listed although Apps was never pressed`);
  if (first.status !== 'live') throw new Error(`the status pill says "${first.status}" although FounderOS answered`);
  if (first.zoomLabel !== `${first.zoom}%`) throw new Error(`the zoom pill shows ${first.zoomLabel} at ${first.zoom}%`);
  // The page paints nothing of its own, so the see-through window shows; .app lays a veil that is not solid.
  if (first.ground !== 'black' || !first.pageBackground.split(' / ').every((c) => c === 'rgba(0, 0, 0, 0)')) {
    throw new Error(`the page is not clear: ${first.pageBackground} (ground ${first.ground})`);
  }
  if (!/^(rgba|color)\(/.test(first.veil) || /^rgba\([^)]*,\s*1\)$/.test(first.veil)) throw new Error(`the veil over the desktop is solid: ${first.veil}`);
  const bar = await js<number>(`Math.min(...[...document.querySelectorAll('[data-tile-bar]')].map(e => e.getBoundingClientRect().height))`);
  if (bar < 33) throw new Error(`fitted headers shrank to ${bar}px`);
  await shot('build-space.png');

  await press('open plan usage', '[data-usage-trigger]');
  await until('the usage report', () => js<boolean>(`!!document.querySelector('[data-usage-report]')`), 26_000);
  await sleep(180);
  await shot('usage.png');
  if (!await js<boolean>(`(() => {
    const view = document.querySelector('[data-usage-report]');
    const cards = [...view.querySelectorAll('[data-usage-plan]')];
    return view.scrollWidth <= view.clientWidth && cards.length > 0 &&
      cards.every(el => el.scrollWidth <= el.clientWidth) &&
      view.querySelectorAll('[data-usage-day]').length > 0;
  })()`)) throw new Error('Missing or overflowing account summary or token history');
  await press('inspect one day', '[data-usage-day]');
  await until('day details', () => js<boolean>(`!!document.querySelector('[data-usage-day][aria-pressed="true"]')`), 2_000);
  await press('return to all days', '[data-usage-day]');
  await until('all day totals', () => js<boolean>(`!document.querySelector('[data-usage-day][aria-pressed="true"]')`), 2_000);
  if (!await js<boolean>(`document.querySelector('[data-usage-tokens]').dispatchEvent(new KeyboardEvent('keydown',
    { key: 'S', code: 'KeyS', shiftKey: true, metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }))`)) {
    throw new Error('Build handled a shortcut behind Usage');
  }
  await press('hide usage rings', '[data-quota-toggle]');
  await until('the sidebar rings to hide', () => js<boolean>(`!document.querySelector('[data-quota-ring]') && document.querySelector('[data-quota-toggle]').getAttribute('aria-checked') === 'false'`), 2_000);
  await press('restore rings', '[data-quota-toggle]');
  await press('show machine resources', '[data-usage-resources]');
  await until('machine details', () => js<boolean>(`!!document.querySelector('[data-usage-machine]')`), 2_000);
  await until('live CPU and process samples', () => js<boolean>(`!!document.querySelector('[data-cpu-core][aria-valuenow]') &&
    !!document.querySelector('[data-workload]')`), 10_000);
  await press('freeze the workload order', '[data-hardware-pause]');
  await until('monitor paused', () => js<boolean>(`document.querySelector('[data-hardware-pause]').ariaPressed === 'true'`), 2000);
  await press('inspect a process group', '[data-workload] button');
  await until('individual processes', () => js<boolean>(`!!document.querySelector('[data-process]')`), 2_000);
  await press('close process group', '[data-workload] button');
  for (const index of [3, 4, 2]) {
    const column = '[data-usage-machine] th[scope="col"]:nth-child(' + index + ')';
    await press('sort workloads', column + ' button');
    await until('sort by the chosen counter', () => js<boolean>(`document.querySelector('${column}').ariaSort === 'descending'`), 2_000);
  }
  await press('show hardware form', '[data-add-hardware]');
  await until('hardware form', () => js<boolean>(`!!document.querySelector('[data-hardware-target]')`), 2000);
  await press('cancel adding hardware', '[data-add-hardware]');
  await press('resume live sampling', '[data-hardware-pause]');
  await sleep(100);
  await shot('usage-machine.png');
  await press('add an offline machine in the isolated profile', '[data-add-hardware]');
  await until('SSH host input', () => js<boolean>(`!!document.querySelector('[data-hardware-target]')`), 2_000);
  await js(`(() => {
    const input = document.querySelector('[data-hardware-target]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'offline.invalid');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await until('validated target', () => js<boolean>(`!!document.querySelector('[data-usage-machine] button[type=submit]:enabled')`), 2_000);
  // Smoke mode rejects all remote requests before SSH can run.
  await press('connect', '[data-usage-machine] button[type=submit]');
  await until('an accessible offline error', () => js<boolean>(`
    document.querySelector('[data-usage-machine] [role="alert"]')?.textContent.includes('Unavailable hardware target') &&
    localStorage.getItem('founderos.hardware.hosts') === '["offline.invalid"]'`), 2_000);
  await press('remove host', '[aria-label="Remove offline.invalid"]');
  await until('back on this Mac', () => js<boolean>(`!!document.querySelector('[data-workload]') &&
    !document.querySelector('[aria-label="Remove offline.invalid"]') && localStorage.getItem('founderos.hardware.hosts') === '[]'`), 2_000);
  await press('close usage', '[data-usage-close]');
  await until('return to Build', () => js<boolean>(`!document.querySelector('[data-usage-popup]')`), 2_000);

  const dragEdge = async (edge: string, dx: number) => {
    const ok = await js<boolean>(`(() => {
      const grip = document.querySelector('[data-build-edge="${edge}"]');
      if (!grip || grip.getAttribute('role') !== 'separator') return false;
      const r = grip.getBoundingClientRect(), x = r.x + r.width / 2;
      if (r.width < 5 || r.height < 48 || !grip.contains(document.elementFromPoint(x, r.y + r.height/2))) return false;
      const fire = (type, clientX) => grip.dispatchEvent(new PointerEvent(type, {
        bubbles: true, pointerId: 18, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX,
      }));
      fire('pointerdown', x);
      fire('pointermove', x + ${dx});
      fire('pointerup', x + ${dx});
      return true;
    })()`);
    if (!ok) throw new Error(`The ${edge} border is missing or covered`);
  };
  const widthOf = (target: string) => js<number>(`document.querySelector('${target}')?.clientWidth ?? 0`);
  for (const [edge, panel] of [['navigation', '[data-main-nav]'], ['workspaces', '[data-space-sidebar]']] as const) {
    const original = await widthOf(panel);
    await dragEdge(edge, 48);
    await until(edge + ' to widen', async () => await widthOf(panel) === original + 48, 2_000);
    await dragEdge(edge, -original - 48);
    await until(edge + ' to fold', async () => await widthOf(panel) < 100, 2_000);
    if (edge === 'navigation') {
      await js('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
      await shot('build-compact.png');
    }
    await dragEdge(edge, original - await widthOf(panel));
    await until(edge + ' to reopen', async () => await widthOf(panel) === original, 2_000);
    // Reopening navigation triggers the workspace ResizeObserver on the next frame.
    if (edge === 'navigation')
      await js('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
  }

  // The main sidebar: pressing the open screen folds its layer away, and again brings it back.
  await press('Build in the main sidebar', '[data-main-nav] [data-tab="build"]');
  await until("BUILD's layer of the sidebar to fold away", async () => !(await seen()).sidebar, 3_000);
  await press('Build in the main sidebar', '[data-main-nav] [data-tab="build"]');
  await until("BUILD's layer of the sidebar to come back", async () => (await seen()).sidebar, 3_000);

  // A card fills the Space and goes back to its place, without leaving the document.
  await press('the chat card\'s expand button', '[data-tile-kind="chat"] [data-tile-expand]');
  await until('the chat card to fill the Space', async () => (await seen()).tiles.some((t) => t.kind === 'chat' && t.expanded), 3_000);
  const chat = await hooks.whileChatExpanded();
  await press('Back to canvas', '[data-tile-kind="chat"] [data-back-to-canvas]');
  await until('the chat card to go back', async () => (await seen()).tiles.every((t) => !t.expanded), 3_000);

  // The bar at the bottom talks to the same conversation as the chat card.
  const before = await js<DockSeen>(DOCK);
  const refused = await js<string | null>(DOCK_TYPE);
  if (refused) throw new Error(refused);
  await until('the bar\'s send button', () => js<boolean>(click('[data-dock-send]')), 3_000);
  await until('the message to show above the bar', async () => (await js<DockSeen>(DOCK)).user === DOCK_MESSAGE, 5_000);
  const dock = await until(
    'the answer above the bar',
    async () => {
      const d = await js<DockSeen>(DOCK);
      return !d.running && d.answer.length > 20 ? d : null;
    },
    30_000,
  );
  if (dock.cardMessages !== before.cardMessages + 1) {
    throw new Error(`the bar and the chat card are not one conversation: the card shows ${dock.cardMessages} messages, had ${before.cardMessages}`);
  }

  await press('hide the last answer', '[data-dock-hide]');

  // A card from the sidebar: a terminal, a real one; closed again further down.
  await press('Terminal in the sidebar', '[data-side-terminal]');
  await until('a terminal card with a terminal in it', () => js<boolean>(`!!document.querySelector('[data-tile-kind="terminal"] .xterm-screen')`), 10_000);
  const three = await seen();
  if (three.tiles.length !== 3) throw new Error(`expected 3 cards after adding one, found ${three.tiles.length}`);

  // Arrange lines them up and fits them; the zoom buttons step through round levels.
  await press('Arrange', '[data-space-arrange]');
  await sleep(150);
  const arranged = await js<{ overlaps: number; inView: boolean }>(`(() => {
    const box = document.querySelector('[data-space]').getBoundingClientRect();
    const rects = [...document.querySelectorAll('[data-space] [data-tile]')].map((t) => t.getBoundingClientRect());
    let overlaps = 0;
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i], b = rects[j];
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) overlaps++;
    }
    const inView = rects.every((r) => r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1);
    return { overlaps, inView };
  })()`);
  if (arranged.overlaps > 0 || !arranged.inView) throw new Error(`Arrange left cards overlapping or out of view: ${JSON.stringify(arranged)}`);
  const z0 = (await seen()).zoom;
  await press('zoom in', '[data-space-zoom-in]');
  await sleep(80);
  const z1 = (await seen()).zoom;
  await press('zoom out', '[data-space-zoom-out]');
  await sleep(80);
  if (!(z1 > z0)) throw new Error(`zoom in went from ${z0}% to ${z1}%`);
  const slider = '[data-space-controls] input[type=range][aria-label="Canvas zoom"]';
  const missing = await js<string[]>(`['[data-zoom-control]', '[data-stack-canvas]', '[data-canvas-tools]', '[data-canvas-layers]']
    .filter(selector => !document.querySelector(selector)?.clientWidth)`);
  if (missing.length) throw new Error('missing canvas controls ' + missing.join(', '));
  const zoomAt = (percent: number) => js<boolean>(`document.querySelector('${slider}')?.valueAsNumber === ${percent} &&
    document.querySelector('${slider}').clientWidth >= 60 && document.querySelector('${slider}').tabIndex === 0 &&
    document.querySelector('[data-zoom-control]:not([data-sliding])') &&
    document.querySelector('[data-space-zoom-out]') && document.querySelector('[data-space-zoom-in]') &&
    document.querySelector('[data-space-zoom-label]').textContent === '${percent}%' &&
    document.querySelector('[data-space]').dataset.spaceZoom === '${percent}'`);
  const pointer = (type: string, x: number, target?: string) => js(`void ${target ? "document.querySelector('" + target + "')" : 'window'}.dispatchEvent(
    new PointerEvent('${type}', { bubbles: true, pointerId: 7, button: 0, buttons: 1, clientX: ${x} }))`);
  if (!await zoomAt((await seen()).zoom)) throw new Error('a visible, focusable zoom slider should match the canvas at rest');
  await js(`(() => {
    const range = document.querySelector('${slider}');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(range, '87');
    range.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await until('direct zoom slider input', () => zoomAt(87), 1_500);
  for (const [button, end] of [['[data-space-zoom-in]', 250], ['[data-space-zoom-out]', 20]] as const) {
    const start = (await seen()).zoom;
    await pointer('pointerdown', 300, button);
    await until('a hold to start scrubbing without a jump', () => js<boolean>(`
      !!document.querySelector('[data-zoom-control][data-sliding]') &&
      document.querySelector('${slider}')?.valueAsNumber === ${start} && document.querySelector('[data-space]').dataset.spaceZoom === '${start}'`), 1_500);
    const direction = Math.sign(end - start);
    await pointer('pointermove', 300 + direction * 20);
    await until('continuous horizontal zoom', async () => {
      const zoom = (await seen()).zoom;
      return (zoom - start) * direction > 0 && (end - zoom) * direction > 0;
    }, 1_000);
    if (end === 250) await shot('build-zoom-held.png');
    await pointer('pointermove', 300 + direction * 300);
    await until('the limit of the zoom range', () => js<boolean>(`document.querySelector('${slider}')?.getAttribute('aria-valuetext') === '${end}%'`), 1_000);
    await pointer('pointermove', 300 + direction * 30);
    await sleep(80);
    const final = (await seen()).zoom;
    await pointer('pointerup', 300 + direction * 30);
    await js(`void document.querySelector('${button}').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))`);
    await until('release to keep the slider and buttons without an extra step', () => zoomAt(final), 2_000);
  }
  await press('reset zoom', '[data-space-zoom-label]');
  await until('zoom at 100%', () => zoomAt(100), 2_000);
  await pointer('pointerdown', 300, '[data-space-zoom-in]');
  await until('a hold to start', () => js<boolean>(`!!document.querySelector('[data-zoom-control][data-sliding]')`), 1_500);
  await pointer('pointercancel', 300);
  await until('cancelled hold to keep zoom', () => zoomAt(100), 1_000);
  await press('Fit', '[data-space-fit]');
  await sleep(200);
  await press('grab tool', '[data-canvas-hand]');
  await until('the pan surface over cards', () => js<boolean>(`!!document.querySelector('[data-hand-surface]')`), 1_000);
  await press('selection tool', '[data-canvas-select]');
  await press('open cards', '[data-canvas-layers]');
  await until('all three layers', () => js<boolean>(`document.querySelectorAll('[data-layer-card]').length === 3 && !document.querySelector('[data-hand-surface]')`), 2_000);
  await sleep(320);
  await shot('build-layers.png');
  // A Base UI menu is portalled to body. Its press must never start a canvas pan.
  const captured = await js<boolean>(`(() => {
    const canvas = document.querySelector('[data-space]');
    let captured = false;
    canvas.setPointerCapture = () => { captured = true; };
    try {
      document.querySelector('[data-layer-card=chat]').dispatchEvent(new PointerEvent('pointerdown', { pointerId: 5, bubbles: true }));
      if (captured) canvas.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 5, bubbles: true }));
      return captured;
    } finally { delete canvas.setPointerCapture; }
  })()`);
  if (captured) throw new Error('canvas captured a layer button press');
  await press('locate the chat card', '[data-layer-card=chat]');
  await until('the chat focused and the list put away', () => js<boolean>(`
    !!document.querySelector('[data-tile-kind=chat][data-focused]') && !document.querySelector('[data-layer-card]')`), 2_000);
  await press('Fit', '[data-space-fit]');
  await sleep(200);
  await shot('build-cards.png');

  const terminal = '[data-tile-kind="terminal"]';
  const current = () => js<string | null>(`document.querySelector('${terminal} [data-session-id]')?.dataset.sessionId ?? null`);
  const firstId = await until('the session id', current, 5_000);
  const session = await js<string>(`document.querySelector('[data-space-terminal]').dataset.spaceTerminal`);
  const row = `[data-session-row="${session}"]`;
  await press('remove from canvas', terminal + ' [data-tile-close]');
  await until('the terminal to leave its card but stay in the sidebar and keep its process',
    () => js<boolean>(`!document.querySelector('${terminal}') && !!document.querySelector('${row}') &&
      !!document.querySelector('#terminal-parking [data-session-id="${firstId}"]')`), 3_000);
  const drop = () => js<boolean>(`(() => {
    const button = document.querySelector('${row} [draggable=true]');
    const canvas = document.querySelector('[data-space]');
    const box = canvas.getBoundingClientRect();
    const dataTransfer = new DataTransfer();
    const ev = type => new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 });
    button.dispatchEvent(ev('dragstart'));
    const allowed = !canvas.dispatchEvent(ev('dragover'));
    canvas.dispatchEvent(ev('drop'));
    button.dispatchEvent(ev('dragend'));
    return allowed;
  })()`);
  if (!await drop()) throw new Error('the canvas did not accept its own session drag');
  await until('the same session to come back', async () => (await current()) === firstId, 3_000);
  await drop();
  await sleep(100);
  if ((await seen()).tiles.length !== 3 || await current() !== firstId) throw new Error('dragging one session twice duplicated it');
  const camera = () => js<string>(`document.querySelector('[data-space-world]').style.transform`);
  const beforeExpand = await camera();
  const doubleClick = (selector: string) => js(`document.querySelector('${selector}').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  await doubleClick(terminal + ' [data-tile-body]');
  await until('double-click to fill the work area', () => js<boolean>(`(() => {
    const expanded = document.querySelector('[data-tile][data-expanded]');
    return !!expanded && expanded.clientHeight >= document.querySelector('[data-space]').clientHeight - 24;
  })()`), 3_000);
  if (await js<boolean>(`[...document.querySelectorAll('[data-tile]:not([data-expanded])')].some(
    t => t.clientWidth && getComputedStyle(t).visibility === 'visible')`)) throw new Error('Canvas cards show through the full-screen terminal');
  await press('larger terminal text', terminal + ' [data-font-in]');
  await until('only the terminal text to zoom', () => js<boolean>(`document.querySelector('${terminal} [data-terminal-font]')?.dataset.terminalFont === '14'`), 3_000);
  await shot('build-focus.png');
  await doubleClick(terminal + ' [data-tile-bar]');
  await until('back to the same canvas', async () => (await seen()).tiles.every(t => !t.expanded) && (await camera()) === beforeExpand, 3_000);
  const pinch = (selector: string, deltaY: number) => js<boolean>(`!document.querySelector('${selector} .term-host').dispatchEvent(
    new WheelEvent('wheel', { ctrlKey: true, deltaY: ${deltaY}, bubbles: true, cancelable: true }))`);
  const font = (selector: string) => js<number>(`Number(document.querySelector('${selector} .term-host').dataset.terminalFont)`);
  if (!await pinch(terminal, 24) || await font(terminal) !== 13 || await camera() !== beforeExpand) {
    throw new Error('pinching the focused terminal should zoom its text and leave the canvas in place');
  }

  for (let n = 2; n <= 3; n++) {
    if (n === 2) {
      await press('open another workspace', '[aria-label="New terminal in Home"]');
      await press('start a shell there', '[title="Start Shell in Home"]');
    } else await press('add another terminal', '[data-side-terminal]');
    await until('another live shell', () => js<boolean>(`document.querySelectorAll('${terminal} [data-session-id]').length === ${n}`), 5_000);
  }
  const beforeStack = await camera();
  const originalFocus = await js<string>(`document.querySelector('[data-tile][data-focused] [data-session-id]').dataset.sessionId`);
  const sessionIds = () => js<string>(`[...document.querySelectorAll('${terminal} [data-session-id]')].map(t => t.dataset.sessionId).sort().join(',')`);
  const ids = await sessionIds();
  await press('stack across the canvas', '[data-stack-canvas]');
  await until('three visible columns from two workspaces', () => js<boolean>(`(() => {
    const cards = [...document.querySelectorAll('${terminal}')];
    const area = document.querySelector('[data-space]').getBoundingClientRect();
    const boxes = cards.map(t => t.getBoundingClientRect());
    const labels = cards.map(t => t.querySelector('[data-stack-location]')?.textContent);
    return cards.length === 3 && new Set(labels).size === 2 && labels.includes('Home') &&
      boxes.every((b, i) => b.top === boxes[0].top && b.height >= area.height * 0.70 &&
        b.left >= area.left && b.right <= area.right && (!i || Math.abs(b.left - boxes[i-1].right) < .5) &&
        cards[i].querySelector('[data-chat-tab]')?.getBoundingClientRect().height >= 24) &&
      !document.querySelector('[data-tile-kind=chat]').clientWidth && !document.querySelector('[data-tile-resize]')?.clientWidth;
  })()`), 3_000);
  await sleep(200);
  await shot('build-columns.png');
  const ordered = (root: string) => js<string>(`[...document.querySelectorAll('${root} [data-session-id]')].map(t => t.dataset.sessionId).join(',')`);
  const inOrder = await ordered(terminal);
  const switcher = '[data-build] [data-space-sidebar] [data-canvas-picker]';
  const choices = '[data-canvas-choice]';
  await press('open project canvases', switcher);
  await until('the project and overview canvases', () => js<boolean>(`document.querySelectorAll('${choices}').length >= 3`), 2_000);
  await sleep(250);
  await shot('canvas-list.png');
  await js(`[...document.querySelectorAll('${choices}')].find(b=>b.innerText.startsWith('Home')).click()`);
  await until('Home terminals only', async () => (await seen()).tiles.length === 1 && (await ordered(terminal)) === inOrder.split(',')[1], 3_000);
  await press('new named canvas under Home', '[data-build] [data-canvas-create]');
  await until('name field', () => js<boolean>(`!!document.querySelector('[data-canvas-name]')`), 2_000);
  await js(`(() => {
    const input = document.querySelector('[data-canvas-name]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Marketing 2');
    input.dispatchEvent(new Event('input',{ bubbles:true }));
  })()`);
  await press('create named canvas', '[data-canvas-save]');
  await until('an empty custom canvas', async () => !(await seen()).tiles.length && await js<boolean>(`!!document.querySelector('[data-build] [data-stack-three]')`), 3_000);
  await press('stack Home and two new shells', '[data-build] [data-stack-three]');
  await until('three Home shells', async () => (await ordered(terminal)).split(',').length === 3 &&
    await js<boolean>(`[...document.querySelectorAll('[data-stack-location]')].every(el => el.innerText === 'Home')`), 8_000);
  const homeStack = await ordered(terminal);
  if (!homeStack.split(',').includes(inOrder.split(',')[1]!)) throw new Error('Stack 3 replaced the original shell');
  await press('repeat Stack 3', '[data-build] [data-stack-three]');
  await sleep(200);
  if (await ordered(terminal) !== homeStack) throw new Error('Stack 3 duplicated a shell');
  await shot('canvas-custom-stack.png');
  await smokeChatTabs(wc, shot, homeStack.split(','));
  for (const id of homeStack.split(',').filter(id => id !== inOrder.split(',')[1])) {
    const pane = await js<string>(`document.querySelector('[data-session-id="${id}"]').closest('[data-space-terminal]').dataset.spaceTerminal`);
    await press('end extra disposable Home shell', `[data-session-row="${pane}"] [data-end-session]`);
    await until('confirm ending the extra shell', () => js<boolean>(`!!document.querySelector('[data-confirm-end]')`), 2_000);
    await press('confirm end', '[data-confirm-end]');
    await until('extra Home shell closed', () => js<boolean>(`!document.querySelector('[data-session-id="${id}"]')`), 3_000);
  }
  await press('show canvases again', switcher);
  await until('saved overview', () => js<boolean>(`!!document.querySelector('[data-canvas-choice="overview"]')`), 2_000);
  await press('return to the overview', '[data-canvas-choice="overview"]');
  await until('ordered live terminals restored', async () => await ordered(terminal) === inOrder, 3_000);
  await press('same stack in the ADE', '[data-main-nav] [data-tab="terminal"]');
  await until('same three PTYs in the ADE, in the same order', async () => await ordered('[data-canvas-pane]') === inOrder &&
    await js<boolean>(`document.querySelectorAll('.term-host[data-session-id]').length === 3 &&
      document.activeElement?.closest('[data-session-id]')?.dataset.sessionId === '${originalFocus}'`), 4_000);
  // Keep each shell emitting while parked. A short test prompt avoids zsh redrawing over a wrapped line on resize.
  await js(`[...document.querySelectorAll('[data-canvas-pane] [data-session-id]')].forEach((el,i) =>
    window.founderos.pty.write(el.dataset.sessionId, 'PS1="> "; for n in {1..12}; do echo MIRROR-$((20+' + i + '))-$n; sleep .25; done\\r'))`);
  const lines = (root: string, n = 1) => js<boolean>(`[...document.querySelectorAll('${root} [data-session-id]')].filter((el,i) =>
    el.querySelector('.xterm-rows')?.textContent.includes('MIRROR-' + (20+i) + '-${n}')).length === 3`);
  await until('live shell output in all three ADE panes', () => lines('[data-canvas-pane]'), 8_000);
  if (!await js<boolean>(`[...document.querySelectorAll('[data-canvas-pane]')].every((pane, i, all) =>
    pane.querySelector('[data-chat-tab]')?.getBoundingClientRect().height >= 32 &&
    pane.querySelector('[data-tab-slot]')?.clientWidth >= 24 &&
    getComputedStyle(pane).borderRadius === '0px' &&
    (!i || Math.abs(pane.getBoundingClientRect().left - all[i-1].getBoundingClientRect().right) < .5))`)) {
    throw new Error('The three ADE panes need connected edges and visible drop slots');
  }
  await shot('terminal-canvas-stack.png');
  const rowToRestore = await js<string>(`document.querySelector('[data-canvas-pane] [data-session-id="${originalFocus}"]').closest('[data-canvas-pane]').dataset.canvasPane`);
  await press('create canvas dialog inside the ADE', '[data-panel="terminal"] [data-canvas-create]');
  await until('canvas dialog inside the ADE', () => js<boolean>(`!!document.querySelector('[data-canvas-name]')`), 2_000);
  wc.send(CH.menu, { type: 'close-terminal' });
  await until('Cmd+W dismisses the dialog without closing the pane', async () => await ordered('[data-canvas-pane]') === inOrder &&
    await js<boolean>(`!document.querySelector('[data-canvas-name]')`), 2_000);
  wc.send(CH.menu, { type: 'close-terminal' });
  await until('close one view, keep its shell', () => js<boolean>(`document.querySelectorAll('[data-canvas-pane]').length === 2 &&
    !!document.querySelector('#terminal-parking [data-session-id="${originalFocus}"]')`), 3_000);
  await press('show workspaces', '[data-stack-switch] button:nth-child(2)');
  await until('ordinary workspace view using the existing Home shell', () => js<boolean>(
    `!document.querySelector('[data-canvas-stack]') && !!document.querySelector('[data-panel="terminal"] [data-session-id="${inOrder.split(',')[1]}"]')`), 4_000);
  await press('return to canvas stack', '[data-stack-switch] button:first-child');
  await sleep(350);
  if (await js<number>(`document.querySelectorAll('[data-canvas-pane]').length`) !== 2) throw new Error('Close ran twice after switching views');
  await js(`document.querySelector('[data-panel="terminal"] [data-session-row="${rowToRestore}"] button').click()`);
  await until('reopened the same shell in the stack', async () => await ordered('[data-canvas-pane]') === inOrder, 3_000);
  await press('return from the ADE to Build', '[data-main-nav] [data-tab="build"]');
  await until('same session IDs back in Build', async () => await ordered(terminal) === inOrder, 4_000);
  await until('same live output back in Build', () => lines(terminal), 4_000);
  await until('output continues in every original shell', () => lines(terminal, 12), 6_000);
  await checkGlass(terminal);
  const stackCamera = await camera();
  await js(`document.querySelector('${terminal}:not([data-focused]) .term-host').dispatchEvent(
    new WheelEvent('wheel', { deltaY: 30, bubbles: true, cancelable: true }))`);
  await sleep(80);
  if (await camera() !== stackCamera) throw new Error('scrolling within a column panned the whole stack');
  if (!await pinch(terminal, -24) || await font(terminal) !== 14 || await camera() !== stackCamera) {
    throw new Error('pinching a column should affect only that terminal');
  }
  await pinch(terminal, 24);
  const paneCentre = () => js<number>(`(() => {
    const r = document.querySelector('${terminal}[data-focused]').getBoundingClientRect();
    return r.left + r.width / 2;
  })()`);
  const anchor = await paneCentre();
  const initial = (await seen()).zoom;
  await js(`document.querySelector('[data-space-zoom-label]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
  await until('keyboard fine zoom', () => zoomAt(initial + 1), 1_500);
  if (Math.abs((await paneCentre()) - anchor) > 1) throw new Error('a 1% zoom step moved the focused column off its anchor');
  if (!await js<boolean>(`getComputedStyle(document.querySelector('${terminal}[data-focused]')).outlineStyle === 'solid'`)) {
    throw new Error('the focused column needs a visible border');
  }
  await press('fit columns', '[data-space-fit]');
  await until('original column positions after Fit', () => zoomAt(initial), 1_000);
  await doubleClick(terminal + ' [data-tile-body]');
  await until('one full size column', () => js<boolean>(`!!document.querySelector('${terminal}[data-expanded]')`), 2_000);
  await press('show usage above the expanded column', '[data-usage-trigger]');
  await until('usage over the column', () => js<boolean>(`!!document.querySelector('[data-usage-popup]')`), 2_000);
  await js(`document.querySelector('[data-usage-tokens]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
  await until('Escape to dismiss Usage only', () => js<boolean>(`!document.querySelector('[data-usage-popup]') &&
    !!document.querySelector('${terminal}[data-expanded]')`), 2_000);
  await press('back to the columns', '[data-back-to-canvas]');
  await until('all columns again', () => js<boolean>(`!!document.querySelector('[data-stack-canvas][aria-pressed=true]')?.clientWidth`), 2_000);
  await press('side panel from the stack', '[data-toggle-stack]');
  await until('the free canvas beside those three terminals', () => js<boolean>(`
    !!document.querySelector('[data-tile-kind=chat]').clientWidth &&
    document.querySelectorAll('[data-stack-pane] .term-host').length === 3`), 2_000);
  await press('back to stacked terminals', '[data-stack-back]');
  await until('the same three columns', () => js<boolean>(`
    document.querySelectorAll('[data-stack-location]').length === 3 && !document.querySelector('[data-terminal-stack]')`), 2_000);
  await js(`void Object.assign(document.querySelector('.app').style, { width: '1024px', height: '640px' })`);
  try {
    await until('all column controls visible at the smallest window size', () => js<boolean>(`(() => {
      const cards = [...document.querySelectorAll('${terminal}')];
      return cards.every(t => t.getBoundingClientRect().right < 1024 &&
        t.querySelector('[data-tile-bar]').scrollWidth <= t.clientWidth && t.querySelector('[data-stack-location]').clientWidth > 60 &&
        t.querySelector('.xterm-screen').clientWidth >= 280);
    })()`), 3_000);
    await sleep(280);
    await shot('build-columns-compact.png');
  } catch (error) {
    const sizes = await js(`[...document.querySelectorAll('${terminal}')].map(t => ({
      right: t.getBoundingClientRect().right, width: t.clientWidth,
      bar: t.querySelector('[data-tile-bar]')?.scrollWidth,
      location: t.querySelector('[data-stack-location]')?.clientWidth,
      screen: t.querySelector('.xterm-screen')?.clientWidth
    }))`);
    throw new Error(`${error} ${JSON.stringify(sizes)}`);
  } finally {
    await js(`void Object.assign(document.querySelector('.app').style, { width: '', height: '' })`);
  }
  const keyboardSession = () => js<string | null>(`document.activeElement.closest('[data-session-id]')?.dataset.sessionId ?? null`);
  await pointer('pointerdown', 200, terminal + ' [data-tile-body]');
  await until('keyboard on a different column', async () => originalFocus !== firstId && await keyboardSession() === firstId, 2_000);
  await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', shiftKey: true, bubbles: true, cancelable: true }))`);
  await until('keyboard back on the original terminal after Shift+Escape', async () => await keyboardSession() === originalFocus, 2_000);
  await until('original layout, camera and terminals', async () => (await sessionIds()) === ids && (await camera()) === beforeStack &&
    await js<boolean>(`!!document.querySelector('[data-tile-kind=chat]').clientWidth`), 3_000);
  await press('open the terminal side pane', '[data-toggle-stack]');
  await until('three sessions in the side pane', () => js<boolean>(`document.querySelectorAll('[data-terminal-stack] [data-session-id]').length === 3`), 3_000);
  const sideOrder = await ordered('[data-terminal-stack]');
  await press('side stack in Terminal', '[data-main-nav] [data-tab="terminal"]');
  await until('vertical mirror', async () => await ordered('[data-canvas-pane]') === sideOrder && await js<boolean>(
    `new Set([...document.querySelectorAll('[data-canvas-pane]')].map(p=>p.getBoundingClientRect().top)).size === 3`), 3_000);
  wc.send(CH.menu, { type: 'new-terminal' });
  await until('visible pane cap in Terminal', () => js<boolean>(`[...document.querySelectorAll('[role=status]')].some(el=>el.clientWidth && el.textContent.includes('three terminals'))`), 2_000);
  await press('back to the side pane', '[data-main-nav] [data-tab="build"]');
  await until('side order kept', async () => await ordered('[data-terminal-stack]') === sideOrder, 3_000);
  const originalStackWidth = await widthOf('[data-terminal-stack]');
  await dragEdge('terminals', -48);
  await until('side terminals to grow to the left', async () => await widthOf('[data-terminal-stack]') === originalStackWidth + 48, 2_000);
  await dragEdge('terminals', originalStackWidth + 48);
  await until('a drag back to the canvas', async () => await widthOf('[data-terminal-stack]') === 0, 2_000);
  await dragEdge('terminals', -originalStackWidth - 1);
  await until('all three side terminals to reopen from their border', () => js<boolean>(`document.querySelectorAll('[data-terminal-stack] [data-session-id]').length === 3`), 3_000);
  await sleep(250);
  if (!await js<boolean>(`(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const range = box('${slider}'), controls = box('[data-space-controls]');
    return range.width >= 60 && range.height >= 24 && controls.left > box('[data-build] [data-sidebar-toggle]').right &&
      controls.right < box('[data-terminal-stack]').left && controls.top < 24;
  })()`)) throw new Error('the slider crowding the upper-right controls makes zoom hard to reach');
  await shot('build-side-pane.png');
  await checkGlass('[data-stack-pane]');
  if (!await pinch('[data-stack-pane]', -24) || await font('[data-stack-pane]') !== 14 || await font('[data-stack-pane]:last-child') !== 13) {
    throw new Error('pinching a side terminal should zoom only that terminal');
  }
  await doubleClick('[data-stack-pane] .term-host');
  await until('one expanded terminal from the side pane', () => js<boolean>(`
    [...document.querySelectorAll('[data-stack-pane]')].filter(el => el.clientHeight).length === 1`), 3_000);
  if (!await js<boolean>(`(() => {
    const stack = document.querySelector('[data-terminal-stack]');
    return getComputedStyle(stack).backgroundColor === 'rgba(0, 0, 0, 0)' &&
      getComputedStyle(document.querySelector('[data-space]')).visibility === 'hidden';
  })()`)) throw new Error('A full side terminal must see the desktop without showing the canvas underneath');
  await checkGlass('[data-stack-pane]:not([hidden])');
  await press('return to three terminals', '[data-stack-pane]:not([hidden]) [data-stack-expand]');
  await js(`void Object.assign(document.querySelector('.app').style, { width: '1024px', height: '640px' })`);
  try {
    await until('a usable three-terminal layout at the smallest window size', () => js<boolean>(`(() => {
      const stack = document.querySelector('[data-terminal-stack]');
      const box = stack.getBoundingClientRect();
      return getComputedStyle(document.querySelector('[data-space]')).visibility === 'hidden' &&
        box.right <= 1024 && box.bottom <= 640 && stack.scrollWidth === stack.clientWidth &&
        [...stack.querySelectorAll('.xterm-screen')].filter(el => el.clientHeight > 65 && el.clientWidth > 280).length === 3;
    })()`), 3_000);
    await shot('build-side-compact.png');
    const sidebarWidth = await widthOf('[data-space-sidebar]');
    await dragEdge('workspaces', -600);
    await until('folded beside side terminals', async () => await widthOf('[data-space-sidebar]') === 0, 2_000);
    await dragEdge('terminals', 0);
    await dragEdge('workspaces', sidebarWidth);
    await until('workspaces beside side terminals', async () => await widthOf('[data-space-sidebar]') === sidebarWidth, 2_000);
    await press('share a terminal in the narrow side pane', '[data-stack-pane] [data-share-screen]');
    await until('the prompt to be visible and focused after sharing', () => js<boolean>(`(() => {
      const input = document.querySelector('[data-dock-input]');
      const r = input.getBoundingClientRect();
      return input === document.activeElement && document.elementFromPoint(r.x + 10, r.y + 10) === input;
    })()`), 3_000);
    await press('discard the preview', '[data-remove-screen]');
    await press('reopen the side terminals', '[data-toggle-stack]');
    await until('the three side terminals again', () => js<boolean>(`document.querySelectorAll('[data-stack-pane] .term-host').length === 3`), 3_000);
  } finally {
    await js(`void Object.assign(document.querySelector('.app').style, { width: '', height: '' })`);
  }
  await press('stack from side pane', '[data-stack-columns]');
  await until('three columns with no side pane', async () => (await sessionIds()) === ids && await js<boolean>(`
    document.querySelectorAll('[data-stack-location]').length === 3 && !document.querySelector('[data-terminal-stack]')`), 3_000);
  await press('restore freeform', '[data-stack-canvas]');
  await press('open the side pane again', '[data-toggle-stack]');
  await until('side pane again', () => js<boolean>(`!!document.querySelector('[data-stack-back]')`), 2_000);
  await press('return to canvas', '[data-stack-back]');
  await until('all three terminals to return to the canvas', () => js<boolean>(`document.querySelectorAll('${terminal} [data-session-id]').length === 3`), 3_000);
  if (await current() !== firstId) throw new Error('the side pane changed the original terminal');
  await press('open terminal picker', '[data-dock-terminals]');
  await until('a terminal in the picker', () => js<boolean>(click('[data-slot=popover-content] button[title]')), 2_000);
  await until('the picker to close and the chosen terminal to take keyboard focus', () => js<boolean>(`
    !document.querySelector('[data-dock-terminals][aria-expanded=true]') &&
    !!document.activeElement.closest('[data-space-terminal]')`), 3_000);
  await press('share this screen with Claude', terminal + ' [data-share-screen]');
  await until('one selected terminal beside the prompt', () => js<boolean>(`document.querySelectorAll('[data-dock-screen]').length === 1`), 3_000);
  await sleep(150);
  await shot('build-sessions.png');
  await press('unselect the screen', '[data-remove-screen]');
  const queued = () => js<number>(`document.querySelectorAll('[data-dock-screen]').length`);
  await until('screen removed', async () => (await queued()) === 0, 2_000);
  for (const selector of ['.chat-head .btn', '.chat-where button:last-of-type', '.chat-where button:first-of-type']) {
    await press('queue the screen in the dock', terminal + ' [data-share-screen]');
    await until('one snapshot', async () => (await queued()) === 1, 2_000);
    await press('change conversation in the chat card', selector);
    await until('pending screen cleared on chat reset or folder change', async () => (await queued()) === 0, 2_000);
  }
  await press('choose one of the three screens', terminal + ' [data-share-screen]');
  await until('selected screen', async () => (await queued()) === 1, 2_000);
  if (await js<string | null>(DOCK_TYPE)) throw new Error('could not type a prompt with a screen');
  await until('send with screen', () => js<boolean>(click('[data-dock-send]')), 3_000);
  await until('a single clickable screen link and no leftover draft snapshots', () => js<boolean>(`
    !document.querySelector('[data-dock-screen]') && document.querySelectorAll('[data-shared-screen]').length === 1 &&
    !!document.querySelector('[data-dock-answer] details') && !document.querySelector('[data-dock-running="true"]')`), 20_000);
  await sleep(180);
  await shot('build-founder.png');
  await press('go back to the shared terminal', '[data-shared-screen]');
  await until('that shell in front', () => js<boolean>(`!!document.querySelector('[data-tile][data-focused] [data-session-id="${firstId}"]')`), 3_000);
  for (let n = 3; n > 0; n--) {
    await press('end a disposable session', '[data-local-session] [data-end-session]');
    await until('confirmation', () => js<boolean>(`!!document.querySelector('[data-confirm-end]')`), 2_000);
    if ((await seen()).tiles.length !== n + 2) throw new Error('a terminal was closed before confirmation');
    await press('confirm end', '[data-confirm-end]');
    await until('the session and its card to close', async () => (await seen()).tiles.length === n + 1, 3_000);
  }
  await until('no disposable shells left', () => js<boolean>(`!document.querySelector('.term-host, [data-local-session]')`), 3_000);
  await press('Fit', '[data-space-fit]');
  await sleep(200);
  await press('empty stack', '[data-stack-canvas]');
  await until('a visible option to start a stack without any running sessions', () => js<boolean>(`
    !!document.querySelector('[data-stack-start]')?.clientWidth && !document.querySelector('[data-tile-kind=chat]').clientWidth`), 2_000);
  await sleep(200);
  await shot('build-empty-stack.png');
  await press('open empty stack in Terminal', '[data-main-nav] [data-tab="terminal"]');
  await until('empty stack with no phantom shell', () => js<boolean>(`!!document.querySelector('[data-empty-mirror]') &&
    !document.querySelector('.term-host, [data-local-session]')`), 3_000);
  await press('back to Build', '[data-main-nav] [data-tab="build"]');
  await press('restore the live cards', '[data-stack-canvas]');
  await until('the original chat restored', () => js<boolean>(`!!document.querySelector('[data-tile-kind=chat]').clientWidth`), 2_000);

  const choose = async (id: string) => {
    await press('device picker', '[data-device-switch]');
    await until('the device list', () => js<boolean>(`!!document.querySelector('[data-device-choice="${id}"]')?.clientWidth`), 2_000);
    await press('device', `[data-device-choice="${id}"]`);
  };
  await press('device picker', '[data-device-switch]');
  await until('the offline Studio', () => js<boolean>(`!!document.querySelector('[data-device-choice="studio"]')?.disabled`), 2_000);
  await sleep(230);
  await shot('device-picker.png');
  await press('Mini', '[data-device-choice="mini"]');
  await until('the Mini workspace without local sessions', () => js<boolean>(`
    !!document.querySelector('[data-build] [data-session-row="paradev/mini/remote/alpha"]') &&
    !document.querySelector('[data-build] [data-local-session]') &&
    !!document.querySelector('[data-dock-input]')?.placeholder.includes('this Mac')`), 3_000);
  await until('the device popover to close', () => js<boolean>(`!document.querySelector('[data-device-menu]')`), 2_000);
  const nameFits = await js<boolean>(`[...document.querySelectorAll('[data-device-switch] span')].some(el =>
    el.textContent === 'Founder Mac mini' && el.scrollWidth <= el.clientWidth && el.clientWidth > 0)`);
  await shot('build-remote.png');
  await press('review End on Mini', '[data-build] [data-session-row="paradev/mini/remote/alpha"] [data-end-session]');
  await until('both device and workspace on the confirmation', () => js<boolean>(`(() => {
    const text = document.querySelector('[data-build] [data-session-row] [role="alert"]')?.textContent;
    return text?.includes('Founder Mac mini') && text.includes('Desktop');
  })()`), 2_000);
  await press('cancel End', '[data-build] [data-session-row] [role="alert"] button');
  await press('Terminal', '[data-tab="terminal"]');
  await until('Remote Terminal without starting a local shell', () => js<boolean>(`
    !!document.querySelector('[data-remote-terminal="mini"]')?.clientWidth && !document.querySelector('.term-host')`), 3_000);
  await js(`(() => {
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-connecting]')?.textContent.includes('Mac mini')) {
        document.body.dataset.sawConnecting = 'yes';
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  })()`);
  await press('existing Mini session', '[data-remote-terminal] [data-session-row] button');
  await until('a remote pane', () => js<boolean>(`!!document.querySelector('[data-remote-terminal] [data-space-terminal="paradev/mini/remote/alpha"]')`), 3_000);
  await press('another Mini session as a split', '[data-remote-terminal] [data-session-row="paradev/mini/remote/beta"] [data-split-session]');
  await until('two remote panes in Terminal', () => js<boolean>(`document.querySelectorAll('[data-remote-terminal] [data-space-terminal]').length === 2`), 3_000);
  await shot('terminal-remote.png');
  await js(`(() => {
    const select = document.querySelector('[data-remote-terminal] select');
    select.value = '';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await until('the separate sidebar choice to clear', () => js<boolean>(`document.querySelector('[data-remote-terminal] select').value === ''`), 2_000);
  await js(`document.querySelector('[data-remote-terminal] [aria-label="New tab"]').dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }))`);
  await until('the remote preset menu', () => js<boolean>(`
    !!document.querySelector('[data-remote-terminal] [data-presets-bar]') &&
    document.querySelectorAll('[data-add-tab]').length === 3`), 2_000);
  await press('New tab in the active project', '[data-add-tab="shell"]');
  await until('New tab to use the focused terminal workspace', () => js<boolean>(`
    document.querySelector('[data-remote-terminal] select').value === 'remote'`), 2_000);
  await press('Build', '[data-tab="build"]');
  await until('the selected device shared between tabs', () => js<boolean>(`!!document.querySelector('[data-build] [data-session-row="paradev/mini/remote/alpha"]')?.clientWidth`), 3_000);
  await press('Mini terminal on canvas', '[data-build] [data-session-row] button');
  await until('the remote terminal card', () => js<boolean>(`!!document.querySelector('[data-build] [data-space-terminal="paradev/mini/remote/alpha"]')`), 3_000);
  // Tag xterm itself. The fixture refuses real SSH, but a replacement view would still lose scrollback.
  const alpha = '[data-build] [data-space-terminal="paradev/mini/remote/alpha"] .term-host';
  await until('mounted Mini terminal', () => js<boolean>(`!!document.querySelector('${alpha}')`), 2_000);
  await js(`document.querySelector('${alpha}').dataset.smokeParked = 'yes'`);
  await press('second Mini chat', '[data-build] [data-session-row="paradev/mini/remote/beta"] button');
  await until('second Mini shell on canvas', () => js<boolean>(`!!document.querySelector('[data-build] [data-space-terminal="paradev/mini/remote/beta"] .term-host')`), 2_000);
  await press('group remote chats', '[data-build] [data-group-chats]');
  await until('inactive remote tab', () => js<boolean>(`!!document.querySelector('#terminal-parking [data-smoke-parked]')`), 2_000);
  await press('remote group in ADE', '[data-main-nav] [data-tab="terminal"]');
  await until('two remote ADE tabs', () => js<boolean>(`document.querySelectorAll('[data-canvas-pane] [data-chat-tab]').length === 2`), 2_000);
  await press('return to remote group', '[data-main-nav] [data-tab="build"]');
  await until('back in Build', () => js<boolean>(`!!document.querySelector('[data-build]').clientWidth`), 2_000);
  await press('close second remote view', '[data-tile-kind="terminal"]:not([hidden]) [data-tile-close]');
  await until('same parked Mini terminal after leaving the ADE', () => js<boolean>(`document.querySelector('${alpha}')?.dataset.smokeParked === 'yes'`), 2_000);
  if (await js<boolean>(`!!document.querySelector('[data-build] [data-pop-tab]')`)) await press('separate from agent chat', '[data-build] [data-pop-tab]');
  // Doop setup always opens its own local shell. Keep the real clipboard and both agent configs untouched.
  await press('Build plugins', '[data-side-plugins]');
  await press('choose Doop', '[data-doop-setup]');
  await until('Claude setup', () => js<boolean>(`!!document.querySelector('[data-plugin-setup="doop"] code')`), 3_000);
  await js(`(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async text => { document.body.dataset.setupCommand = text; },
    }});
    [...document.querySelectorAll('[data-plugin-setup] button')].find(b => b.textContent.includes('open shell')).click();
  })()`);
  await until('new Home shell alongside the Mini session', () => js<boolean>(`
    !document.querySelector('[data-settings-popup]') &&
    document.body.dataset.setupCommand === 'claude mcp add --scope user --transport http doop https://doop.design/mcp' &&
    document.querySelectorAll('[data-build] [data-space-terminal] .xterm-screen').length === 2 &&
    !!document.querySelector('[data-build] [data-session-row="paradev/mini/remote/alpha"]') &&
    [...document.querySelectorAll('[data-build] [data-tile-title]')].some(el => el.textContent.includes('Home'))`), 6_000);
  await js(`delete navigator.clipboard; delete document.body.dataset.setupCommand`);
  await choose('local');
  await press('end the disposable plugin shell', '[data-build] [data-local-session] [data-end-session]');
  await press('confirm the disposable shell', '[data-confirm-end]');
  await until('only the Mini terminal remains', () => js<boolean>(`document.querySelectorAll('[data-build] [data-tile-kind="terminal"]').length === 1`), 3_000);
  await until('local list with the placed Mini terminal still on the canvas', () => js<boolean>(`
    !document.querySelector('[data-build] [data-session-row="paradev/mini/remote/alpha"]') &&
    !!document.querySelector('[data-build] [data-tile-kind="terminal"] [data-tile-title]')?.textContent.includes('Mac mini')`), 3_000);
  await press('detach the Mini session', '[data-build] [data-tile-kind="terminal"] [data-tile-close]');
  await until('Mini terminal removed', () => js<boolean>(`!document.querySelector('[data-build] [data-tile-kind="terminal"]')`), 3_000);

  await until('unused remote bridges released', () => js<boolean>(`!document.querySelector('.term-host')`), 2_000);
  if (!(await js<boolean>(`document.body.dataset.sawConnecting === 'yes'`))) throw new Error('No remote connection status');
  if (!nameFits) throw new Error('The name of the selected device is clipped');
  await checkMachines(wc, shot);

  return `Space: ${first.tiles.length} cards at ${first.zoom}%, status live, see-through page; ${chat}; bar: answer of ${dock.answer.length} chars in the same conversation; main sidebar folded and showed BUILD's layer, no FounderOS pages listed; restored a dragged session, expanded and zoomed one terminal, tested the zoom hold, layering tools and three reversible columns, opened three side terminals, checked screen selection and confirmed End, switched devices across both tabs and split remote sessions; Arrange and zoom ${z0}%→${z1}%`;
}

async function checkMachines(wc: WebContents, shot: (name: string) => Promise<void>) {
  const { press, js, until } = drive(wc);
  const visible = (selector: string) => until(selector, () => js<boolean>(
    '!!document.querySelector(' + JSON.stringify(selector) + ')?.clientWidth'), 3000);
  const menu = async (kind: string) => {
    await press(kind, '[data-machine-picker="' + kind + '"]');
    await visible('[data-machine-choice="' + kind + '"]');
  };
  const vm = '[data-machine-choice="vm"]';
  const sandbox = '[data-machine-choice="sandbox"]';
  const vmCard = '[data-machine-kind="vm"]';
  const boxCard = '[data-machine-kind="sandbox"]';
  await press('fold workspace list', '[data-tab="build"]');
  await js(`document.querySelectorAll('[data-tile-close]').forEach(el => el.click())`);
  await menu('vm');
  await visible('[data-machine-menu="vm"] [data-open-macs]');
  await press('add the running VM', vm);
  await visible(vmCard + '[data-state="running"]');
  await press('request stop', '[data-machine-action="stop"]');
  await visible('[data-machine-confirm]');
  await press('cancel stop', '[data-machine-cancel]');
  await press('check the preview fallback', '[data-preview-toggle]');
  await visible('[data-preview-error]');
  await press('close preview', '[data-preview-toggle]');
  await press('close a card without stopping the VM', '[data-tile-kind="machine"] [data-tile-close]');
  await until('no machine card', () => js<boolean>(`!document.querySelector('[data-machine-kind]')`), 2000);
  await menu('vm');
  if (!await js<boolean>(`(() => {
    const button = document.querySelector('${vm}');
    const canvas = document.querySelector('[data-space]');
    const box = canvas.getBoundingClientRect();
    const dataTransfer = new DataTransfer();
    const ev = type => new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 });
    button.dispatchEvent(ev('dragstart'));
    const ok = !canvas.dispatchEvent(ev('dragover'));
    canvas.dispatchEvent(ev('drop'));
    button.dispatchEvent(ev('dragend'));
    return ok;
  })()`)) throw new Error('machine drag refused');
  await visible(vmCard + '[data-state="running"]');
  await menu('sandbox');
  await press('add sandbox alongside VM', sandbox);
  await visible(boxCard);
  await press('watch sandbox', boxCard + ' [data-machine-live]');
  await visible(boxCard + ' [data-live-activity]');
  await press('close sandbox activity', boxCard + ' [data-machine-live]');
  await press('request pause', '[data-machine-action="pause"]');
  await visible('[data-machine-confirm]');
  if (!await js<boolean>(`document.activeElement?.textContent === 'Cancel'`)) throw new Error('Power confirmation should default to Cancel');
  if (!await js<boolean>(`!!document.querySelector('${boxCard}[data-state="running"]')`)) throw new Error('pause did not wait for confirmation');
  await press('confirm pause', '[data-machine-confirm]');
  await visible(boxCard + '[data-state="paused"]');
  await sleep(350);
  await shot('machines.png');
  await menu('vm');
  await sleep(350);
  if (!await js<boolean>(`document.querySelector('[data-machine-menu="vm"]').clientWidth >= 310`)) throw new Error('Machine picker styles missing');
  await shot('machine-picker.png');
  await press('edit the VM from the picker', '[data-machine-menu="vm"] [data-machine-edit]');
  await visible('[data-vm-name]');
  await js(`(() => {
    const input = document.querySelector('[data-vm-name]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Design Mac');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(250);
  await shot('vm-editor.png');
  wc.send(CH.menu, { type: 'close-terminal' });
  await until('Cmd+W cancels just the VM dialog', () => js<boolean>(`!document.querySelector('[data-vm-editor]') &&
    !!document.querySelector('[data-machine-menu="vm"]')`), 2_000);
  await press('open VM editor again', '[data-machine-menu="vm"] [data-machine-edit]');
  await visible('[data-vm-name]');
  await js(`(() => {
    const input = document.querySelector('[data-vm-name]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Design Mac');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await press('save VM display name', '[data-vm-save]');
  await until('renamed VM card', () => js<boolean>(`[...document.querySelectorAll('[data-tile-title]')].some(el => el.textContent === 'Design Mac')`), 3000);
  if (!await js<boolean>(`!!document.querySelector('${vm}')?.clientWidth`)) await menu('vm');
  await press('locate existing machine', vm);
  await sleep(200);
  if (await js<number>(`document.querySelectorAll('[data-machine-kind]').length`) !== 2) throw new Error('duplicate machine card');
  await press('edit from the placed VM', vmCard + ' [data-machine-edit]');
  await visible('[data-vm-reset]');
  await press('restore provider name', '[data-vm-reset]');
  await press('save original name', '[data-vm-save]');
  await until('original name restored', () => js<boolean>(`![...document.querySelectorAll('[data-tile-title]')].some(el => el.textContent === 'Design Mac')`), 3000);
  await menu('sandbox');
  await press('new sandbox', '[data-machine-new]');
  await visible('[data-machine-name]');
  await js(`(() => {
    const input = document.querySelector('[data-machine-name]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'new-build');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await visible('[data-machine-create]:enabled');
  await press('create in smoke inventory', '[data-machine-create]');
  await until('new sandbox placed', () => js<boolean>(`document.querySelectorAll('[data-machine-kind]').length === 3 &&
    [...document.querySelectorAll('[data-tile-title]')].some(el => el.textContent === 'new-build')`), 3000);
  await press('restore workspace list', '[data-tab="build"]');
}
