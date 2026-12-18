/**
 * The right panel's part of the smoke run's TERMINAL step: open the panel in
 * the repo workspace, check the Changes tab draws its header and either file
 * rows or "No changes", open the Files tab, open a folder (one more listing),
 * click `package.json` and check a file pane shows its text with line numbers
 * and colours; when at least one file is changed, click it and check a diff
 * pane draws it, unified and split. Then put everything back: the panes
 * closed, the panel closed, Home on show with its two terminals still
 * running.
 *
 * Saves terminal-panel.png (the Changes tab beside a diff pane, or the Files
 * tab beside the file pane when nothing is changed) and
 * terminal-panel-files.png (the Files tab beside the file pane).
 *
 * The diff and the file are drawn by @pierre/diffs and @pierre/trees inside
 * shadow roots, under the built renderer's Content-Security-Policy: a pass
 * here is the proof that they work in the built and the packaged app.
 *
 * What it logs is counts only: the folder may be a real repository, and its
 * file names stay out of the log and the summary.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { WebContents } from 'electron';
import { PANEL_PREFS_KEY } from '../renderer/terminal/panel/panel-prefs';

export type RightPanelSmokeContext = { dir: string; log(line: string): void };

const REPO = 'repo';
const HOME = 'home';
/** A small text file every checkout of the repo has at its top level. */
const KNOWN_FILE = 'package.json';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function waitFor<T>(what: string, probe: () => Promise<T | null | undefined | false>, timeoutMs: number, everyMs = 150): Promise<T> {
  const until = Date.now() + timeoutMs;
  let last = '';
  for (;;) {
    try {
      const value = await probe();
      if (value !== null && value !== undefined && value !== false) return value as T;
    } catch (err) {
      last = msg(err);
    }
    if (Date.now() > until) throw new Error(`right panel: timed out after ${timeoutMs} ms waiting for ${what}${last ? ` (${last})` : ''}`);
    await sleep(everyMs);
  }
}

/** Everything below runs in the page, inside TERMINAL. `T` is its root element. */
const page = (body: string) => `(() => {
  const T = document.querySelector('[data-panel="terminal"]');
  if (!T) return null;
  const panel = T.querySelector('[data-right-panel]');
  const tree = () => {
    const host = panel ? panel.querySelector('[data-file-tree] file-tree-container') : null;
    return host ? host.shadowRoot : null;
  };
  const shadowOf = (pane) => {
    const host = pane ? pane.querySelector('diffs-container') : null;
    return host ? host.shadowRoot : null;
  };
  const headerOf = (pane) => {
    const box = pane ? pane.closest('[class~="@container/pane-header"]') : null;
    return box ? box.firstElementChild : null;
  };
  ${body}
})()`;

type Terminal = { id: string; width: number };

const TERMINALS = page(`
  return [...T.querySelectorAll('.term-host[data-session-id]')]
    .map((host) => ({ id: host.getAttribute('data-session-id'), width: host.getBoundingClientRect().width, left: host.getBoundingClientRect().left }))
    .sort((a, b) => a.left - b.left)
    .map(({ id, width }) => ({ id, width }));
`);

const click = (selector: string) =>
  page(`
  const el = T.querySelector(${JSON.stringify(selector)});
  if (!el) return false;
  el.click();
  return true;
`);

const rowOnScreen = (id: string, line: string) =>
  page(`
  const rows = T.querySelector('[data-session-id=${JSON.stringify(id)}] .xterm-rows');
  return !!rows && [...rows.children].some((r) => r.textContent.trim() === ${JSON.stringify(line)});
`);

type PanelState = {
  width: number;
  workspace: string | null;
  tab: string | null;
  tabs: string[];
  headerHeight: number;
  refresh: boolean;
};

