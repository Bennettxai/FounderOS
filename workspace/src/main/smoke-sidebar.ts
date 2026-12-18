/**
 * The sidebar and toolbar half of the smoke run's TERMINAL step. It runs
 * after the step's own checks, with Home on show and two shells side by
 * side, and leaves things as it found them.
 *
 * What it checks does not depend on which workspaces the person happens to
 * have. The sidebar lists the two built-ins. When Paradev answered, every
 * project and workspace of the list is drawn, in the list's order, and a
 * listed workspace whose folder is there can be picked: it gets a shell that
 * starts in that folder (`pwd`, printed on screen, ends with the folder's
 * name), the toolbar names it, and Home's terminals are still running on the
 * way back. When the list came from the git fallback, or from nowhere, the
 * run still passes and the log says which. The search field, a folded
 * project, the collapsed sidebar, a row's right-click menu and the toolbar's
 * Open button are checked on whatever is listed.
 *
 * Workspace names, ids and folders stay in the page and in this
 * function's memory. The log gets counts.
 *
 * The step's one picture, terminal.png, shows how this leaves the screen. To
 * look at the states in between (a listed workspace on show, the menus, the
 * notice, a search, a folded project, the collapsed sidebar), run the smoke
 * with FOUNDEROS_SMOKE_SIDEBAR_SHOTS=1: each is saved as sidebar-<state>.png
 * beside it. Those pictures show real workspace names, like terminal.png.
 *
 * What is remembered between launches is read back only when the page loads,
 * so checking it means loading the page again, which ends every terminal the
 * step had on screen. That check is therefore asked for by name, with
 * FOUNDEROS_SMOKE_SIDEBAR_RELOAD=1, and runs last (see `rememberedAfterReload`).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { SmokeContext } from './smoke';
import { hasOutputLine, stripAnsi } from './smoke-util';

/** The sidebar as the page reports it. Counts and built-in ids only. */
type SidebarSeen = {
  status: string;
  source: string;
  /** Rows of the This Mac group, openable or not: 'home', 'repo'. */
  builtins: string[];
  /** Rows under projects that can be opened. */
  listed: number;
  /** Rows that cannot be opened: their folder is missing. */
  missing: number;
  projects: number;
  stats: number;
  notices: Array<{ tone: string; text: string }>;
  summary: string;
  current: string | null;
  width: number;
};

const SIDEBAR = `(() => {
  const sidebar = document.querySelector('[data-panel="terminal"] [data-workspace-sidebar]');
  if (!sidebar) return null;
  const rows = [...sidebar.querySelectorAll('button[data-workspace]')];
  const current = rows.find((r) => r.getAttribute('aria-current') === 'true');
  return {
    status: sidebar.getAttribute('data-list-status') || '',
    source: sidebar.getAttribute('data-list-source') || '',
    builtins: [...sidebar.querySelectorAll('[data-builtin-section] [data-workspace-kind="builtin"]')].map(
      (r) => r.getAttribute('data-workspace') || (r.hasAttribute('data-workspace-missing') ? 'missing' : ''),
    ),
    listed: rows.filter((r) => r.getAttribute('data-workspace-kind') === 'listed').length,
    missing: sidebar.querySelectorAll('[data-workspace-missing]').length,
    projects: sidebar.querySelectorAll('[data-project]').length,
    stats: sidebar.querySelectorAll('[data-diff-stat]').length,
    notices: [...sidebar.querySelectorAll('[data-list-notice]')].map((n) => ({
      tone: n.getAttribute('data-list-notice') || '',
      text: n.textContent.trim(),
    })),
    summary: (sidebar.querySelector('[data-list-summary]') || { textContent: '' }).textContent.trim(),
    current: current ? current.getAttribute('data-workspace') : null,
    width: sidebar.getBoundingClientRect().width,
  };
})()`;

/** The list as main gives it, held against what is drawn. Booleans and counts, and one workspace to try (never logged). */
type ListCheck = {
  ok: boolean;
  source: string;
  projects: number;
  workspaces: number;
  existing: number;
  /** Every project and workspace is drawn, in the list's order, openable exactly when its folder is there. */
  drawnInOrder: boolean;
  /** Every Paradev workspace can be told from a built-in. */
  pick: { id: string; folder: string } | null;
};

/** Runs in the page: main's list, asked for once and kept, so the checks below hold one answer against the screen. */
const LIST = `(window.__smokeList || (window.__smokeList = window.founderos.workspaces.list()))`;

