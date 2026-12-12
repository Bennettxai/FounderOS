// "Import from other tools" (T §3.12, T-41 to T-46): the 8 sources, in
// order, read through S's guard, turned into K10 records and a Preview.
//
//   1 Paradev CLI   projects, workspaces, panes --json (10 s each, stderr dropped)
//   2 host.db       ~/.paradev/host/*/host.db, fixed SQL, never manifest.json
//   3 local.db      ~/.paradev/local.db, fixed SQL
//   4 app-state     ~/.paradev/app-state.json, tabsState only
//   5 Orca          orca-profile-index.json, then the active profile's orca-data.json
//   6 Disk          git worktree list --porcelain in each repo found
//   7 Detector      Paradev's 8 worktree roots (ported, external-worktrees)
//   8 Repo configs  the resolver (config/resolve.ts), shown in review, not K10
//
// By reference: nothing is copied, moved or deleted, and no script runs.
// Every path must realpath inside home, exist and be a git worktree or the
// repo itself; failures are skipped with a K10 reason. Deleted projects and
// archived workspaces are found and listed unchecked. Telemetry gets counts.
//
// detect() below is ported from https://github.com/ParadevAI/Paradev at
// 0d1dedac, packages/host-service/src/projects/external-worktrees/external-worktrees.ts
// (MIT, Copyright (c) 2025-2026 Superset Inc.; THIRD_PARTY_NOTICES.md).
// FounderOS changes: listed at detect() itself; the rest of this file is
// FounderOS's own.

import path from "node:path";
import { resolveConfig, ConfigRefused, CONFIG_FILES, type ConfigReader, type ScriptCommand } from "../config/resolve";
import type { GitRunner } from "../git";
import { parseWorktreeList } from "../git";
import { insideHome } from "../projects";
import { EXTERNAL_WORKTREE_SOURCES } from "./detector";
import { GuardRefused, type GuardSource, type ReadGuard } from "./guard";
import { pickJson, PickError, zero, type Spec } from "./json-pick";
import {
  checkPreset,
  checkProject,
  checkWorkspace,
  colorOrUndefined,
  remoteOrUndefined,
  safe,
  uuidv7,
  type K10Source,
  type Preview,
  type PresetRecord,
  type ProjectRecord,
  type SkipReason,
  type WorkspaceRecord,
} from "./records";
import { SQL } from "./sql";

export type ImportSourceFlag = "paradev" | "orca" | "detector";

export interface ExecResult {
  code: number;
  stdout: Uint8Array;
}

export interface ImporterDeps {
  guard: ReadGuard;
  git: GitRunner;
  home: string; // realpath of home
  machineId: string;
  // S's one bypass-flag list (S-H-04): a preset carrying one is skipped.
  isBypassFlag: (arg: string) => boolean;
  // Runs a binary with argv only, a minimal env and a timeout; stderr is
  // dropped. Used for the Paradev CLI alone.
  exec: (bin: string, args: string[], timeoutMs: number) => Promise<ExecResult>;
  sources?: ImportSourceFlag[]; // FOS_IMPORT_SOURCES, default all three
  withCli?: boolean; // default true (Q-T-14)
}

export interface ImportRow {
  id: string; // the K10 record's id
  kind: "project" | "workspace" | "preset";
  source: K10Source;
  label: string;
  detail: string; // a path or a command, for the operator's own review
  checked: boolean;
  reason?: SkipReason; // why it's unchecked (deleted, archived)
  untracked?: boolean; // found only by the disk source; unchecked (CR76)
  project?: string; // a workspace's project row id
  commands?: ScriptCommand[]; // a project's scripts, shown, never run on import
}

export interface ImportPreview {
  preview: Preview;
  rows: ImportRow[];
  records: { projects: ProjectRecord[]; workspaces: WorkspaceRecord[]; presets: PresetRecord[] };
  layouts: number; // pane layouts the CLI answered (Q-T-5)
}

const MAX_JSON = 32 << 20;
const CLI_TIMEOUT = 10_000;