const PANEL = page(`
  if (!panel) return null;
  const header = panel.querySelector('[data-right-panel-header]');
  return {
    width: panel.getBoundingClientRect().width,
    workspace: panel.getAttribute('data-workspace-id'),
    tab: panel.getAttribute('data-panel-tab'),
    tabs: [...panel.querySelectorAll('[data-panel-tab-button]')].map((b) => b.getAttribute('data-panel-tab-button')),
    headerHeight: header ? header.getBoundingClientRect().height : 0,
    refresh: !!panel.querySelector('[data-right-panel-refresh]'),
  };
`);

type ChangesState = {
  state: string;
  branch: boolean;
  scope: string | null;
  totals: string;
  rows: number;
  /** Rows that have a file name, a status mark and are as wide as the panel. */
  wholeRows: number;
  empty: boolean;
  notes: number;
  error: string | null;
};

const CHANGES = page(`
  const root = panel ? panel.querySelector('[data-changes-state]') : null;
  if (!root) return null;
  const state = root.getAttribute('data-changes-state');
  if (state === 'loading') return null;
  const rows = [...panel.querySelectorAll('[data-changed-file]')];
  const totals = panel.querySelector('[data-changes-totals]');
  const scope = panel.querySelector('[data-changes-scope]');
  return {
    state,
    branch: !!panel.querySelector('[data-changes-branch]'),
    scope: scope ? scope.getAttribute('data-changes-scope') : null,
    totals: totals ? totals.textContent.replace(/\\s+/g, ' ').trim() : '',
    rows: rows.length,
    wholeRows: rows.filter((r) => r.querySelector('[data-status]') && r.querySelector('.font-medium')?.textContent.trim() && r.getBoundingClientRect().width > 100).length,
    empty: !!panel.querySelector('[data-changes-empty]'),
    notes: panel.querySelectorAll('[data-changes-notes] > *').length,
    error: state === 'error' ? root.textContent.trim().slice(0, 200) : null,
  };
`);

type TreeState = { state: string | null; entries: number; loadingDirs: number; rows: number; folders: number; closedFolders: number; target: boolean };

const TREE = page(`
  const tab = panel ? panel.querySelector('[data-files-tab]') : null;
  if (!tab) return null;
  const root = tree();
  const rows = root ? [...root.querySelectorAll('[data-item-path]')] : [];
  const folders = rows.filter((r) => r.getAttribute('data-item-type') === 'folder');
  return {
    state: tab.getAttribute('data-files-state'),
    entries: Number(tab.getAttribute('data-files-entries')),
    loadingDirs: Number(tab.getAttribute('data-files-loading-dirs')),
    rows: rows.length,
    folders: folders.length,
    closedFolders: folders.filter((r) => r.getAttribute('aria-expanded') !== 'true').length,
    target: rows.some((r) => r.getAttribute('data-item-path') === ${JSON.stringify(KNOWN_FILE)}),
  };
`);

/** Open the first closed folder of the tree. */
const OPEN_FIRST_FOLDER = page(`
  const root = tree();
  const folder = root ? [...root.querySelectorAll('[data-item-path][data-item-type="folder"]')].find((r) => r.getAttribute('aria-expanded') !== 'true') : null;
  if (!folder) return false;
  folder.click();
  return true;
`);

/**
 * Click the known file's row. The tree only draws the rows in view, so when
 * the row is not there, scroll one screen further and say so; false at the end.
 */
const CLICK_KNOWN_FILE = page(`
  const root = tree();
  if (!root) return 'no tree';
  const row = root.querySelector('[data-item-path=${JSON.stringify(KNOWN_FILE)}]');
  if (row) {
    row.click();
    return 'clicked';
  }
  const scroller = [...root.querySelectorAll('*')].find((el) => el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY));
  if (!scroller) return 'not in the tree';
  if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1) return 'not in the tree';
  scroller.scrollTop += Math.max(28, scroller.clientHeight - 56);
  return 'scrolled';
`);

type FilePaneState = {
  state: string | null;
  lines: number;
  expectedLines: number;
  numbers: string[];
  chars: number;
  looksLikeJson: boolean;
  colours: number;
  title: string;
  italic: boolean;
};