/** Runs in the page: forget that answer and have the sidebar read again too. */
const READ_AGAIN = `(() => {
  window.__smokeList = null;
  const button = document.querySelector('[data-panel="terminal"] [data-workspace-refresh]');
  if (button) button.click();
  return true;
})()`;

const LIST_CHECK = `(async () => {
  const result = await ${LIST};
  if (!result.ok) return { ok: false, source: '', projects: 0, workspaces: 0, existing: 0, drawnInOrder: false, pick: null };
  const sidebar = document.querySelector('[data-panel="terminal"] [data-workspace-sidebar]');
  const sections = sidebar ? [...sidebar.querySelectorAll('[data-project]')] : [];
  let drawnInOrder = sections.length === result.projects.length;
  let workspaces = 0;
  let existing = 0;
  let pick = null;
  result.projects.forEach((project, i) => {
    const rows = sections[i] ? [...sections[i].querySelectorAll('[data-workspace-kind="listed"]')] : [];
    if (rows.length !== project.workspaces.length) drawnInOrder = false;
    project.workspaces.forEach((w, j) => {
      workspaces += 1;
      if (w.exists) existing += 1;
      const row = rows[j];
      const openable = !!row && row.tagName === 'BUTTON' && row.getAttribute('data-workspace') === w.id;
      const closed = !!row && row.tagName !== 'BUTTON' && row.hasAttribute('data-workspace-missing');
      if (w.exists ? !openable : !closed) drawnInOrder = false;
      if (!pick && w.exists && openable) pick = { id: w.id, folder: w.path.split('/').filter(Boolean).pop() || '' };
    });
  });
  return { ok: true, source: result.source, projects: result.projects.length, workspaces, existing, drawnInOrder, pick };
})()`;

/** The toolbar held against the list's own record of the workspace on show. */
type ToolbarCheck = { name: boolean; path: boolean; branch: boolean; hasBranch: boolean; openButton: boolean; openMenu: boolean };

const toolbarCheck = (id: string) => `(async () => {
  const result = await ${LIST};
  const all = result.ok ? [...result.builtins, ...result.projects.flatMap((p) => p.workspaces)] : [];
  const w = all.find((x) => x.id === ${JSON.stringify(id)});
  const bar = document.querySelector('[data-panel="terminal"] [data-workspace-toolbar]');
  if (!w || !bar) return null;
  const text = (sel) => ((bar.querySelector(sel) || { textContent: '' }).textContent || '').trim();
  const pathEl = bar.querySelector('[data-toolbar-path]');
  return {
    name: text('[data-toolbar-name]') === w.name,
    path: !!pathEl && pathEl.getAttribute('title') === w.path && text('[data-toolbar-path]').length > 0,
    branch: w.branch ? text('[data-toolbar-branch]') === w.branch : true,
    hasBranch: !!bar.querySelector('[data-toolbar-branch]'),
    openButton: !!bar.querySelector('[data-open-primary]'),
    openMenu: !!bar.querySelector('[data-open-menu]'),
  };
})()`;

type Pane = { id: string; width: number };

/** The terminals on show, left to right. */
const PANES = `(() =>
  [...document.querySelectorAll('[data-panel="terminal"] .term-host[data-session-id]')]
    .map((host) => ({ id: host.getAttribute('data-session-id'), left: host.getBoundingClientRect().left, width: host.getBoundingClientRect().width }))
    .sort((a, b) => a.left - b.left)
    .map(({ id, width }) => ({ id, width })))()`;

const click = (selector: string) => `(() => {
  const el = document.querySelector(${JSON.stringify(`[data-panel="terminal"] ${selector}`)});
  if (!el) return false;
  el.click();
  return true;
})()`;

const selectRow = (id: string) => click(`button[data-workspace=${JSON.stringify(id)}]`);

/** True when a terminal shows a line that is an absolute path ending in that folder (wrapped over two rows or not). */
const pathOnScreen = (session: string, folder: string) => `(() => {
  const rows = document.querySelector('[data-session-id=${JSON.stringify(session)}] .xterm-rows');
  if (!rows) return false;
  const lines = [...rows.children].map((r) => r.textContent);
  const end = '/' + ${JSON.stringify(folder)};
  const isIt = (line) => line.trim().startsWith('/') && line.trim().endsWith(end);
  return lines.some((line, i) => isIt(line) || isIt(line + (lines[i + 1] || '')));
})()`;