const CLI_PROJECTS: Spec = { arr: { obj: { id: "string", name: "string", repo: "string", path: "string" } } };
const CLI_WORKSPACES: Spec = { arr: { obj: { id: "string", name: "string", branch: "string", projectId: "string" } } };
const CLI_PANES: Spec = { obj: { tabs: { arr: { obj: { id: "string" } } } } };
const ORCA_INDEX: Spec = { obj: { activeProfileId: "string" } };
const ORCA_DATA: Spec = {
  obj: {
    repos: { arr: { obj: { id: "string", path: "string", displayName: "string", badgeColor: "string" } } },
    projects: { arr: { obj: { id: "string", displayName: "string", sourceRepoIds: { arr: "string" } } } },
    worktreeMeta: { map: { obj: { displayName: "string", isArchived: "bool", isPinned: "bool" } } },
  },
};
const APP_STATE: Spec = { obj: { tabsState: { obj: { tabs: { arr: { obj: { id: "string" } } } } } } };
const ARGS: Spec = { arr: "string", max: 64 };

type Obj = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

class Collector {
  readonly bySource = new Map<K10Source, { projects: number; workspaces: number; presets: number; skipped: SkipReason[] }>();
  readonly projects: ProjectRecord[] = [];
  readonly workspaces: WorkspaceRecord[] = [];
  readonly presets: PresetRecord[] = [];
  readonly rows: ImportRow[] = [];
  readonly projectByPath = new Map<string, ProjectRecord>();
  readonly workspaceByPath = new Set<string>();
  readonly seenOnDisk = new Set<string>(); // worktree realpaths disk or the detector already counted
  layouts = 0;

  tally(s: K10Source) {
    let t = this.bySource.get(s);
    if (!t) this.bySource.set(s, (t = { projects: 0, workspaces: 0, presets: 0, skipped: [] }));
    return t;
  }
  skip(s: K10Source, reason: SkipReason) {
    this.tally(s).skipped.push(reason);
  }
}

export class ImportUnavailable extends Error {}

