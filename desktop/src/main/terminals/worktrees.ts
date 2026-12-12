// Worktree, session and local workspaces (T-25, T §3.7), as Paradev has
// them:
//   worktree: git worktree add -b <branch> <FOS_WORKTREES_DIR>/<project>/<branch> <base>
//   session:  a git-initialised scratch folder under FOS_WORKTREES_DIR/_sessions/
//   local:    the project's main checkout
// Branch names are slugs of the title, at most 48 characters, with -2, -3 on
// a collision. Archiving runs the project's teardown only after the
// operator approved those exact commands (scripts.ts); removing a worktree
// with uncommitted or unpushed work asks first and names the count. Go
// records the rows (POST and PATCH /terminals/workspaces); this file does
// the disk side, with git run hardened (git.ts).

import path from "node:path";
import type { GitOptions, GitRunner } from "./git";
import { insideHome } from "./projects";
import type { ConfigReader } from "./config/resolve";
import { previewScripts, runScripts, type ScriptRunDeps } from "./scripts";

export const MAX_BRANCH = 48;
export const SESSIONS_DIR = "_sessions";

export function slugify(title: string, max = MAX_BRANCH): string {
  const s = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
  return s || "workspace";
}

// slug, then slug-2, slug-3, ... never longer than max.
export function uniqueSlug(slug: string, taken: ReadonlySet<string>, max = MAX_BRANCH): string {
  if (!taken.has(slug)) return slug;
  for (let i = 2; ; i++) {
    const suffix = `-${i}`;
    const name = `${slug.slice(0, max - suffix.length).replace(/-+$/g, "")}${suffix}`;
    if (!taken.has(name)) return name;
  }
}

export interface FsLike {
  realpath(p: string): string | null;
  exists(p: string): boolean;
  mkdirp(p: string): void;
  list(dir: string): string[];
}

// FOS_WORKTREES_DIR (default ~/FounderOS/worktrees). It must realpath
// inside home: the folder, or the nearest part of it that exists.
export function worktreesRoot(env: Record<string, string | undefined>, home: string, fs: FsLike): string | null {
  const raw = env.FOS_WORKTREES_DIR?.trim() || path.join(home, "FounderOS", "worktrees");
  if (!path.isAbsolute(raw)) return null;
  let probe = path.resolve(raw);
  const tail: string[] = [];
  while (!fs.exists(probe)) {
    tail.unshift(path.basename(probe));
    const up = path.dirname(probe);
    if (up === probe) return null;
    probe = up;
  }
  const real = fs.realpath(probe);
  if (!real) return null;
  const full = path.join(real, ...tail);
  return insideHome(full, home) && full !== home ? full : null;
}

export interface WorktreeDeps {
  git: GitRunner;
  fs: FsLike;
  home: string;
  root: string; // worktreesRoot's answer
}

export type Created = { ok: true; kind: "worktree" | "session"; path: string; branch: string; base?: string } | { ok: false; reason: string };

export async function createWorktree(
  o: { projectPath: string; projectName: string; title: string; base: string },
  deps: WorktreeDeps,
): Promise<Created> {
  const branches = await deps.git(["for-each-ref", "--format=%(refname:short)", "refs/heads"], { cwd: o.projectPath, home: deps.home });
  if (branches.code !== 0) return { ok: false, reason: "The project's branches couldn't be listed." };
  const projectDir = path.join(deps.root, slugify(o.projectName, 64));
  const taken = new Set(branches.stdout.split("\n").map((b) => b.trim()).filter(Boolean));
  for (const d of deps.fs.exists(projectDir) ? deps.fs.list(projectDir) : []) taken.add(d);
  const branch = uniqueSlug(slugify(o.title), taken);
  const dir = path.join(projectDir, branch);
  if (!/^[A-Za-z0-9._/-]{1,255}$/.test(o.base) || o.base.startsWith("-")) return { ok: false, reason: "That base isn't a branch name." };
  deps.fs.mkdirp(projectDir);
  const add = await deps.git(["worktree", "add", "-b", branch, "--", dir, o.base], { cwd: o.projectPath, home: deps.home, timeoutMs: 60_000 });
  if (add.code !== 0) return { ok: false, reason: "git couldn't add the worktree." };
  return { ok: true, kind: "worktree", path: dir, branch, base: o.base };
}

