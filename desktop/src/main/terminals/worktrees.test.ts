// T-25: worktree and session workspaces under the worktrees folder, branch
// names with a suffix on a collision, teardown only after approval, and a
// dirty worktree asks before removal.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fsConfigReader } from "./config/reader-fs";
import { runGit, type GitRunner } from "./git";
import { previewScripts } from "./scripts";
import {
  archiveWorkspace,
  createSession,
  createWorktree,
  pullBranch,
  removeWorktree,
  slugify,
  uniqueSlug,
  worktreesRoot,
  type FsLike,
  type WorktreeDeps,
} from "./worktrees";

const nodeFs: FsLike = {
  realpath: (p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return null;
    }
  },
  exists: (p) => fs.existsSync(p),
  mkdirp: (p) => fs.mkdirSync(p, { recursive: true }),
  list: (d) => fs.readdirSync(d),
};

async function setup(config?: Record<string, unknown>): Promise<{ home: string; project: string; deps: WorktreeDeps }> {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fos-wt-")));
  const project = path.join(home, "code", "launch-site");
  fs.mkdirSync(project, { recursive: true });
  const g = (args: string[]) => runGit(args, { cwd: project, home });
  assert.equal((await g(["init", "-q", "-b", "main"])).code, 0);
  if (config) {
    fs.mkdirSync(path.join(project, ".paradev"));
    fs.writeFileSync(path.join(project, ".paradev", "config.json"), JSON.stringify(config));
  }
  fs.writeFileSync(path.join(project, "README.md"), "hi\n");
  await g(["add", "-A"]);
  assert.equal((await g(["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "first"])).code, 0);
  const root = worktreesRoot({}, home, nodeFs);
  assert.ok(root);
  return { home, project, deps: { git: runGit, fs: nodeFs, home, root: root as string } };
}

test("creates under the worktrees folder", async () => {
  const { home, project, deps } = await setup();
  assert.equal(deps.root, path.join(home, "FounderOS", "worktrees"));
  const wt = await createWorktree({ projectPath: project, projectName: "Launch Site", title: "Fix the hero copy!", base: "main" }, deps);
  assert.ok(wt.ok);
  assert.equal(wt.ok && wt.path, path.join(home, "FounderOS", "worktrees", "launch-site", "fix-the-hero-copy"));
  assert.equal(wt.ok && wt.branch, "fix-the-hero-copy");
  assert.ok(fs.existsSync(path.join(home, "FounderOS", "worktrees", "launch-site", "fix-the-hero-copy", "README.md")));
  const s = await createSession({ title: "Scratch" }, deps);
  assert.equal(s.ok && s.path, path.join(deps.root, "_sessions", "scratch"));
  assert.ok(fs.existsSync(path.join(deps.root, "_sessions", "scratch", ".git")));
  // The folder must be inside home.
  assert.equal(worktreesRoot({ FOS_WORKTREES_DIR: "/tmp/elsewhere" }, home, nodeFs), null);
  assert.equal(worktreesRoot({ FOS_WORKTREES_DIR: "relative" }, home, nodeFs), null);
  assert.equal(worktreesRoot({ FOS_WORKTREES_DIR: home }, home, nodeFs), null);
  fs.symlinkSync(os.tmpdir(), path.join(home, "out"));
  assert.equal(worktreesRoot({ FOS_WORKTREES_DIR: path.join(home, "out", "wt") }, home, nodeFs), null);
  // A hostile base is refused, never passed as an option.
  const bad = await createWorktree({ projectPath: project, projectName: "x", title: "y", base: "--upload-pack=touch /tmp/x" }, deps);
  assert.equal(bad.ok, false);
});

test("collision adds a suffix", async () => {
  const { project, deps } = await setup();
  const a = await createWorktree({ projectPath: project, projectName: "app", title: "Hero copy", base: "main" }, deps);
  const b = await createWorktree({ projectPath: project, projectName: "app", title: "Hero copy", base: "main" }, deps);
  const c = await createWorktree({ projectPath: project, projectName: "app", title: "hero   COPY", base: "main" }, deps);
  assert.deepEqual([a, b, c].map((x) => x.ok && x.branch), ["hero-copy", "hero-copy-2", "hero-copy-3"]);
  const long = "x".repeat(60);
  assert.equal(slugify(long).length, 48);
  assert.equal(uniqueSlug(slugify(long), new Set([slugify(long)])).length, 48);
  assert.equal(uniqueSlug("main", new Set(["main"])), "main-2");
  assert.equal(slugify("!!!"), "workspace");
});

test("archive asks before teardown", async () => {
  const { project, deps } = await setup({ teardown: ["touch TORN_DOWN"] });
  const opened: string[][] = [];
  const approved = new Set<string>();
  const runDeps = {
    approved: async (_p: string, sha: string) => approved.has(sha),
    openPane: async (o: { argv: string[] }) => {
      opened.push(o.argv);
      return { sessionId: "tear-1" };
    },
    shell: () => "/bin/zsh",
  };
  const first = await archiveWorkspace({ projectId: "p", workspacePath: project, reader: fsConfigReader(project) }, runDeps);
  assert.deepEqual(first, { ok: false, needs: "approve_teardown", sha256: previewScripts(fsConfigReader(project)).sha256, commands: ["touch TORN_DOWN"] });
  assert.equal(opened.length, 0);
  approved.add(previewScripts(fsConfigReader(project)).sha256);
  assert.deepEqual(await archiveWorkspace({ projectId: "p", workspacePath: project, reader: fsConfigReader(project) }, runDeps), { ok: true, teardownSession: "tear-1" });
  // No teardown: archives at once.
  const { project: plain } = await setup();
  assert.deepEqual(await archiveWorkspace({ projectId: "p", workspacePath: plain, reader: fsConfigReader(plain) }, runDeps), { ok: true });
  void deps;
});

test("dirty worktree asks before removal", async () => {
  const { project, deps } = await setup();
  const wt = await createWorktree({ projectPath: project, projectName: "app", title: "Dirty", base: "main" }, deps);
  assert.ok(wt.ok);
  const dir = wt.ok ? wt.path : "";
  fs.writeFileSync(path.join(dir, "a.txt"), "1");
  fs.writeFileSync(path.join(dir, "README.md"), "changed\n");
  const asked = await removeWorktree({ projectPath: project, path: dir, confirmed: false }, deps);
  // No remote: the branch's one commit is unpushed too.
  assert.deepEqual(asked, { ok: false, needs: "confirm", changedFiles: 2, unpushedCommits: 1 });
  assert.ok(fs.existsSync(dir));
  assert.deepEqual(await removeWorktree({ projectPath: project, path: dir, confirmed: true }, deps), { ok: true });
  assert.equal(fs.existsSync(dir), false);
  // Never the main checkout.
  const main = await removeWorktree({ projectPath: project, path: project, confirmed: true }, deps);
  assert.equal(main.ok, false);
  assert.ok(fs.existsSync(path.join(project, "README.md")));
});

// T-38: Pull to local fetches the cloud workspace's branch, then checks it
// out in the project's checkout (only when it's clean) or in a new worktree.
test("pull to local checks out the branch", async () => {
  const { home, project, deps } = await setup();
  const origin = path.join(home, "origin.git");
  const g = (args: string[], cwd: string) => runGit(["-c", "protocol.file.allow=always", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, home });
  assert.equal((await g(["init", "-q", "--bare", origin], home)).code, 0);
  assert.equal((await g(["remote", "add", "origin", origin], project)).code, 0);
  assert.equal((await g(["push", "-q", "origin", "main"], project)).code, 0);
  // The cloud pushed hero-copy with one commit on top of main.
  const cloud = path.join(home, "cloud");
  assert.equal((await g(["clone", "-q", origin, cloud], home)).code, 0);
  await g(["switch", "-q", "-c", "hero-copy"], cloud);
  fs.writeFileSync(path.join(cloud, "hero.txt"), "from the cloud\n");
  await g(["add", "-A"], cloud);
  assert.equal((await g(["commit", "-q", "-m", "hero"], cloud)).code, 0);
  assert.equal((await g(["push", "-q", "origin", "hero-copy"], cloud)).code, 0);

  // Only https is fetched: the real runner refuses this file remote.
  const https = await pullBranch({ projectPath: project, projectName: "Launch Site", branch: "hero-copy", into: "checkout" }, deps);
  assert.equal(https.ok, false);
  // The same steps with the file transport allowed, as the fixture's remote needs.
  const fileOk: GitRunner = (args, o) => runGit(["-c", "protocol.file.allow=always", ...args], o);
  const d = { ...deps, git: fileOk };
  // A changed file in the checkout: refused, nothing switched.
  fs.writeFileSync(path.join(project, "README.md"), "local edit\n");
  const dirty = await pullBranch({ projectPath: project, projectName: "Launch Site", branch: "hero-copy", into: "checkout" }, d);
  assert.deepEqual(dirty, { ok: false, reason: "The project's checkout has 1 changed file. Commit or stash them, or pull into a new worktree." });
  // Into a new worktree instead: the branch, tracking the cloud's.
  const wt = await pullBranch({ projectPath: project, projectName: "Launch Site", branch: "hero-copy", into: "worktree" }, d);
  assert.deepEqual(wt, { ok: true, path: path.join(deps.root, "launch-site", "hero-copy"), branch: "hero-copy" });
  assert.equal(fs.readFileSync(path.join(deps.root, "launch-site", "hero-copy", "hero.txt"), "utf8"), "from the cloud\n");
  assert.equal((await runGit(["rev-parse", "--abbrev-ref", "@{upstream}"], { cwd: path.join(deps.root, "launch-site", "hero-copy"), home })).stdout.trim(), "origin/hero-copy");
  await g(["worktree", "remove", "--", path.join(deps.root, "launch-site", "hero-copy")], project);
  // Clean, into the checkout: a local branch that exists only fast-forwards.
  await g(["checkout", "-q", "--", "README.md"], project);
  fs.writeFileSync(path.join(cloud, "hero.txt"), "second\n");
  await g(["commit", "-qam", "again"], cloud);
  await g(["push", "-q", "origin", "hero-copy"], cloud);
  const co = await pullBranch({ projectPath: project, projectName: "Launch Site", branch: "hero-copy", into: "checkout" }, d);
  assert.deepEqual(co, { ok: true, path: project, branch: "hero-copy" });
  assert.equal((await runGit(["symbolic-ref", "--short", "HEAD"], { cwd: project, home })).stdout.trim(), "hero-copy");
  assert.equal(fs.readFileSync(path.join(project, "hero.txt"), "utf8"), "second\n");
  // A hostile branch is refused before git sees it.
  for (const bad of ["--upload-pack=touch /tmp/x", "a..b", "x y", "main.lock"]) {
    assert.deepEqual(await pullBranch({ projectPath: project, projectName: "x", branch: bad, into: "worktree" }, d), { ok: false, reason: "That isn't a branch name." });
  }
});