// Builds the preview. It never writes, never runs a project's script and
// never opens a file the guard refuses.
export async function buildPreview(deps: ImporterDeps): Promise<ImportPreview> {
  const sources = new Set(deps.sources ?? ["paradev", "orca", "detector"]);
  const c = new Collector();
  const home = deps.home;
  const g = deps.guard;

  const readJson = (src: GuardSource, p: string, spec: Spec): unknown => {
    const bytes = g.read(src, p, MAX_JSON);
    try {
      return pickJson(bytes, spec);
    } finally {
      zero(bytes);
    }
  };

  // Is p a git worktree root or a repo root, inside home? (T-45)
  const pathCheck = async (p: string): Promise<{ ok: true; real: string } | { ok: false; reason: SkipReason }> => {
    if (!p || !path.isAbsolute(p)) return { ok: false, reason: "not_git" };
    const real = g.realpath("disk", p);
    if (!real) return { ok: false, reason: "not_git" };
    if (!insideHome(real, home) || real === home) return { ok: false, reason: "outside_home" };
    if (g.kind("disk", real) !== "dir") return { ok: false, reason: "not_git" };
    const top = await deps.git(["rev-parse", "--show-toplevel"], { cwd: real, home, timeoutMs: 5000 });
    if (top.code !== 0) return { ok: false, reason: "not_git" };
    const topReal = g.realpath("disk", top.stdout.trim());
    return topReal === real ? { ok: true, real } : { ok: false, reason: "not_git" };
  };

  const addProject = async (
    src: K10Source,
    sourceId: string,
    name: string | undefined,
    repoPath: string | undefined,
    extra: { color?: unknown; remote?: unknown; branch?: unknown; tool?: string; deleted?: boolean; synthetic?: boolean },
  ): Promise<ProjectRecord | null> => {
    let real = repoPath;
    const refuse = (reason: SkipReason) => {
      c.tally(src).projects++;
      c.skip(src, reason);
      return null;
    };
    if (!extra.synthetic) {
      const chk = await pathCheck(repoPath ?? "");
      if (!chk.ok) return refuse(chk.reason);
      real = chk.real;
    } else {
      const r = repoPath ? g.realpath("disk", repoPath) : null;
      if (!r || !insideHome(r, home) || r === home) return refuse("outside_home");
      real = r;
    }
    // The same checkout from an earlier source is found once.
    const existing = c.projectByPath.get(real as string);
    if (existing) return existing;
    // The Sessions holder isn't a project the source has, so it isn't counted as found.
    if (!extra.synthetic) c.tally(src).projects++;
    const rec: ProjectRecord = {
      id: uuidv7(),
      machine_id: deps.machineId,
      source: src,
      source_id: sourceId,
      name: name ?? path.basename(real as string),
      repo_path: real as string,
      ...(extra.tool ? { tool: extra.tool } : {}),
      ...(colorOrUndefined(extra.color) ? { color: colorOrUndefined(extra.color) } : {}),
      ...(remoteOrUndefined(extra.remote) ? { remote_url: remoteOrUndefined(extra.remote) } : {}),
      ...(safe(extra.branch, 255) ? { default_branch: extra.branch as string } : {}),
    };
    if (!checkProject(rec)) {
      c.skip(src, "parse_error");
      return null;
    }
    if (extra.deleted) c.skip(src, "deleted");
    c.projects.push(rec);
    c.projectByPath.set(rec.repo_path, rec);
    c.rows.push({
      id: rec.id,
      kind: "project",
      source: src,
      label: rec.name,
      detail: rec.repo_path,
      checked: !extra.deleted,
      ...(extra.deleted ? { reason: "deleted" as const } : {}),
    });
    return rec;
  };

  const addWorkspace = async (
    src: K10Source,
    project: ProjectRecord,
    sourceId: string,
    kind: WorkspaceRecord["kind"],
    p: string | undefined,
    branch: unknown,
    archived: boolean,
  ): Promise<void> => {
    const chk = await pathCheck(p ?? "");
    if (!chk.ok) {
      c.tally(src).workspaces++;
      c.skip(src, chk.reason);
      return;
    }
    if (c.workspaceByPath.has(`${project.id}\0${chk.real}`)) return;
    c.tally(src).workspaces++;
    const rec: WorkspaceRecord = {
      id: uuidv7(),
      project_id: project.id,
      source: src,
      source_id: sourceId,
      kind,
      path: chk.real,
      ...(safe(branch, 255) ? { branch: branch as string } : {}),
      archived,
    };
    if (!checkWorkspace(rec)) {
      c.skip(src, "parse_error");
      return;
    }
    if (archived) c.skip(src, "archived");
    // CR76: a worktree only the disk source found (no tool tracks it) starts unticked.
    const untracked = src === "disk";
    c.workspaces.push(rec);
    c.workspaceByPath.add(`${project.id}\0${chk.real}`);
    c.rows.push({
      id: rec.id,
      kind: "workspace",
      source: src,
      label: rec.branch ?? path.basename(rec.path),
      detail: rec.path,
      checked: !archived && !untracked,
      ...(archived ? { reason: "archived" as const } : {}),
      ...(untracked ? { untracked: true } : {}),
      project: project.id,
    });
  };

  const addPreset = (src: K10Source, row: Obj): void => {
    c.tally(src).presets++;
    const list = (v: unknown): string[] | undefined => {
      if (typeof v !== "string") return undefined;
      const bytes = new TextEncoder().encode(v);
      try {
        const out = pickJson(bytes, ARGS) as unknown[] | undefined;
        return Array.isArray(out) ? out.filter((x): x is string => typeof x === "string") : undefined;
      } catch {
        return undefined;
      } finally {
        zero(bytes);
      }
    };
    // Paradev stores "argv" (K10 calls it "argument") or "stdin".
    const transport = row.prompt_transport === "stdin" ? "stdin" : row.prompt_transport === "argument" || row.prompt_transport === "argv" ? "argument" : null;
    const args = list(row.args_json);
    if (!transport || !args || !str(row.label) || !str(row.command)) {
      c.skip(src, "parse_error");
      return;
    }
    const rec: PresetRecord = { id: uuidv7(), source: src, label: row.label as string, command: row.command as string, args, prompt_transport: transport };
    const opt = { prompt_args: list(row.prompt_args_json), resume_args: list(row.resume_args_json), fork_args: list(row.fork_args_json) };
    for (const [k, v] of Object.entries(opt)) if (v && v.length) (rec as unknown as Obj)[k] = v;
    const all = [rec.command, ...rec.args, ...(rec.prompt_args ?? []), ...(rec.resume_args ?? []), ...(rec.fork_args ?? [])];
    if (all.some((a) => deps.isBypassFlag(a))) {
      c.skip(src, "bypass_flag");
      return;
    }
    if (!checkPreset(rec)) {
      c.skip(src, "parse_error");
      return;
    }
    c.presets.push(rec);
    c.rows.push({ id: rec.id, kind: "preset", source: src, label: rec.label, detail: [rec.command, ...rec.args].join(" "), checked: true });
  };

  const guarded = async (src: K10Source, fn: () => Promise<void> | void) => {
    try {
      await fn();
    } catch (e) {
      if (e instanceof GuardRefused) c.skip(src, e.reason === "locked" ? "locked" : e.reason === "never_read" ? "never_read" : "unreadable");
      else if (e instanceof PickError) c.skip(src, "parse_error");
      else c.skip(src, "unreadable");
    }
  };

  const paradevDir = path.join(home, ".paradev");
  // CLI rows keyed by Paradev id, filled with host.db's paths below.
  const cliProjects = new Map<string, Obj>();
  const cliWorkspaces = new Map<string, Obj>();

  if (sources.has("paradev")) {
    // 1. The Paradev CLI.
    const bin = path.join(paradevDir, "bin", "paradev");
    if (deps.withCli !== false && g.kind("paradev", bin) === "file") {
      await guarded("paradev-v2", async () => {
        const run = async (args: string[], spec: Spec): Promise<unknown> => {
          const r = await deps.exec(bin, args, CLI_TIMEOUT);
          try {
            if (r.code !== 0) throw new CliUnavailable();
            return pickJson(r.stdout, spec);
          } finally {
            zero(r.stdout);
          }
        };
        try {
          const ps = (await run(["projects", "list", "--json"], CLI_PROJECTS)) as Obj[];
          for (const p of ps ?? []) if (str(p.id)) cliProjects.set(p.id as string, p);
          const ws = (await run(["workspaces", "list", "--json"], CLI_WORKSPACES)) as Obj[];
          for (const w of ws ?? []) if (str(w.id)) cliWorkspaces.set(w.id as string, w);
          // Pane layouts answer only while Paradev's app runs (Q-T-5).
          for (const id of cliWorkspaces.keys()) {
            try {
              const l = (await run(["panes", "list", "--workspace", id, "--json"], CLI_PANES)) as Obj | undefined;
              if (l && Array.isArray(l.tabs)) c.layouts++;
            } catch {
              break;
            }
          }
        } catch (e) {
          if (e instanceof CliUnavailable) c.skip("paradev-v2", "cli_unavailable");
          else throw e;
        }
      });
    }

    // 2. host.db, one per org folder.
    const orgs = g.list("paradev", path.join(paradevDir, "host")) ?? [];
    for (const org of orgs.filter((e) => e.kind === "dir")) {
      const db = path.join(paradevDir, "host", org.name, "host.db");
      if (g.kind("paradev", db) !== "file") continue;
      await guarded("paradev-v2", async () => {
        const projects = g.sqlite("paradev", db, SQL.hostProjects);
        const workspaces = g.sqlite("paradev", db, SQL.hostWorkspaces);
        const byId = new Map<string, ProjectRecord>();
        for (const p of projects) {
          const id = str(p.id);
          if (!id) continue;
          const cli = cliProjects.get(id);
          const rec = await addProject("paradev-v2", id, str(p.name) ?? str(cli?.name), str(p.repo_path) ?? str(cli?.path), {
            color: p.color,
            remote: p.repo_url ?? cli?.repo,
            deleted: p.deleted_at !== null && p.deleted_at !== undefined,
          });
          if (rec) byId.set(id, rec);
        }
        // Session workspaces have no project in Paradev; K10 needs one, so
        // they come under one "Sessions" project at their common folder.
        let sessions: ProjectRecord | null | undefined;
        for (const w of workspaces) {
          const id = str(w.id);
          if (!id) continue;
          const kind = w.type === "local" ? "local" : w.type === "session" ? "session" : "worktree";
          let project = str(w.project_id) ? byId.get(w.project_id as string) : undefined;
          if (!project && !str(w.project_id)) {
            if (sessions === undefined) {
              sessions = await addProject("paradev-v2", `sessions:${org.name}`, "Sessions", path.join(paradevDir, "sessions"), { synthetic: true });
            }
            project = sessions ?? undefined;
          }
          if (!project) {
            c.tally("paradev-v2").workspaces++;
            c.skip("paradev-v2", str(w.project_id) ? "deleted" : "not_git");
            continue;
          }
          const cli = cliWorkspaces.get(id);
          await addWorkspace("paradev-v2", project, id, kind, str(w.worktree_path), w.branch ?? cli?.branch, w.archived_at !== null && w.archived_at !== undefined);
        }
        // Agent configs: command and args only, never env_json.
        for (const a of g.sqlite("paradev", db, SQL.hostAgentConfigs)) addPreset("paradev-v2", a);
      });
    }

    // 3. local.db (v1).
    const localDb = path.join(paradevDir, "local.db");
    if (g.kind("paradev", localDb) === "file") {
      await guarded("paradev-v1", async () => {
        const projects = g.sqlite("paradev", localDb, SQL.localProjects);
        const worktrees = g.sqlite("paradev", localDb, SQL.localWorktrees);
        const workspaces = g.sqlite("paradev", localDb, SQL.localWorkspaces);
        const byId = new Map<string, ProjectRecord>();
        for (const p of projects) {
          const rec = str(p.id) ? await addProject("paradev-v1", p.id as string, str(p.name), str(p.main_repo_path), { color: p.color, branch: p.default_branch }) : null;
          if (rec) byId.set(p.id as string, rec);
        }
        const wtById = new Map(worktrees.filter((w) => str(w.id)).map((w) => [w.id as string, w]));
        for (const w of workspaces) {
          const project = str(w.project_id) ? byId.get(w.project_id as string) : undefined;
          if (!str(w.id)) continue;
          if (!project) {
            c.tally("paradev-v1").workspaces++;
            c.skip("paradev-v1", "deleted");
            continue;
          }
          const wt = str(w.worktree_id) ? wtById.get(w.worktree_id as string) : undefined;
          const kind = w.type === "branch" || w.type === "local" ? "local" : "worktree";
          await addWorkspace("paradev-v1", project, w.id as string, kind, kind === "local" ? project.repo_path : str(wt?.path), w.branch ?? wt?.branch, false);
        }
      });
    }

    // 4. app-state.json: tabsState only (v1 layouts; empty on current installs).
    const appState = path.join(paradevDir, "app-state.json");
    if (g.kind("paradev", appState) === "file") {
      await guarded("paradev-v1", () => {
        const s = readJson("paradev", appState, APP_STATE) as Obj | undefined;
        const tabs = (s?.tabsState as Obj | undefined)?.tabs;
        if (Array.isArray(tabs) && tabs.length) c.layouts++;
      });
    }
  }

  // 5. Orca.
  if (sources.has("orca")) {
    const orcaDir = path.join(home, "Library", "Application Support", "Orca");
    const index = path.join(orcaDir, "orca-profile-index.json");
    if (g.kind("orca", index) === "file") {
      await guarded("orca", async () => {
        const idx = readJson("orca", index, ORCA_INDEX) as Obj | undefined;
        const active = str(idx?.activeProfileId);
        if (!active || !/^[A-Za-z0-9_-]{1,128}$/.test(active)) {
          c.skip("orca", "parse_error");
          return;
        }
        const data = readJson("orca", path.join(orcaDir, "profiles", active, "orca-data.json"), ORCA_DATA) as Obj | undefined;
        const repos = (data?.repos as Obj[] | undefined) ?? [];
        const byRepo = new Map<string, ProjectRecord>();
        for (const r of repos) {
          if (!str(r.id)) continue;
          const rec = await addProject("orca", r.id as string, str(r.displayName), str(r.path), { color: r.badgeColor });
          if (rec) byRepo.set(r.id as string, rec);
        }
        const meta = (data?.worktreeMeta as Record<string, Obj> | undefined) ?? {};
        for (const [key, m] of Object.entries(meta)) {
          const sep = key.indexOf("::");
          const repoId = sep > 0 ? key.slice(0, sep) : "";
          const wtPath = sep > 0 ? key.slice(sep + 2) : "";
          const project = byRepo.get(repoId);
          if (!project) {
            c.tally("orca").workspaces++;
            c.skip("orca", "deleted");
            continue;
          }
          await addWorkspace("orca", project, key, wtPath === project.repo_path ? "local" : "worktree", wtPath, undefined, m?.isArchived === true);
        }
      });
    }
  }

  // 6. Disk truth: each repo's own worktree list (detached ones skipped).
  for (const project of [...c.projects]) {
    if (project.source_id.startsWith("sessions:")) continue;
    const r = await deps.git(["worktree", "list", "--porcelain"], { cwd: project.repo_path, home, timeoutMs: 10_000 });
    if (r.code !== 0) continue;
    for (const wt of parseWorktreeList(r.stdout)) {
      if (wt.bare || wt.prunable) continue;
      const real = g.realpath("disk", wt.path);
      // The main checkout is the project itself, not a workspace of its own.
      if (!real || real === project.repo_path || c.seenOnDisk.has(real)) continue;
      c.seenOnDisk.add(real);
      if (c.workspaceByPath.has(`${project.id}\0${real}`)) {
        // Known from its tool: fill the branch git reports when the tool had none.
        const known = c.workspaces.find((w) => w.project_id === project.id && w.path === real);
        if (known && !known.branch && wt.branch && safe(wt.branch, 255)) known.branch = wt.branch;
        continue;
      }
      if (!wt.branch) {
        c.tally("disk").workspaces++;
        c.skip("disk", "detached");
        continue;
      }
      await addWorkspace("disk", project, `${project.source}:${project.source_id}:${wt.path}`, real === project.repo_path ? "local" : "worktree", wt.path, wt.branch, false);
    }
  }

  // 7. The detector: Paradev's 8 default worktree roots.
  if (sources.has("detector")) await detect(deps, c, addProject, addWorkspace);

  // 8. Repo configs, through the guard: shown in review, never run.
  for (const row of c.rows.filter((r) => r.kind === "project")) {
    const rec = c.projects.find((p) => p.id === row.id);
    if (!rec || rec.source_id.startsWith("sessions:")) continue;
    const r = resolveConfig(guardReader(g, rec.repo_path));
    if (r.commands.length) row.commands = r.commands;
  }

  const preview: Preview = {
    sources: [...c.bySource.entries()].map(([source, t]) => ({
      source,
      found: { projects: t.projects, workspaces: t.workspaces, presets: t.presets },
      skipped: t.skipped.map((reason) => ({ reason })),
    })),
  };
  return { preview, rows: c.rows, records: { projects: c.projects, workspaces: c.workspaces, presets: c.presets }, layouts: c.layouts };
}

