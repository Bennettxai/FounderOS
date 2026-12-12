// window.fos.term.projects, .worktrees and .scripts (T-24, T-25, T-27,
// T §6.2): Electron main does the disk side (folder checks, git worktrees,
// the config resolver, script panes) and records rows in Go with the
// operator and machine headers. Every call checks the sender (ipc/sender.ts)
// and local operator mode for the window's workspace, then makes sure this
// Mac is registered (Q-T-8). The renderer sends ids, a title, a folder the
// operator picked, a phase or a digest; never a command, an env or a path to
// run in. Scripts run only when their exact commands were approved.

import path from "node:path";
import type { SenderEventLike, TrustedIpc } from "../ipc/sender";
import type { WorkspaceVars } from "./env";
import type { GitRunner } from "./git";
import { fsConfigReader } from "./config/reader-fs";
import type { Phase } from "./config/resolve";
import { checkProjectFolder, FOLDER_MESSAGES } from "./projects";
import { remoteOrUndefined } from "./importer/records";
import { previewScripts, runScripts, type ScriptRunDeps } from "./scripts";
import { archiveWorkspace, createSession, createWorktree, pendingWork, pullBranch, removeWorktree, safeBranch, worktreesRoot, type FsLike } from "./worktrees";

export const WORKSPACE_CHANNELS = [
  "fos:projects:add",
  "fos:worktrees:create",
  "fos:worktrees:archive",
  "fos:worktrees:restore",
  "fos:worktrees:remove",
  "fos:worktrees:pending",
  "fos:worktrees:pull",
  "fos:scripts:preview",
  "fos:scripts:approve",
  "fos:scripts:run",
] as const;

export const NOT_OPERATOR = "Terminals on this Mac open only for the install operator, in the FounderOS app on this Mac.";

export interface ApiAnswer {
  status: number;
  json: unknown;
}

