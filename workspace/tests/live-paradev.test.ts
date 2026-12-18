/**
 * Opt-in: the workspace data layer against this machine's real Paradev CLI
 * and real workspaces, wired the way main.ts wires it. Skipped unless
 * FOUNDEROS_WORKSPACE_LIVE_PARADEV=1.
 *
 * Everything it does is read-only: `ws list`, `snapshot`, and read-only
 * git (no optional locks) in the folders that list hands out. It prints
 * counts only, never a name, a path or an id, and asserts nothing about what
 * the workspaces are called. `npm test` never runs it.
 */
import { accessSync, constants, statSync } from 'node:fs';
import os from 'node:os';
import { describe, expect, test } from 'vitest';
import { createExec, type Exec } from '../src/main/exec';
import { defaultRepoPath, resolveRepoPath } from '../src/main/paths';
import { stripRuntimeEnv } from '../src/main/pty/env';
import { locateTools } from '../src/main/workspaces/list';
import { PARADEV_LIST_ARGS } from '../src/main/workspaces/paradev';
import { createWorkspaceData } from '../src/main/workspaces/service';
import {
  FilesListResultSchema,
  GitChangesResultSchema,
  GitSummaryResultSchema,
  WorkspacesResultSchema,
} from '../src/shared/workspace-data';

const LIVE = process.env.FOUNDEROS_WORKSPACE_LIVE_PARADEV === '1';

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const isExecutable = (p: string) => {
  try {
    accessSync(p, constants.X_OK);
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

function setup() {
  const home = os.homedir();
  const tools = locateTools({ pathValue: process.env.PATH ?? null, baseEnv: stripRuntimeEnv(process.env), home, isExecutable });
  const ran: { file: string; args: string[] }[] = [];
  const real = createExec();
  const exec: Exec = (file, args, opts) => {
    if (file === tools.paradev && args.join(' ') !== PARADEV_LIST_ARGS.join(' ') && args.join(' ') !== 'snapshot --json') {
      throw new Error('The live test only allows workspace and terminal discovery.');
    }
    ran.push({ file, args: [...args] });
    return real(file, args, opts);
  };
  const data = createWorkspaceData({
    exec,
    home,
    repoPath: resolveRepoPath(process.env, home, isDir) ?? defaultRepoPath(home),
    tools: async () => tools,
    isDir,
    reveal: () => {
      throw new Error('the live test never opens Finder');
    },
    openUrl: async () => {
      throw new Error('the live test never opens Paradev');
    },
  });
  return { data, tools, ran };
}

describe.skipIf(!LIVE)('live: the real paradev ws list, and git in what it lists', () => {
  test('the CLI is found, answers, and its answer parses', async () => {
    const { data, tools, ran } = setup();
    expect(tools.paradev, 'paradev (or superset) on PATH or in the desktop shim folder').not.toBeNull();

    const r = await data.list();
    expect(WorkspacesResultSchema.safeParse(r).success).toBe(true);
    if (!r.ok) throw new Error(r.error);
    expect(r.source, r.paradevError ?? '').toBe('paradev');
    expect(r.paradevError).toBeNull();
    expect(r.builtins.map((b) => b.id)).toEqual(['home', 'repo']);

    const workspaces = r.projects.flatMap((p) => p.workspaces);
    expect(workspaces.length).toBeGreaterThan(0);
    for (const p of r.projects) expect(p.workspaces.length).toBeGreaterThan(0);
    for (const w of workspaces) {
      expect(w.id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
      expect(w.path.startsWith('/')).toBe(true);
      expect(w.name.length).toBeGreaterThan(0);
    }
    expect(new Set(workspaces.map((w) => w.id)).size).toBe(workspaces.length);
    const names = r.projects.map((p) => p.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true })));

    // The only thing run on the CLI was the read-only list.
    const cli = ran.filter((c) => c.file === tools.paradev);
    expect(cli).toHaveLength(1);
    expect(cli[0]!.args).toEqual([...PARADEV_LIST_ARGS]);

    console.log(
      `live paradev: source=${r.source}, ${r.projects.length} projects, ${workspaces.length} workspaces ` +
        `(${workspaces.filter((w) => w.exists).length} on disk, ${workspaces.filter((w) => w.lastActivityAt === null).length} without activity), ${r.ms} ms`,
    );
  }, 30_000);

  test('reads only local terminal metadata, with no bridge or close command', async () => {
    const { data, tools, ran } = setup();
    const [workspaces, terminals] = await Promise.all([data.list(), data.terminals()]);
    if (!workspaces.ok) throw new Error(workspaces.error);
    if (!terminals.ok) throw new Error(terminals.error);
    const known = new Set(workspaces.projects.flatMap((p) => p.workspaces.map((w) => w.id)));
    const listed = terminals.terminals.filter((t) => known.has(t.workspaceId));
    console.log(`live paradev: ${listed.length} listed terminals of ${terminals.terminals.length} local sessions`);
    expect(ran.filter((c) => c.file === tools.paradev).map((c) => c.args).sort()).toEqual([['snapshot', '--json'], [...PARADEV_LIST_ARGS]]);
  }, 30_000);

  test('every listed folder that is on disk gets an honest git summary, a change list and a file listing', async () => {
    const { data } = setup();
    const r = await data.list();
    if (!r.ok) throw new Error(r.error);
    const there = [...r.builtins, ...r.projects.flatMap((p) => p.workspaces)].filter((w) => w.exists);

    const tally = { repos: 0, notRepos: 0, summaryErrors: 0, withBase: 0, changeLists: 0, changeErrors: 0, changedFiles: 0, listings: 0, slowestMs: 0 };
    for (const w of there) {
      const started = Date.now();
      const s = await data.gitSummary(w.path);
      expect(GitSummaryResultSchema.safeParse(s).success).toBe(true);
      if (!s.ok) tally.summaryErrors += 1;
      else if (!s.isRepo) tally.notRepos += 1;
      else {
        tally.repos += 1;
        if (s.baseBranch) tally.withBase += 1;
        // Home is a known root too, but only repositories are walked for changes.
        const c = await data.gitChanges(w.path, 'all');
        expect(GitChangesResultSchema.safeParse(c).success).toBe(true);
        if (c.ok && c.isRepo) {
          tally.changeLists += 1;
          tally.changedFiles += c.totals.files;
        } else {
          tally.changeErrors += 1;
        }
      }
      const l = await data.filesList(w.path, '');
      expect(FilesListResultSchema.safeParse(l).success).toBe(true);
      if (l.ok) tally.listings += 1;
      tally.slowestMs = Math.max(tally.slowestMs, Date.now() - started);
    }
    expect(tally.summaryErrors).toBe(0);
    expect(tally.listings).toBe(there.length);
    console.log(`live git: ${there.length} folders on disk: ${JSON.stringify(tally)}`);
  }, 300_000);
});