class CliUnavailable extends Error {}

// A ConfigReader over the guard (source "repo"): the same exact-file rule as
// the Terminals page's reader, with S's never-read list applied by the guard.
export function guardReader(g: ReadGuard, repo: string): ConfigReader {
  return {
    read(rel: string): string | null {
      if (!(CONFIG_FILES as readonly string[]).includes(rel)) throw new ConfigRefused("not_config");
      const real = g.realpath("repo", path.join(repo, rel));
      if (!real) return null;
      const relReal = path.relative(repo, real).split(path.sep).join("/");
      if (relReal !== rel) throw new ConfigRefused(relReal.startsWith("..") ? "outside_repo" : "not_config");
      if (g.kind("repo", real) !== "file") return null;
      let bytes: Uint8Array;
      try {
        bytes = g.read("repo", real, 256 << 10);
      } catch (e) {
        if (e instanceof GuardRefused) throw new ConfigRefused(e.reason === "never_read" ? "never_read" : "not_config");
        throw e;
      }
      try {
        return new TextDecoder().decode(bytes);
      } finally {
        zero(bytes);
      }
    },
  };
}

type AddProject = (
  src: K10Source,
  sourceId: string,
  name: string | undefined,
  repoPath: string | undefined,
  extra: { color?: unknown; remote?: unknown; branch?: unknown; tool?: string; deleted?: boolean; synthetic?: boolean },
) => Promise<ProjectRecord | null>;
type AddWorkspace = (
  src: K10Source,
  project: ProjectRecord,
  sourceId: string,
  kind: WorkspaceRecord["kind"],
  p: string | undefined,
  branch: unknown,
  archived: boolean,
) => Promise<void>;