const rowOnScreen = (session: string, line: string) => `(() => {
  const rows = document.querySelector('[data-session-id=${JSON.stringify(session)}] .xterm-rows');
  return !!rows && [...rows.children].some((r) => r.textContent.trim() === ${JSON.stringify(line)});
})()`;

/** Type into the search field the way React hears it. */
const search = (text: string) => `(() => {
  const input = document.querySelector('[data-panel="terminal"] [data-workspace-search]');
  if (!input) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`;

const SEARCH_ESCAPE = `(() => {
  const input = document.querySelector('[data-panel="terminal"] [data-workspace-search]');
  if (!input) return false;
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  return true;
})()`;

type SearchSeen = { value: string; rows: number; home: boolean; noMatches: boolean };

const SEARCH_SEEN = `(() => {
  const sidebar = document.querySelector('[data-panel="terminal"] [data-workspace-sidebar]');
  const input = sidebar && sidebar.querySelector('[data-workspace-search]');
  if (!sidebar || !input) return null;
  return {
    value: input.value,
    rows: sidebar.querySelectorAll('[data-workspace-kind]').length,
    home: !!sidebar.querySelector('button[data-workspace="home"]'),
    noMatches: !!sidebar.querySelector('[data-no-matches]'),
  };
})()`;

/** The first project section: folded or not, and how many rows it draws against the count on its header. */
type FoldSeen = { collapsed: boolean; rows: number; count: number; remembered: number };

const FOLD_SEEN = `(() => {
  const section = document.querySelector('[data-panel="terminal"] [data-workspace-sidebar] [data-project]');
  if (!section) return null;
  let remembered = -1;
  try {
    remembered = (JSON.parse(localStorage.getItem('founderos.terminal.sidebar.v1') || '{}').collapsed || []).length;
  } catch {}
  return {
    collapsed: section.getAttribute('data-collapsed') === 'true',
    rows: section.querySelectorAll('[data-workspace-kind]').length,
    count: Number((section.querySelector('[data-project-count]') || { textContent: '' }).textContent),
    remembered,
  };
})()`;

type CollapseSeen = { sidebar: boolean; sidebarWidth: number; toggleInToolbar: boolean; toggleInSidebar: boolean; remembered: boolean | null };

const COLLAPSE_SEEN = `(() => {
  const root = document.querySelector('[data-panel="terminal"]');
  const sidebar = root.querySelector('[data-workspace-sidebar]');
  let remembered = null;
  try {
    remembered = localStorage.getItem('founderos.nav.layer') === '0'; // the app remembers whether a screen's layer shows (shell/nav.ts)
  } catch {}
  return {
    sidebar: !!sidebar,
    sidebarWidth: sidebar ? sidebar.getBoundingClientRect().width : 0,
    toggleInToolbar: !!root.querySelector('[data-workspace-toolbar] [data-sidebar-toggle]'),
    toggleInSidebar: !!root.querySelector('[data-workspace-sidebar] [data-sidebar-toggle]'),
    remembered,
  };
})()`;

/** What the last launch would find remembered as the workspace on show. */
const REMEMBERED_SELECTION = `(() => {
  try {
    return JSON.parse(localStorage.getItem('founderos.terminal.sidebar.v1') || '{}').selected || null;
  } catch {
    return null;
  }
})()`;

/** Right-click a row, as the mouse would. */
const openRowMenu = (id: string) => `(() => {
  const row = document.querySelector('[data-panel="terminal"] button[data-workspace=${JSON.stringify(id)}]');
  if (!row) return false;
  const r = row.getBoundingClientRect();
  row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: r.left + 20, clientY: r.top + r.height / 2 }));
  return true;
})()`;

const OPEN_OPEN_MENU = `(() => {
  const button = document.querySelector('[data-panel="terminal"] [data-open-menu]');
  if (!button) return false;
  button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }));
  return true;
})()`;

/** The items of the menu that is open on <body>, or null. */
const menuItems = (slot: 'context-menu-content' | 'dropdown-menu-content') => `(() => {
  const menu = document.querySelector('body > [data-radix-popper-content-wrapper] [data-slot="${slot}"]');
  return menu ? [...menu.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent.trim()) : null;
})()`;

const CLOSE_MENU = `(() => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  return true;
})()`;

type NoticeSeen = Array<{ tone: string; text: string }>;

const NOTICES = `[...document.querySelectorAll('[data-panel="terminal"] [data-workspace-notice]')].map((n) => ({
  tone: n.getAttribute('data-workspace-notice'),
  text: (n.querySelector('span') || { textContent: '' }).textContent.trim(),
}))`;