const FILE_PANE = page(`
  const pane = T.querySelector('[data-file-pane]');
  if (!pane) return null;
  const root = shadowOf(pane);
  const lines = root ? [...root.querySelectorAll('[data-line]')] : [];
  const code = lines.map((l) => l.textContent).join('\\n');
  const colours = new Set();
  for (const line of lines.slice(0, 40)) for (const span of line.querySelectorAll('span')) colours.add(getComputedStyle(span).color);
  const header = headerOf(pane);
  const title = header ? header.querySelector('.truncate') : null;
  const scroll = pane.querySelector('[data-file-scroll]');
  return {
    state: pane.getAttribute('data-file-state'),
    lines: lines.length,
    expectedLines: scroll ? Number(scroll.getAttribute('data-file-lines')) : 0,
    numbers: root ? [...root.querySelectorAll('[data-column-number]')].slice(0, 3).map((n) => n.textContent.trim()) : [],
    chars: code.length,
    looksLikeJson: code.trimStart().startsWith('{') && code.includes('"name"'),
    colours: colours.size,
    title: title ? title.textContent.trim() : '',
    italic: !!title && getComputedStyle(title).fontStyle === 'italic',
  };
`);

type DiffPaneState = {
  state: string | null;
  style: string | null;
  header: boolean;
  name: boolean;
  counts: string;
  lines: number;
  changed: number;
  columns: number;
  /** How the viewer says it drew the diff: "split", or "single" (unified, or a file with one side only). */
  drawn: string | null;
  title: string;
};

const DIFF_PANE = page(`
  const pane = T.querySelector('[data-diff-pane]');
  if (!pane) return null;
  const root = shadowOf(pane);
  const header = headerOf(pane);
  const title = header ? header.querySelector('.truncate') : null;
  const text = (selector) => {
    const el = root ? root.querySelector(selector) : null;
    return el ? el.textContent.trim() : '';
  };
  return {
    state: pane.getAttribute('data-diff-state'),
    style: pane.getAttribute('data-diff-style'),
    header: !!(root && root.querySelector('[data-diffs-header]')),
    name: !!pane.querySelector('[data-diff-file-name]')?.textContent.trim(),
    counts: (text('[data-additions-count]') + ' ' + text('[data-deletions-count]')).trim(),
    lines: root ? root.querySelectorAll('[data-line]').length : 0,
    changed: root ? root.querySelectorAll('[data-line-type^="change"]').length : 0,
    columns: root ? root.querySelectorAll('[data-code]').length : 0,
    drawn: root ? (root.querySelector('pre[data-diff-type]')?.getAttribute('data-diff-type') ?? null) : null,
    title: title ? title.textContent.trim() : '',
  };
`);

type ListShape = { state: string | null; layout: string | null; folders: number; rows: number; scope: string | null; madeFor: string | null };

/** How the list is laid out, and which scope it was made with (the control changes at once, the list when main answers). */
const LIST_SHAPE = page(`
  const root = panel ? panel.querySelector('[data-changes-state]') : null;
  if (!root) return null;
  const list = panel.querySelector('[data-changes-list]');
  const scope = panel.querySelector('[data-changes-scope]');
  return {
    state: root.getAttribute('data-changes-state'),
    layout: list ? list.getAttribute('data-layout') : null,
    folders: panel.querySelectorAll('[data-changed-folder]').length,
    rows: panel.querySelectorAll('[data-changed-file]').length,
    scope: scope ? scope.getAttribute('data-changes-scope') : null,
    madeFor: root.getAttribute('data-changes-for'),
  };
`);

const OPEN_SCOPE_MENU = page(`
  const button = panel ? panel.querySelector('[data-changes-scope]') : null;
  if (!button) return false;
  button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }));
  return true;
`);

const pickScope = (scope: 'all' | 'uncommitted') => `(() => {
  const item = document.querySelector('body > [data-radix-popper-content-wrapper] [data-changes-scope-option=${JSON.stringify(scope)}]');
  if (!item) return false;
  item.click();
  return true;
})()`;