export interface WorkspacesIpcDeps {
  isOperator(event: SenderEventLike, workspace: string): Promise<boolean>;
  ensureMachine(workspace: string): Promise<string>;
  // Go, as Electron main: cookie, operator and machine headers.
  api(workspace: string, method: "GET" | "POST" | "PATCH", route: string, body?: unknown): Promise<ApiAnswer>;
  git: GitRunner;
  fs: FsLike;
  home(): string; // realpath
  env: Record<string, string | undefined>;
  // Opens a visible pane (the engine) running argv in cwd with the workspace's vars.
  openPane(o: { argv: string[]; cwd: string; workspace: WorkspaceVars; workspaceId: string; title: string }): Promise<{ sessionId: string }>;
  loginShell(): string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHASES: readonly Phase[] = ["setup", "teardown", "run"];

interface ProjectRow {
  id: string;
  name: string;
  repo_path: string | null;
  default_branch: string | null;
}
interface WorkspaceRow {
  id: string;
  project_id: string;
  kind: "worktree" | "session" | "local";
  path: string | null;
  name: string;
  branch: string | null;
}

function arg(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

function id(v: unknown, what: string): string {
  if (typeof v !== "string" || !UUID.test(v)) throw new Error(`Pick a ${what}.`);
  return v;
}

function ok(r: ApiAnswer, expect: number[], what: string): unknown {
  if (!expect.includes(r.status)) {
    const msg = (r.json as { error?: { message?: string } } | null)?.error?.message;
    throw new Error(msg ? msg : `FounderOS couldn't ${what}.`);
  }
  return r.json;
}

export function registerWorkspacesIpc(ipc: TrustedIpc, deps: WorkspacesIpcDeps): void {
  const gate = async (event: SenderEventLike, raw: unknown): Promise<string> => {
    const ws = arg(raw).workspace;
    if (typeof ws !== "string" || !UUID.test(ws) || !(await deps.isOperator(event, ws))) throw new Error(NOT_OPERATOR);
    await deps.ensureMachine(ws);
    return ws;
  };

  // This Mac's own copy of a project, with its path (Go serves it to this machine only).
  const project = async (ws: string, projectId: string): Promise<ProjectRow & { repo_path: string }> => {
    const rows = ok(await deps.api(ws, "GET", "/api/v1/fos/terminals/projects"), [200], "list projects") as ProjectRow[];
    const p = rows.find((r) => r.id === projectId);
    if (!p) throw new Error("That project isn't in this workspace.");
    if (!p.repo_path) throw new Error("That project lives on another Mac.");
    return p as ProjectRow & { repo_path: string };
  };
  const workspace = async (ws: string, workspaceId: string): Promise<WorkspaceRow & { path: string }> => {
    const rows = ok(await deps.api(ws, "GET", "/api/v1/fos/terminals/workspaces?archived=true"), [200], "list workspaces") as WorkspaceRow[];
    const w = rows.find((r) => r.id === workspaceId);
    if (!w) throw new Error("That workspace isn't in this workspace's list.");
    if (!w.path) throw new Error("That workspace lives on another Mac.");
    return w as WorkspaceRow & { path: string };
  };
  const approved = (ws: string) => async (projectId: string, sha: string) => {
    const r = ok(await deps.api(ws, "GET", `/api/v1/fos/terminals/projects/${projectId}/config-approval?sha256=${sha}`), [200], "check the approval") as { approved?: boolean };
    return r.approved === true;
  };
  const runDeps = (ws: string, p: ProjectRow & { repo_path: string }, w: { id: string; name: string; path: string }): ScriptRunDeps => ({
    approved: approved(ws),
    openPane: (o) =>
      deps.openPane({
        argv: o.argv,
        cwd: o.cwd,
        workspace: { rootPath: p.repo_path, name: w.name, path: w.path, orca: o.orcaEnv },
        workspaceId: w.id,
        title: "Scripts",
      }),
    shell: deps.loginShell,
  });

  ipc.handle("fos:projects:add", async (event, raw) => {
    const ws = await gate(event, raw);
    const a = arg(raw);
    const chk = await checkProjectFolder(typeof a.path === "string" ? a.path : "", { home: deps.home(), realpath: deps.fs.realpath, git: deps.git });
    if (!chk.ok) throw new Error(FOLDER_MESSAGES[chk.reason]);
    const remote = await deps.git(["remote", "get-url", "origin"], { cwd: chk.path, home: deps.home(), timeoutMs: 5000 });
    const head = await deps.git(["symbolic-ref", "--short", "HEAD"], { cwd: chk.path, home: deps.home(), timeoutMs: 5000 });
    const name = typeof a.name === "string" && a.name.trim() ? a.name.trim().slice(0, 200) : path.basename(chk.path);
    const body: Record<string, unknown> = { name, repo_path: chk.path };
    const url = remote.code === 0 ? remoteOrUndefined(remote.stdout.trim()) : undefined;
    if (url) body.remote_url = url;
    if (head.code === 0 && /^[A-Za-z0-9._/@+-]{1,255}$/.test(head.stdout.trim())) body.default_branch = head.stdout.trim();
    return ok(await deps.api(ws, "POST", "/api/v1/fos/terminals/projects", body), [201], "add the project");
  });

  ipc.handle("fos:worktrees:create", async (event, raw) => {
    const ws = await gate(event, raw);
    const a = arg(raw);
    const p = await project(ws, id(a.projectId, "project"));
    const kind = a.kind === "session" || a.kind === "local" ? a.kind : "worktree";
    const title = typeof a.title === "string" && a.title.trim() ? a.title.trim().slice(0, 200) : kind === "local" ? p.name : "Workspace";
    let made: { path: string; branch: string; base?: string };
    if (kind === "local") {
      const head = await deps.git(["symbolic-ref", "--short", "HEAD"], { cwd: p.repo_path, home: deps.home(), timeoutMs: 5000 });
      made = { path: p.repo_path, branch: head.code === 0 ? head.stdout.trim() : (p.default_branch ?? "main") };
    } else {
      const root = worktreesRoot(deps.env, deps.home(), deps.fs);
      if (!root) throw new Error("FOS_WORKTREES_DIR must be a folder inside your home folder.");
      const wdeps = { git: deps.git, fs: deps.fs, home: deps.home(), root };
      const base = typeof a.base === "string" && a.base ? a.base : (p.default_branch ?? "main");
      const r = kind === "session" ? await createSession({ title }, wdeps) : await createWorktree({ projectPath: p.repo_path, projectName: p.name, title, base }, wdeps);
      if (!r.ok) throw new Error(r.reason);
      made = r;
    }
    return ok(
      await deps.api(ws, "POST", "/api/v1/fos/terminals/workspaces", { project_id: p.id, kind, path: made.path, branch: made.branch, base_branch: made.base ?? null, name: title }),
      [201],
      "record the workspace",
    );
  });

  // Archive: the teardown first, and only once its commands are approved.
  ipc.handle("fos:worktrees:archive", async (event, raw) => {
    const ws = await gate(event, raw);
    const w = await workspace(ws, id(arg(raw).workspaceId, "workspace"));
    const p = await project(ws, w.project_id);
    const step = await archiveWorkspace({ projectId: p.id, workspacePath: w.path, reader: fsConfigReader(p.repo_path) }, runDeps(ws, p, w));
    if (!step.ok) return step; // needs approve_teardown, with the exact commands
    const row = ok(await deps.api(ws, "PATCH", `/api/v1/fos/terminals/workspaces/${w.id}`, { action: "archive" }), [200], "archive the workspace");
    return { ok: true, workspace: row, teardownSession: step.teardownSession ?? null };
  });

  ipc.handle("fos:worktrees:restore", async (event, raw) => {
    const ws = await gate(event, raw);
    const w = await workspace(ws, id(arg(raw).workspaceId, "workspace"));
    return ok(await deps.api(ws, "PATCH", `/api/v1/fos/terminals/workspaces/${w.id}`, { action: "restore" }), [200], "restore the workspace");
  });

  // Removes a worktree's folder; with changed files or unpushed commits it
  // answers the counts and waits for confirmed: true.
  ipc.handle("fos:worktrees:remove", async (event, raw) => {
    const ws = await gate(event, raw);
    const a = arg(raw);
    const w = await workspace(ws, id(a.workspaceId, "workspace"));
    if (w.kind !== "worktree") throw new Error("Only a worktree's folder is removed.");
    const p = await project(ws, w.project_id);
    const root = worktreesRoot(deps.env, deps.home(), deps.fs);
    if (!root) throw new Error("FOS_WORKTREES_DIR must be a folder inside your home folder.");
    const r = await removeWorktree({ projectPath: p.repo_path, path: w.path, confirmed: a.confirmed === true }, { git: deps.git, fs: deps.fs, home: deps.home(), root });
    if (!r.ok) return r;
    ok(await deps.api(ws, "PATCH", `/api/v1/fos/terminals/workspaces/${w.id}`, { action: "archive" }), [200], "archive the workspace");
    return { ok: true };
  });

  // Move to cloud (T-38, T §3.10) needs the branch pushed: main counts the
  // workspace's unpushed commits and changed files for Go's move-to-cloud.
  ipc.handle("fos:worktrees:pending", async (event, raw) => {
    const ws = await gate(event, raw);
    const w = await workspace(ws, id(arg(raw).workspaceId, "workspace"));
    const p = await pendingWork(w.path, { git: deps.git, home: deps.home() });
    if (!p) throw new Error("That workspace's folder isn't a git checkout.");
    return p;
  });

  // Pull to local (T-38): fetch the cloud workspace's branch and check it
  // out in the project's checkout or a new worktree; Go gets the workspace
  // row (the checkout's local row is reused when there is one). The
  // renderer then opens a shell there.
  ipc.handle("fos:worktrees:pull", async (event, raw) => {
    const ws = await gate(event, raw);
    const a = arg(raw);
    const p = await project(ws, id(a.projectId, "project"));
    if (!safeBranch(a.branch)) throw new Error("That isn't a branch name.");
    const into = a.into === "checkout" ? "checkout" : "worktree";
    let root = deps.home();
    if (into === "worktree") {
      const r = worktreesRoot(deps.env, deps.home(), deps.fs);
      if (!r) throw new Error("FOS_WORKTREES_DIR must be a folder inside your home folder.");
      root = r;
    }
    const step = await pullBranch({ projectPath: p.repo_path, projectName: p.name, branch: a.branch, into }, { git: deps.git, fs: deps.fs, home: deps.home(), root });
    if (!step.ok) return step;
    if (into === "checkout") {
      const rows = ok(await deps.api(ws, "GET", `/api/v1/fos/terminals/workspaces?project=${p.id}`), [200], "list workspaces") as WorkspaceRow[];
      const mine = rows.find((r) => r.kind === "local" && r.path === p.repo_path);
      if (mine) return { ok: true, workspace: mine };
    }
    const row = ok(
      await deps.api(ws, "POST", "/api/v1/fos/terminals/workspaces", { project_id: p.id, kind: into === "checkout" ? "local" : "worktree", path: step.path, branch: step.branch, name: into === "checkout" ? p.name : step.branch }),
      [201],
      "record the workspace",
    );
    return { ok: true, workspace: row };
  });

  ipc.handle("fos:scripts:preview", async (event, raw) => {
    const ws = await gate(event, raw);
    const p = await project(ws, id(arg(raw).projectId, "project"));
    const preview = previewScripts(fsConfigReader(p.repo_path));
    return { ...preview, approved: await approved(ws)(p.id, preview.sha256) };
  });

  // Approves exactly what the sheet showed: the digest must match the
  // commands as they are now.
  ipc.handle("fos:scripts:approve", async (event, raw) => {
    const ws = await gate(event, raw);
    const a = arg(raw);
    const p = await project(ws, id(a.projectId, "project"));
    const preview = previewScripts(fsConfigReader(p.repo_path));
    if (typeof a.sha256 !== "string" || a.sha256 !== preview.sha256) throw new Error("The commands changed since you looked. Review them again.");
    return ok(await deps.api(ws, "POST", `/api/v1/fos/terminals/projects/${p.id}/config-approval`, { config_sha256: preview.sha256, sources: preview.sources }), [200], "save the approval");
  });

  ipc.handle("fos:scripts:run", async (event, raw) => {
    const ws = await gate(event, raw);
    const a = arg(raw);
    const phase = PHASES.find((x) => x === a.phase);
    if (!phase) throw new Error("A phase is setup, teardown or run.");
    const w = await workspace(ws, id(a.workspaceId, "workspace"));
    const p = await project(ws, w.project_id);
    return runScripts({ projectId: p.id, workspacePath: w.path, phase, reader: fsConfigReader(p.repo_path) }, runDeps(ws, p, w));
  });
}