const DISMISS_NOTICES = `(() => {
  for (const b of document.querySelectorAll('[data-panel="terminal"] [data-workspace-notice] button[aria-label="Dismiss"]')) b.click();
  return true;
})()`;

/** Note every session that ends from here on (the same list the step's own checks keep). */
const WATCH_EXITS = `(() => {
  if (!window.__smokeExits) {
    window.__smokeExits = [];
    window.founderos.pty.onExit((id) => window.__smokeExits.push(id));
  }
  return true;
})()`;

const hasExited = (id: string) => `(window.__smokeExits || []).includes(${JSON.stringify(id)})`;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function waitFor<T>(what: string, probe: () => Promise<T | null | undefined | false>, timeoutMs: number, everyMs = 150): Promise<T> {
  const until = Date.now() + timeoutMs;
  let last = '';
  for (;;) {
    try {
      const v = await probe();
      if (v !== null && v !== undefined && v !== false) return v as T;
    } catch (err) {
      last = msg(err);
    }
    if (Date.now() > until) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}${last ? ` (${last})` : ''}`);
    await sleep(everyMs);
  }
}

const REVEAL = 'Reveal in Finder';
const IN_PARADEV = 'Open in Paradev';
const COPY = 'Copy Path';
const REFUSED = 'A smoke test opens nothing outside the app.';

export async function smokeSidebar(ctx: SmokeContext): Promise<void> {
  const wc = ctx.win.webContents;
  const js = <T>(code: string): Promise<T> => wc.executeJavaScript(code, true) as Promise<T>;
  const done: string[] = [];
  /** A picture of the state in between, when asked for. */
  const shot = async (state: string) => {
    if (!process.env.FOUNDEROS_SMOKE_SIDEBAR_SHOTS) return;
    await sleep(250);
    await fs.writeFile(path.join(ctx.dir, `sidebar-${state}.png`), (await wc.capturePage()).toPNG());
  };

  // Where the step's own checks left things: Home on show, its two shells side by side.
  const before = await js<Pane[]>(PANES);
  const [first] = before;
  if (before.length !== 2 || !first) throw new Error(`the sidebar checks expect Home's two terminals on show, found ${before.length}`);
  const asBefore = (what: string) =>
    waitFor(
      what,
      async () => {
        const now = await js<Pane[]>(PANES);
        return now.length === before.length && now.every((p, i) => p.id === before[i]?.id && Math.abs(p.width - (before[i]?.width ?? 0)) < 1);
      },
      15_000,
    );

  // The list has answered, one way or the other.
  const seen = await waitFor(
    'the workspace list to answer',
    async () => {
      const s = await js<SidebarSeen | null>(SIDEBAR);
      return s && s.status !== 'loading' ? s : null;
    },
    30_000,
  );
  if (seen.current !== 'home') throw new Error('Home is not the workspace on show');
  if (seen.builtins[0] !== 'home') throw new Error(`the This Mac group does not start with Home: ${JSON.stringify(seen.builtins)}`);
  const said = seen.notices.map((n) => `${n.tone}: ${n.text}`).join(' | ') || 'nothing';

  let from: string;
  if (seen.status === 'failed') {
    // No list at all: the built-ins the app config knows are what is left.
    if (!seen.notices.some((n) => n.tone === 'error')) throw new Error('the list failed and the sidebar does not say so');
    from = `the list could not be read (the sidebar says: ${said}); ${seen.builtins.length} built-in workspaces`;
  } else {
    if (seen.builtins.length !== 2) throw new Error(`the This Mac group has ${seen.builtins.length} rows, not Home and the repo`);
    if (seen.source === 'paradev') {
      from = `Paradev's list: ${seen.projects} projects, ${seen.listed + seen.missing} workspaces (${seen.missing} with a missing folder)`;
    } else {
      // The fallback, or nobody: say which, and why Paradev did not answer.
      if (!seen.notices.some((n) => n.tone === 'warn')) throw new Error(`the list came from "${seen.source}" and the sidebar does not say why`);
      from = `the list came from ${seen.source === 'git-worktree' ? 'the git worktree fallback' : 'nowhere'} (the sidebar says: ${said}); ${seen.projects} projects, ${seen.listed + seen.missing} workspaces`;
    }
    if (!seen.summary) throw new Error('the foot of the sidebar does not say what is listed');
  }
  done.push(`2 built-ins first; ${from}`);

  // What is drawn is what main listed, in its order. The two were read a
  // moment apart, so a list that changed in between gets a second look.
  let list = await js<ListCheck>(LIST_CHECK);
  if (seen.status === 'ready') {
    let drawn = '';
    list = await waitFor(
      'the sidebar to draw the list as main gives it',
      async () => {
        const l = await js<ListCheck>(LIST_CHECK);
        const s = await js<SidebarSeen | null>(SIDEBAR);
        drawn = `${l.projects} projects and ${l.workspaces} workspaces listed by "${l.source}", ${s?.projects} and ${(s?.listed ?? 0) + (s?.missing ?? 0)} drawn from "${s?.source}"`;
        if (l.ok && s && l.source === s.source && l.drawnInOrder) return l;
        await js(READ_AGAIN);
        throw new Error(drawn);
      },
      30_000,
      1_500,
    );
    if (seen.source === 'paradev' && list.workspaces > 0 && seen.projects < 1) throw new Error(`Paradev listed workspaces and no project section is drawn: ${drawn}`);
  }

  // A listed workspace opens its own shell in its own folder; Home's run on.
  const pick = seen.status === 'ready' ? list.pick : null;
  if (pick) {
    await js(WATCH_EXITS);
    if (!(await js<boolean>(selectRow(pick.id)))) throw new Error('the listed workspace has no row to click');
    const shell = await waitFor(
      "the listed workspace's own shell",
      async () => {
        const now = await js<Pane[]>(PANES);
        const [only] = now;
        return now.length === 1 && only && !before.some((p) => p.id === only.id) ? only.id : null;
      },
      15_000,
    );
    if ((await js<SidebarSeen | null>(SIDEBAR))?.current !== pick.id) throw new Error('the listed workspace was clicked and is not the one on show');
    await js(`window.founderos.pty.write(${JSON.stringify(shell)}, 'pwd\\r'), true`);
    const end = `/${pick.folder}`;
    await waitFor(
      "pwd from the listed workspace's shell to end with its folder",
      async () =>
        stripAnsi(ctx.ptyOutput(shell))
          .split(/\r?\n|\r/)
          .some((line) => line.trim().startsWith('/') && line.trim().endsWith(end)),
      20_000,
    );
    await waitFor('that folder on screen', () => js<boolean>(pathOnScreen(shell, pick.folder)), 5_000);

    const bar = await js<ToolbarCheck | null>(toolbarCheck(pick.id));
    if (!bar || !bar.name || !bar.path || !bar.branch || !bar.openButton || !bar.openMenu) {
      throw new Error(`the toolbar does not show the listed workspace: ${JSON.stringify(bar)}`);
    }
    if ((await js<string | null>(REMEMBERED_SELECTION)) !== pick.id) throw new Error('the workspace on show was not remembered');

    // Its Open menu offers Paradev (when Paradev listed it); the button itself is refused here, and says so.
    if (!(await js<boolean>(OPEN_OPEN_MENU))) throw new Error('no menu on the Open button');
    const openItems = await waitFor('the Open menu', () => js<string[] | null>(menuItems('dropdown-menu-content')), 5_000);
    const wanted = seen.source === 'paradev' ? [REVEAL, IN_PARADEV, COPY] : [REVEAL, COPY];
    if (openItems.join('|') !== wanted.join('|')) throw new Error(`the Open menu offers ${JSON.stringify(openItems)}`);
    await shot('workspace-open-menu');
    await js(CLOSE_MENU);
    await waitFor('the Open menu to close', async () => (await js<string[] | null>(menuItems('dropdown-menu-content'))) === null, 5_000);

    if (!(await js<boolean>(click('[data-open-primary]')))) throw new Error('no Open button in the toolbar');
    await waitFor(
      'a notice saying why nothing was revealed',
      async () => (await js<NoticeSeen>(NOTICES)).some((n) => n.tone === 'error' && n.text.endsWith(REFUSED)),
      5_000,
    );
    await shot('workspace-notice');
    await js(DISMISS_NOTICES);
    await waitFor('the notice to go when dismissed', async () => (await js<NoticeSeen>(NOTICES)).length === 0, 5_000);

    if (!(await js<boolean>(selectRow('home')))) throw new Error('no Home row to go back to');
    await asBefore("Home's two terminals back, as they were");
    await js(`window.founderos.pty.write(${JSON.stringify(first.id)}, 'echo sidebar-ok\\r'), true`);
    await waitFor('"sidebar-ok" from Home\'s first shell', async () => hasOutputLine(ctx.ptyOutput(first.id), 'sidebar-ok'), 20_000);
    await waitFor('"sidebar-ok" on screen', () => js<boolean>(rowOnScreen(first.id, 'sidebar-ok')), 5_000);
    for (const id of [...before.map((p) => p.id), shell]) {
      if (await js<boolean>(hasExited(id))) throw new Error(`${id} ended when the workspace on show changed`);
    }
    done.push(`a listed workspace opened ${shell} in its own folder, the toolbar named it, Open was refused with a notice, and Home's terminals ran on`);
  } else if (seen.source === 'paradev' && list.existing > 0) {
    throw new Error('Paradev listed a workspace whose folder is there, and none can be picked');
  } else {
    done.push('no listed workspace to open');
  }

  // Home's toolbar: its name and folder, no branch (it is not a checkout), the Open button.
  const homeBar = await js<ToolbarCheck | null>(toolbarCheck('home'));
  if (!homeBar || !homeBar.name || !homeBar.path || homeBar.hasBranch || !homeBar.openButton) {
    throw new Error(`the toolbar does not show Home: ${JSON.stringify(homeBar)}`);
  }

  // A row's right-click menu. Home is not a Paradev workspace, so nothing offers to open it there.
  if (!(await js<boolean>(openRowMenu('home')))) throw new Error('no Home row to right-click');
  const rowItems = await waitFor("Home's row menu", () => js<string[] | null>(menuItems('context-menu-content')), 5_000);
  if (rowItems.join('|') !== [REVEAL, COPY].join('|')) throw new Error(`Home's row menu offers ${JSON.stringify(rowItems)}`);
  await js(CLOSE_MENU);
  await waitFor("Home's row menu to close", async () => (await js<string[] | null>(menuItems('context-menu-content'))) === null, 5_000);
  if (pick && seen.source === 'paradev') {
    await js(openRowMenu(pick.id));
    const items = await waitFor("a Paradev workspace's row menu", () => js<string[] | null>(menuItems('context-menu-content')), 5_000);
    if (items.join('|') !== [REVEAL, IN_PARADEV, COPY].join('|')) throw new Error(`a Paradev workspace's row menu offers ${JSON.stringify(items)}`);
    await shot('row-menu');
    await js(CLOSE_MENU);
    await waitFor('that row menu to close', async () => (await js<string[] | null>(menuItems('context-menu-content'))) === null, 5_000);
  }
  done.push('row menus right');

  if (process.env.FOUNDEROS_SMOKE_SIDEBAR_SHOTS) {
    // The foot of a long list, then back to the top.
    const scrollTo = (end: boolean) =>
      js(`(() => {
        const list = document.querySelector('[data-panel="terminal"] [data-workspace-list]');
        if (list) list.scrollTop = ${end ? 'list.scrollHeight' : '0'};
        return true;
      })()`);
    await scrollTo(true);
    await shot('list-end');
    await scrollTo(false);
  }

  // The search field: nothing for nonsense, Home for "home", everything again after Escape.
  const all = await js<SearchSeen | null>(SEARCH_SEEN);
  if (!all) throw new Error('no search field in the sidebar');
  await js(search('zz-no-workspace-is-called-this-zz'));
  await waitFor('the search to find nothing', async () => {
    const s = await js<SearchSeen | null>(SEARCH_SEEN);
    return !!s && s.rows === 0 && s.noMatches;
  }, 5_000);
  await shot('search-nothing');
  await js(search('home'));
  await waitFor('the search to find Home', async () => {
    const s = await js<SearchSeen | null>(SEARCH_SEEN);
    return !!s && s.home && s.rows >= 1 && s.rows <= all.rows && !s.noMatches;
  }, 5_000);
  await shot('search-home');
  await js(SEARCH_ESCAPE);
  await waitFor('Escape to clear the search', async () => {
    const s = await js<SearchSeen | null>(SEARCH_SEEN);
    return !!s && s.value === '' && s.rows === all.rows;
  }, 5_000);
  done.push('search filtered and Escape cleared it');

  // A project folds shut and open, and the folded state is remembered.
  const open = await js<FoldSeen | null>(FOLD_SEEN);
  if (open) {
    if (open.collapsed || open.rows < 1 || open.rows !== open.count) throw new Error(`the first project is not drawn open with its count: ${JSON.stringify(open)}`);
    await js(click('[data-workspace-sidebar] [data-project-header]'));
    await waitFor('the first project to fold shut', async () => {
      const f = await js<FoldSeen | null>(FOLD_SEEN);
      return !!f && f.collapsed && f.rows === 0 && f.count === open.count && f.remembered === 1;
    }, 5_000);
    await shot('folded');
    await js(click('[data-workspace-sidebar] [data-project-header]'));
    await waitFor('the first project to open again', async () => {
      const f = await js<FoldSeen | null>(FOLD_SEEN);
      return !!f && !f.collapsed && f.rows === open.rows && f.remembered === 0;
    }, 5_000);
    done.push('a project folded and opened');
  }

  // The sidebar collapses to nothing and comes back as wide as it was.
  if (!(await js<boolean>(click('[data-workspace-sidebar] [data-sidebar-toggle]')))) throw new Error('no collapse button in the sidebar');
  await waitFor('the sidebar to collapse', async () => {
    const c = await js<CollapseSeen>(COLLAPSE_SEEN);
    const panes = await js<Pane[]>(PANES);
    const wider = panes.length === 2 && panes.every((p, i) => p.width > (before[i]?.width ?? 0) + 20);
    return !c.sidebar && c.toggleInToolbar && c.remembered === true && wider;
  }, 5_000);
  await shot('collapsed');
  await js(click('[data-workspace-toolbar] [data-sidebar-toggle]'));
  await waitFor('the sidebar to come back', async () => {
    const c = await js<CollapseSeen>(COLLAPSE_SEEN);
    return c.sidebar && Math.abs(c.sidebarWidth - seen.width) < 1 && c.toggleInSidebar && !c.toggleInToolbar && c.remembered === false;
  }, 5_000);
  await asBefore("Home's two terminals as they were once the sidebar came back");
  done.push(`the sidebar collapsed and came back ${Math.round(seen.width)} px wide`);

  const after = await js<SidebarSeen | null>(SIDEBAR);
  if (after?.current !== 'home') throw new Error('Home is not the workspace on show at the end');
  if (pick && (await js<string | null>(REMEMBERED_SELECTION)) !== 'home') throw new Error('Home is not the workspace remembered at the end');
  ctx.log(`smoke: sidebar ok: ${done.join('; ')}; ${after.stats} diff stats on show`);

  if (process.env.FOUNDEROS_SMOKE_SIDEBAR_RELOAD) {
    if (!pick) throw new Error('FOUNDEROS_SMOKE_SIDEBAR_RELOAD needs a listed workspace to remember, and there is none');
    ctx.log(`smoke: sidebar reload ok: ${await rememberedAfterReload(ctx, pick, shot)}`);
  }
}