export async function createSession(o: { title: string }, deps: WorktreeDeps): Promise<Created> {
  const base = path.join(deps.root, SESSIONS_DIR);
  const taken = new Set(deps.fs.exists(base) ? deps.fs.list(base) : []);
  const name = uniqueSlug(slugify(o.title), taken);
  const dir = path.join(base, name);
  deps.fs.mkdirp(dir);
  const init = await deps.git(["init", "-q", "-b", "main"], { cwd: dir, home: deps.home });
  if (init.code !== 0) return { ok: false, reason: "git couldn't start the session folder." };
  return { ok: true, kind: "session", path: dir, branch: "main" };
}

export type ArchiveStep =
  | { ok: true; teardownSession?: string }
  | { ok: false; needs: "approve_teardown"; sha256: string; commands: string[] }
  | { ok: false; reason: string };

// Archive: the teardown runs first, but only once its exact commands were
// approved; without teardown commands it archives at once. Go's PATCH
// {action: "archive"} follows a true answer.
export async function archiveWorkspace(
  o: { projectId: string; workspacePath: string; reader: ConfigReader },
  deps: ScriptRunDeps,
): Promise<ArchiveStep> {
  const p = previewScripts(o.reader);
  const teardown = p.commands.filter((c) => c.phase === "teardown");
  if (teardown.length === 0) return { ok: true };
  const r = await runScripts({ projectId: o.projectId, workspacePath: o.workspacePath, phase: "teardown", reader: o.reader }, deps);
  if (r.ok) return { ok: true, teardownSession: r.sessionId };
  if (r.reason === "not_approved") return { ok: false, needs: "approve_teardown", sha256: r.sha256, commands: teardown.map((c) => c.command) };
  return { ok: false, reason: r.reason };
}

export type RemoveStep = { ok: true } | { ok: false; needs: "confirm"; changedFiles: number; unpushedCommits: number } | { ok: false; reason: string };

// Counts what removing would lose: changed files and commits not on the
// upstream (all local commits when there is no upstream).
export async function pendingWork(dir: string, deps: Pick<WorktreeDeps, "git" | "home">): Promise<{ changedFiles: number; unpushedCommits: number } | null> {
  const st = await deps.git(["status", "--porcelain", "--untracked-files=normal"], { cwd: dir, home: deps.home });
  if (st.code !== 0) return null;
  const changedFiles = st.stdout.split("\n").filter((l) => l.trim()).length;
  let unpushed = await deps.git(["rev-list", "--count", "@{upstream}..HEAD"], { cwd: dir, home: deps.home });
  if (unpushed.code !== 0) unpushed = await deps.git(["rev-list", "--count", "HEAD", "--not", "--remotes"], { cwd: dir, home: deps.home });
  const unpushedCommits = unpushed.code === 0 ? Number.parseInt(unpushed.stdout.trim(), 10) || 0 : 0;
  return { changedFiles, unpushedCommits };
}

// A branch name the cloud workspace gave: plain, never an option or a range.
export function safeBranch(b: unknown): b is string {
  return typeof b === "string" && /^[A-Za-z0-9._/-]{1,255}$/.test(b) && !b.startsWith("-") && !b.includes("..") && !b.endsWith("/") && !b.endsWith(".lock");
}

export type PullStep = { ok: true; path: string; branch: string } | { ok: false; reason: string };