// Ported from https://github.com/ParadevAI/Paradev at 0d1dedac,
// packages/host-service/src/projects/external-worktrees/external-worktrees.ts
// (detectExternalWorktrees; MIT, Copyright (c) 2025-2026 Superset Inc.; see
// THIRD_PARTY_NOTICES.md). FounderOS changes: walk
// each root to its depth, take folders whose `.git` is a file (a linked
// worktree), find the main repo with git (Paradev reads the gitdir pointer
// files; FounderOS asks git, so no file in a repo is opened), skip a tool's
// own clones, then adopt only worktrees with a branch checked out.
async function detect(deps: ImporterDeps, c: Collector, addProject: AddProject, addWorkspace: AddWorkspace): Promise<void> {
  const g = deps.guard;
  const skipNames = new Set(["node_modules", ".git"]);
  for (const source of EXTERNAL_WORKTREE_SOURCES) {
    const owned = source.toolOwnedDirs.map((d) => path.join(deps.home, d) + path.sep);
    for (const root of source.roots) {
      const found: string[] = [];
      let visited = 0;
      const walk = (dir: string, depth: number) => {
        if (visited >= 5000) return;
        const entries = g.list("detector", dir);
        if (!entries) return;
        visited += entries.length;
        if (entries.some((e) => e.name === ".git" && e.kind === "file")) {
          found.push(dir);
          return;
        }
        if (depth >= root.maxDepth) return;
        for (const e of entries) if (e.kind === "dir" && !skipNames.has(e.name)) walk(path.join(dir, e.name), depth + 1);
      };
      const start = path.join(deps.home, root.path);
      if (g.kind("detector", start) === "dir") walk(start, 0);
      for (const wtDir of found) {
        const common = await deps.git(["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: wtDir, home: deps.home, timeoutMs: 5000 });
        if (common.code !== 0) continue;
        const commonDir = common.stdout.trim();
        if (path.basename(commonDir) !== ".git") continue;
        const repo = g.realpath("detector", path.dirname(commonDir));
        if (!repo || owned.some((o) => (repo + path.sep).startsWith(o))) continue;
        const list = await deps.git(["worktree", "list", "--porcelain"], { cwd: repo, home: deps.home, timeoutMs: 10_000 });
        if (list.code !== 0) continue;
        const wtReal = g.realpath("detector", wtDir);
        if (!wtReal || c.seenOnDisk.has(wtReal)) continue; // found by its repo's own list already
        c.seenOnDisk.add(wtReal);
        const entry = parseWorktreeList(list.stdout).find((w) => g.realpath("detector", w.path) === wtReal);
        if (!entry || entry.bare || entry.prunable) continue;
        const project = await addProject("detector", repo, path.basename(repo), repo, { tool: source.id });
        if (!project) continue;
        if (!entry.branch) {
          c.tally("detector").workspaces++;
          c.skip("detector", "detached");
          continue;
        }
        await addWorkspace("detector", project, `${source.id}:${wtReal}`, "worktree", wtDir, entry.branch, false);
      }
    }
  }
}

// The body POST /terminals/import takes for the ticked rows. A workspace
// brings its project along; counts are the preview's, numbers only.
export function commitBody(p: ImportPreview, rowIds: readonly string[], machineId: string) {
  const want = new Set(rowIds);
  const workspaces = p.records.workspaces.filter((w) => want.has(w.id));
  const projectIds = new Set([...p.records.projects.filter((x) => want.has(x.id)).map((x) => x.id), ...workspaces.map((w) => w.project_id)]);
  const counts: Record<string, { projects: number; workspaces: number; presets: number; skipped: Record<string, number> }> = {};
  for (const s of p.preview.sources) {
    const skipped: Record<string, number> = {};
    for (const k of s.skipped) skipped[k.reason] = (skipped[k.reason] ?? 0) + 1;
    counts[s.source] = { ...s.found, skipped };
  }
  return {
    machine_id: machineId,
    projects: p.records.projects.filter((x) => projectIds.has(x.id)),
    workspaces,
    presets: p.records.presets.filter((x) => want.has(x.id)),
    counts,
  };
}

// Telemetry and logs: counts per source and per reason, never a path or name.
export function telemetryCounts(p: Preview): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const s of p.sources) {
    const t: Record<string, number> = { projects: s.found.projects, workspaces: s.found.workspaces, presets: s.found.presets };
    for (const k of s.skipped) t[`skipped_${k.reason}`] = (t[`skipped_${k.reason}`] ?? 0) + 1;
    out[s.source] = t;
  }
  return out;
}