/** What is on screen once the page has loaded again and TERMINAL is on show. */
type Reloaded = {
  sidebar: boolean;
  toggleInToolbar: boolean;
  /** The toolbar names the workspace that was on show before. */
  named: boolean;
  /** Every terminal in the document, on show or parked. */
  terminals: string[];
  waiting: boolean;
};

const reloaded = (id: string) => `(async () => {
  const root = document.querySelector('[data-panel="terminal"]');
  if (!root) return null;
  const result = await ${LIST};
  const all = result.ok ? result.projects.flatMap((p) => p.workspaces) : [];
  const w = all.find((x) => x.id === ${JSON.stringify(id)});
  const name = root.querySelector('[data-workspace-toolbar] [data-toolbar-name]');
  return {
    sidebar: !!root.querySelector('[data-workspace-sidebar]'),
    toggleInToolbar: !!root.querySelector('[data-workspace-toolbar] [data-sidebar-toggle]'),
    named: !!w && !!name && name.textContent.trim() === w.name,
    terminals: [...document.querySelectorAll('.term-host[data-session-id]')].map((h) => h.getAttribute('data-session-id')),
    waiting: !!root.querySelector('[data-workspaces-waiting]'),
  };
})()`;

/** The sidebar once it is brought back: how wide against TERMINAL, how many projects are folded, which row is on show. */
type Restored = { share: number; folded: number; projects: number; current: string | null; holder: boolean };