/** Click a changed file: one with counted lines when there is one (a diff to draw), else the first. */
const CLICK_CHANGED_FILE = page(`
  const rows = panel ? [...panel.querySelectorAll('[data-changed-file]')] : [];
  const counted = (row) => /[+−]\\d/.test(row.textContent);
  const row = rows.find((r) => r.getAttribute('data-status') === 'modified' && counted(r)) ?? rows.find(counted) ?? rows[0];
  if (!row) return null;
  row.click();
  return row.getAttribute('data-status');
`);

const OPEN_DIFF_MENU = page(`
  const button = T.querySelector('[data-diff-menu]');
  if (!button) return false;
  button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }));
  return true;
`);

const pickDiffStyle = (style: 'unified' | 'split') => `(() => {
  const item = document.querySelector('body > [data-radix-popper-content-wrapper] [data-diff-style-option=${JSON.stringify(style)}]');
  if (!item) return false;
  item.click();
  return true;
})()`;

/** Press the close button in the header of the pane that holds `selector`. */
const closePane = (selector: string) =>
  page(`
  const header = headerOf(T.querySelector(${JSON.stringify(selector)}));
  const button = header ? header.querySelector('button[aria-label="Close pane"]') : null;
  if (!button) return false;
  button.click();
  return true;
`);

const VIEW_PANES = page(`return T.querySelectorAll('[data-diff-pane], [data-file-pane]').length;`);

/** Which of the two viewer libraries have run: each registers a custom element when its chunk is first loaded. */
const LIBRARIES_LOADED = `['diffs-container', 'file-tree-container'].filter((tag) => customElements.get(tag) !== undefined)`;

/** On a failure, what was on screen is saved as terminal-panel-failed.png before the error goes on. */
export async function smokeRightPanel(wc: WebContents, ctx: RightPanelSmokeContext): Promise<void> {
  try {
    await run(wc, ctx);
  } catch (err) {
    try {
      await fs.writeFile(path.join(ctx.dir, 'terminal-panel-failed.png'), (await wc.capturePage()).toPNG());
    } catch {
      // The picture is a help, not the point.
    }
    throw err;
  }
}