// Pull to local (T §3.10): fetch the branch from origin (https only), then
// check it out in the project's own checkout, which must have no changed
// files, or in a new worktree under the worktrees folder. A local branch
// that already exists only fast-forwards; nothing is reset or overwritten.
export async function pullBranch(o: { projectPath: string; projectName: string; branch: string; into: "checkout" | "worktree" }, deps: WorktreeDeps): Promise<PullStep> {
  if (!safeBranch(o.branch)) return { ok: false, reason: "That isn't a branch name." };
  const g = (args: string[], cwd = o.projectPath, extra: Partial<GitOptions> = {}) => deps.git(args, { cwd, home: deps.home, timeoutMs: 60_000, ...extra });
  const remoteRef = `refs/remotes/origin/${o.branch}`;
  const fetch = await g(["fetch", "--no-tags", "origin", `+refs/heads/${o.branch}:${remoteRef}`], o.projectPath, { allowProtocol: "https" });
  if (fetch.code !== 0) return { ok: false, reason: `git couldn't fetch ${o.branch} from the project's https remote.` };
  const local = (await g(["rev-parse", "--verify", "--quiet", `refs/heads/${o.branch}`])).code === 0;
  let dir = o.projectPath;
  if (o.into === "checkout") {
    const pending = await pendingWork(o.projectPath, deps);
    if (!pending) return { ok: false, reason: "The project's folder isn't a git checkout." };
    if (pending.changedFiles > 0) return { ok: false, reason: `The project's checkout has ${pending.changedFiles} changed file${pending.changedFiles === 1 ? "" : "s"}. Commit or stash them, or pull into a new worktree.` };
    const sw = await g(local ? ["switch", o.branch] : ["switch", "--track", "-c", o.branch, `origin/${o.branch}`]);
    if (sw.code !== 0) return { ok: false, reason: `git couldn't switch the checkout to ${o.branch}.` };
  } else {
    const projectDir = path.join(deps.root, slugify(o.projectName, 64));
    const taken = new Set(deps.fs.exists(projectDir) ? deps.fs.list(projectDir) : []);
    dir = path.join(projectDir, uniqueSlug(slugify(o.branch), taken));
    deps.fs.mkdirp(projectDir);
    const add = await g(local ? ["worktree", "add", "--", dir, o.branch] : ["worktree", "add", "--track", "-b", o.branch, "--", dir, `origin/${o.branch}`]);
    if (add.code !== 0) return { ok: false, reason: `git couldn't add a worktree on ${o.branch}. It may be checked out somewhere else already.` };
  }
  if (local) {
    const ff = await g(["merge", "--ff-only", remoteRef], dir);
    if (ff.code !== 0) return { ok: false, reason: `${o.branch} here has commits the cloud's doesn't, so it wasn't fast-forwarded. It's checked out as it was.` };
  }
  return { ok: true, path: dir, branch: o.branch };
}

// Removes a worktree's folder (never the main checkout). With pending work
// it asks first, naming the counts; confirmed, it removes anyway.
export async function removeWorktree(o: { projectPath: string; path: string; confirmed: boolean }, deps: WorktreeDeps): Promise<RemoveStep> {
  const real = deps.fs.realpath(o.path);
  if (!real || !insideHome(real, deps.root) || real === deps.root) return { ok: false, reason: "Only worktrees under the worktrees folder are removed." };
  const pending = await pendingWork(real, deps);
  if (!pending) return { ok: false, reason: "That folder isn't a git worktree." };
  if ((pending.changedFiles > 0 || pending.unpushedCommits > 0) && !o.confirmed) return { ok: false, needs: "confirm", ...pending };
  const args = ["worktree", "remove", ...(pending.changedFiles > 0 ? ["--force"] : []), "--", real];
  const r = await deps.git(args, { cwd: o.projectPath, home: deps.home, timeoutMs: 60_000 });
  return r.code === 0 ? { ok: true } : { ok: false, reason: "git couldn't remove the worktree." };
}