const RESTORED = `(() => {
  const root = document.querySelector('[data-panel="terminal"]');
  const sidebar = root.querySelector('[data-workspace-sidebar]');
  if (!sidebar || sidebar.getAttribute('data-list-status') === 'loading') return null;
  const current = sidebar.querySelector('button[data-workspace][aria-current="true"]');
  return {
    share: sidebar.getBoundingClientRect().width / root.getBoundingClientRect().width,
    folded: sidebar.querySelectorAll('[data-project][data-collapsed="true"]').length,
    projects: sidebar.querySelectorAll('[data-project]').length,
    current: current ? current.getAttribute('data-workspace') : null,
    holder: !!sidebar.querySelector('[data-project][data-collapsed="true"] [data-project-header][class~="bg-fill-selected"]'),
  };
})()`;

/**
 * Remembered between launches: pick a listed workspace, fold a project,
 * collapse the sidebar and set its width, then load the page again as a new
 * launch would. TERMINAL must come back on that workspace with its shell (and
 * no shell in Home that nobody asked for), the sidebar still collapsed, and,
 * once it is brought back, as wide as it was left with the project folded.
 *
 * Loading the page again drops every terminal that was on screen, so this
 * runs last and only when asked for.
 */
async function rememberedAfterReload(ctx: SmokeContext, pick: { id: string; folder: string }, shot: (state: string) => Promise<void>): Promise<string> {
  const wc = ctx.win.webContents;
  const js = <T>(code: string): Promise<T> => wc.executeJavaScript(code, true) as Promise<T>;
  const WIDTH = 25;

  if (!(await js<boolean>(selectRow(pick.id)))) throw new Error('the listed workspace has no row to click');
  await waitFor('the listed workspace to be remembered', async () => (await js<string | null>(REMEMBERED_SELECTION)) === pick.id, 5_000);
  await js(click('[data-workspace-sidebar] [data-project-header]'));
  await waitFor('the folded project to be remembered', async () => (await js<FoldSeen | null>(FOLD_SEEN))?.remembered === 1, 5_000);
  await js(click('[data-workspace-sidebar] [data-sidebar-toggle]'));
  await waitFor('the collapsed sidebar to be remembered', async () => (await js<CollapseSeen>(COLLAPSE_SEEN)).remembered === true, 5_000);
  // The width is set by dragging, which the window cannot take here: it is written as a drag would have left it.
  await js(`(() => {
    const key = 'founderos.terminal.sidebar.v1';
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), width: ${WIDTH} }));
    return true;
  })()`);

  await js('location.reload(), true').catch(() => undefined); // the page going away may reject the call
  await waitFor('the page to load again', () => js<boolean>(`document.readyState === 'complete' && !!document.querySelector('[data-tab]')`), 20_000);
  ctx.send({ type: 'select-tab', tab: 'terminal' });

  let last = '';
  const back = await waitFor(
    'TERMINAL to come back on the remembered workspace',
    async () => {
      const r = await js<Reloaded | null>(reloaded(pick.id));
      last = JSON.stringify(r && { ...r, terminals: r.terminals.length });
      if (!r || r.waiting || !r.named || r.terminals.length < 1) throw new Error(last);
      return r;
    },
    30_000,
  );
  const [shell] = back.terminals;
  if (back.terminals.length !== 1 || !shell) throw new Error(`${back.terminals.length} terminals were opened for one remembered workspace`);
  if (back.sidebar || !back.toggleInToolbar) throw new Error(`the sidebar did not stay collapsed: ${last}`);
  await js(`window.founderos.pty.write(${JSON.stringify(shell)}, 'pwd\\r'), true`);
  const end = `/${pick.folder}`;
  await waitFor(
    "pwd from the remembered workspace's shell to end with its folder",
    async () =>
      stripAnsi(ctx.ptyOutput(shell))
        .split(/\r?\n|\r/)
        .some((line) => line.trim().startsWith('/') && line.trim().endsWith(end)),
    20_000,
  );
  await shot('reloaded');

  await js(click('[data-workspace-toolbar] [data-sidebar-toggle]'));
  const restored = await waitFor(
    'the sidebar to come back as it was left',
    async () => {
      const r = await js<Restored | null>(RESTORED);
      last = JSON.stringify(r && { ...r, current: r.current === pick.id }); // never the id itself
      const wide = !!r && Math.abs(r.share - WIDTH / 100) < 0.005;
      // The folded project is the first one; the workspace on show is in it or is another row.
      if (!r || !wide || r.folded !== 1 || !(r.current === pick.id || r.holder)) throw new Error(last);
      return r;
    },
    15_000,
  );
  await shot('reloaded-sidebar');
  if ((await js<Reloaded | null>(reloaded(pick.id)))?.terminals.length !== 1) throw new Error('bringing the sidebar back opened a terminal');
  return `after loading the page again the remembered workspace was on show with one shell (${shell}) in its own folder, the sidebar still collapsed; brought back, it was ${Math.round(restored.share * 100)}% of the window wide with 1 of ${restored.projects} projects folded`;
}