async function run(wc: WebContents, ctx: RightPanelSmokeContext): Promise<void> {
  const js = <T>(code: string): Promise<T> => wc.executeJavaScript(code, true) as Promise<T>;
  const capture = async (name: string) => {
    await js('document.fonts.ready.then(() => true)');
    await sleep(300);
    const image = await wc.capturePage();
    if (image.isEmpty()) throw new Error('right panel: the window capture came back empty');
    await fs.writeFile(path.join(ctx.dir, `${name}.png`), image.toPNG());
  };
  const said: string[] = [];

  // Home is on show with the terminals the run made; they have to be there, as wide, at the end.
  const before = await js<Terminal[]>(TERMINALS);
  if (!before || before.length === 0) throw new Error('right panel: no terminal on show to begin with');

  // BUILD and TERMINAL have been used by now; the viewer libraries must not have been loaded for that.
  const early = await js<string[]>(LIBRARIES_LOADED);
  if (early.length > 0) throw new Error(`right panel: ${early.join(' and ')} loaded before any diff, file or tree was shown`);

  const hasRepo = await js<boolean>(click(`button[data-workspace="${REPO}"]`));
  const workspace = hasRepo ? REPO : HOME;
  if (!hasRepo) said.push('no repo workspace, so Home was used');
  const own = await waitFor(
    `the ${workspace} workspace's terminal`,
    async () => {
      const shown = await js<Terminal[]>(TERMINALS);
      return shown && shown.length > 0 && (workspace === HOME || shown.every((t) => !before.some((b) => b.id === t.id))) ? shown : null;
    },
    15_000,
  );

  // The panel: Paradev's header with the two tabs and the refresh button.
  if (!(await js<boolean>(click('[data-right-panel-toggle]')))) throw new Error('right panel: no side panel button in the toolbar');
  const panel = await waitFor(
    'the right panel to open on this workspace',
    async () => {
      const p = await js<PanelState | null>(PANEL);
      return p && p.width > 100 && p.workspace === workspace ? p : null;
    },
    10_000,
  );
  if (panel.tabs.join(',') !== 'changes,files' || !panel.refresh || Math.round(panel.headerHeight) !== 40) {
    throw new Error(`right panel: its header is not two tabs and a refresh button, 40 px high: ${JSON.stringify(panel)}`);
  }

  // Changes: the header and either rows or "No changes" (Home: not a repository).
  await js(click('[data-panel-tab-button="changes"]'));
  const changes = await waitFor('the Changes tab to load', () => js<ChangesState | null>(CHANGES), 30_000);
  if (changes.state === 'error') throw new Error(`right panel: the Changes tab could not load: ${changes.error}`);
  if (changes.state === 'not-repo') {
    if (workspace === REPO) throw new Error('right panel: the repo workspace reads as not a git repository');
    said.push('Changes: not a git repository');
  } else {
    const totals = /^\d[\d,]* files?( ?\+\d+ ?−\d+)?$/.exec(changes.totals);
    if (!totals || !changes.scope) throw new Error(`right panel: the Changes header is incomplete: ${JSON.stringify(changes)}`);
    if (changes.state === 'list' && (changes.rows === 0 || changes.wholeRows !== changes.rows)) {
      throw new Error(`right panel: ${changes.wholeRows} of ${changes.rows} changed-file rows have a name and a status mark`);
    }
    if (changes.state === 'empty' && (!changes.empty || changes.rows !== 0)) throw new Error(`right panel: an empty list that is not drawn as "No changes": ${JSON.stringify(changes)}`);
    said.push(
      `Changes: ${changes.branch ? 'branch line, ' : ''}scope "${changes.scope}", totals "${changes.totals}", ${
        changes.state === 'list' ? `${changes.rows} rows` : '"No changes"'
      }${changes.notes ? `, ${changes.notes} note(s)` : ''}`,
    );
  }

  // A changed file: its diff opens beside the terminal, unified, then split.
  let diffShown = false;
  if (changes.state === 'list') {
    const clicked = await js<string | null>(CLICK_CHANGED_FILE);
    if (!clicked) throw new Error('right panel: no changed-file row to click');
    const loaded = await waitFor(
      'the diff pane to load',
      async () => {
        const d = await js<DiffPaneState | null>(DIFF_PANE);
        if (!d || d.state === 'loading') return null;
        // A drawn diff has its header and at least one changed line; the other states have no viewer.
        return d.state !== 'diff' || (d.header && d.changed > 0) ? d : null;
      },
      30_000,
    );
    const diff = { ...loaded, oneSided: clicked !== 'modified' && clicked !== 'renamed' };
    if (diff.state === 'error') throw new Error('right panel: the diff pane could not load the first changed file');
    if (!diff.title) throw new Error('right panel: the diff pane has no title in its header');
    if (diff.state === 'diff') {
      if (!diff.name || !/[+−-]\d/.test(diff.counts)) throw new Error(`right panel: the diff's file header is incomplete: ${JSON.stringify({ ...diff, title: '' })}`);
      if (!(await js<boolean>(OPEN_DIFF_MENU))) throw new Error('right panel: no layout menu on the diff pane');
      await waitFor('the diff layout menu', () => js<boolean>(pickDiffStyle('split')), 5_000);
      const split = await waitFor(
        'the split view',
        async () => {
          const d = await js<DiffPaneState | null>(DIFF_PANE);
          // A file that was added or deleted has one side, so nothing to put beside it.
          return d && d.style === 'split' && d.changed > 0 && (d.drawn === 'split' || diff.oneSided) ? d : null;
        },
        15_000,
      );
      await capture('terminal-panel-split');
      await js(OPEN_DIFF_MENU);
      await waitFor('the diff layout menu again', () => js<boolean>(pickDiffStyle('unified')), 5_000);
      await waitFor(
        'the unified view again',
        async () => {
          const d = await js<DiffPaneState | null>(DIFF_PANE);
          return d && d.style === 'unified' && d.drawn === 'single' && d.changed > 0 ? d : null;
        },
        15_000,
      );
      said.push(
        `diff pane: file header with counts "${diff.counts}", ${diff.lines} rows unified, ${split.drawn === 'split' ? `${split.columns} columns split` : 'one-sided, so split is one column too'}`,
      );
    } else {
      said.push(`diff pane: the first changed file reads "${diff.state}" (nothing to draw)`);
    }
    diffShown = true;
    await capture('terminal-panel');

    // The list's other layout, grouped under folder rows, and back.
    await js(click('[data-changes-layout]'));
    const grouped = await waitFor(
      'the list grouped by folder',
      async () => {
        const s = await js<ListShape | null>(LIST_SHAPE);
        return s && s.layout === 'folders' && s.folders > 0 && s.rows > 0 ? s : null;
      },
      5_000,
    );
    await js(click('[data-changes-layout]'));
    await waitFor(
      'the plain list again',
      async () => {
        const s = await js<ListShape | null>(LIST_SHAPE);
        return s && s.layout === 'list' && s.folders === 0 && s.rows > 0;
      },
      5_000,
    );
    said.push(`grouped by folder: ${grouped.folders} folder rows over ${grouped.rows} files, and back`);
  }

  // The other scope: the control changes at once, the list when main has answered for it.
  if (changes.state === 'list' || changes.state === 'empty') {
    const other = changes.scope === 'all' ? 'uncommitted' : 'all';
    for (const scope of [other, changes.scope === 'all' ? 'all' : 'uncommitted'] as const) {
      if (!(await js<boolean>(OPEN_SCOPE_MENU))) throw new Error('right panel: no scope control on the Changes tab');
      await waitFor(`the scope menu, for "${scope}"`, () => js<boolean>(pickScope(scope)), 5_000);
      await waitFor(
        `the list made for "${scope}"`,
        async () => {
          const s = await js<ListShape | null>(LIST_SHAPE);
          if (s && s.state === 'error') throw new Error(`the Changes tab reads "error" for the "${scope}" scope`);
          return s && s.scope === scope && s.madeFor === scope && (s.state === 'list' || s.state === 'empty');
        },
        30_000,
      );
    }
    said.push(`scope switched to "${other}" and back`);
  }

  // Files: the root is listed; opening a folder lists it; the known file opens in a file pane.
  await js(click('[data-panel-tab-button="files"]'));
  const tree = await waitFor(
    'the file tree to list the root',
    async () => {
      const t = await js<TreeState | null>(TREE);
      return t && t.state === 'tree' && t.rows > 0 && t.loadingDirs === 0 ? t : null;
    },
    30_000,
  );
  let opened = 'no folder to open';
  if (tree.closedFolders > 0 && (await js<boolean>(OPEN_FIRST_FOLDER))) {
    const asked = Date.now();
    const after = await waitFor(
      'the opened folder to be listed',
      async () => {
        const t = await js<TreeState | null>(TREE);
        // More entries is the proof. A folder holding one folder is drawn as one row with it, which
        // reads closed, and an empty folder adds nothing: for those, an open folder or a moment will do.
        if (t && t.loadingDirs === 0 && (t.entries > tree.entries || (t.folders > t.closedFolders && Date.now() - asked > 1500))) return t;
        // Counts only: what the wait saw goes into the failure.
        throw new Error(JSON.stringify(t));
      },
      30_000,
    );
    opened = `opening a folder listed ${after.entries - tree.entries} more`;
    await js(click('[data-files-collapse]'));
  }

  if (workspace === REPO) {
    await waitFor(
      `${KNOWN_FILE} in the tree`,
      async () => {
        const result = await js<string>(CLICK_KNOWN_FILE);
        if (result === 'not in the tree') throw new Error(`${KNOWN_FILE} is not in the tree`);
        return result === 'clicked';
      },
      30_000,
      120,
    );
    const file = await waitFor(
      'the file pane to show the file with colours',
      async () => {
        const f = await js<FilePaneState | null>(FILE_PANE);
        if (!f || f.state === 'loading') return null;
        if (f.state !== 'text') throw new Error(`the file pane reads "${f.state}"`);
        return f.lines > 0 && f.colours > 1 ? f : null;
      },
      30_000,
    );
    if (file.title !== KNOWN_FILE || !file.italic) throw new Error(`right panel: the file pane's title is not the file name in italics: ${JSON.stringify(file)}`);
    // The viewer draws one more row when the file ends with a newline.
    if (file.lines < file.expectedLines || file.lines > file.expectedLines + 1 || file.numbers.join(',') !== '1,2,3' || !file.looksLikeJson) {
      throw new Error(`right panel: the file pane does not show the file with line numbers: ${JSON.stringify(file)}`);
    }
    said.push(`Files: ${tree.entries} entries at the root, ${opened}; ${KNOWN_FILE} opened in a preview tab: ${file.lines} numbered lines, ${file.colours} colours`);
    await capture('terminal-panel-files');
    if (!diffShown) await capture('terminal-panel');
  } else {
    said.push(`Files: ${tree.entries} entries at the root, ${opened}`);
    await capture('terminal-panel');
  }

  // Put it all back: the view panes closed, the workspace's own terminal still there.
  for (const selector of ['[data-file-pane]', '[data-diff-pane]']) {
    for (let i = 0; i < 4 && (await js<boolean>(closePane(selector))); i++) await sleep(150);
  }
  await waitFor('the diff and file panes to close', async () => (await js<number>(VIEW_PANES)) === 0, 10_000);
  await waitFor(
    `the ${workspace} workspace's terminal, as it was`,
    async () => {
      const shown = await js<Terminal[]>(TERMINALS);
      return shown && shown.length === own.length && shown.every((t, i) => t.id === own[i]?.id);
    },
    15_000,
  );

  // The last tab is remembered: saved for the next start, and there when the panel opens again.
  const saved = await js<string | null>(`(() => { try { return window.localStorage.getItem(${JSON.stringify(PANEL_PREFS_KEY)}); } catch { return null; } })()`);
  const savedTab = saved ? (JSON.parse(saved) as { tab?: string }).tab : undefined;
  if (savedTab !== 'files') throw new Error(`right panel: the Files tab was not saved as the last tab (saved: ${savedTab ?? 'nothing'})`);
  await js(click('[data-right-panel-toggle]'));
  await waitFor('the right panel to close', async () => (await js<PanelState | null>(PANEL)) === null, 5_000);
  await js(click('[data-right-panel-toggle]'));
  await waitFor(
    'the right panel to open again on the Files tab, as wide as before',
    async () => {
      const p = await js<PanelState | null>(PANEL);
      return p && p.tab === 'files' && Math.abs(p.width - panel.width) < 2;
    },
    5_000,
  );
  said.push('closed and opened again on the Files tab at the same width');

  await js(click('[data-right-panel-toggle]'));
  await waitFor('the right panel to close', async () => (await js<PanelState | null>(PANEL)) === null, 5_000);
  await js(click(`button[data-workspace="${HOME}"]`));
  await waitFor(
    'the first terminals back, as wide as they were',
    async () => {
      const shown = await js<Terminal[]>(TERMINALS);
      return shown && shown.length === before.length && shown.every((t, i) => t.id === before[i]?.id && Math.abs(t.width - (before[i]?.width ?? 0)) < 1);
    },
    15_000,
  );

  // Still running: the first one takes a command and prints its answer.
  const first = before[0]?.id ?? '';
  await js(`window.founderos.pty.write(${JSON.stringify(first)}, ${JSON.stringify('echo panel-ok\r')}), true`);
  await waitFor('the first terminal to answer after the panel', () => js<boolean>(rowOnScreen(first, 'panel-ok')), 15_000);

  const loaded = await js<string[]>(LIBRARIES_LOADED);
  said.push(`viewer libraries loaded on first use (${loaded.length} of 2 by the end)`);

  ctx.log(`smoke: right panel ok: ${said.join('; ')}; panes closed, panel closed, ${before.length} terminals still running`);
}
