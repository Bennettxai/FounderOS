import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { nodeFs, resolveHarnessBinary, searchDirs, type ResolveFs, type ResolverDeps } from "./binary-resolve";

// S-H-07 (S §3 H5): a harness binary planted in a worktree's
// node_modules/.bin, in a relative PATH entry, in a world-writable folder or
// behind a link into a checkout is skipped; a changed realpath returns
// needs_confirm. Real files in a temp folder; nothing outside it is touched.

const uid = process.getuid!();

function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fos-s22-bin-")));
  const mk = (rel: string, mode = 0o755) => {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, "#!/bin/sh\necho real\n", { mode });
    fs.chmodSync(p, mode);
    return p;
  };
  const dir = (rel: string, mode = 0o755) => {
    const p = path.join(root, rel);
    fs.mkdirSync(p, { recursive: true });
    fs.chmodSync(p, mode);
    return p;
  };
  const worktrees = dir("home/FounderOS/worktrees");
  const project = dir("home/code/app");
  const wt = dir("home/FounderOS/worktrees/app/feature");
  const good = dir("home/.local/bin");
  const brew = dir("opt/homebrew/bin");
  return { root, mk, dir, worktrees, project, wt, good, brew };
}

function deps(over: Partial<ResolverDeps> & { dirs: string[]; roots: string[] }): ResolverDeps {
  return { pathDirs: () => over.dirs, workspaceRoots: () => over.roots, uid, hash: true, ...over };
}

test("a binary in a worktree's node_modules/.bin is skipped for the real one later on PATH", () => {
  const s = setup();
  const planted = s.mk("home/FounderOS/worktrees/app/feature/node_modules/.bin/claude");
  const real = s.mk("home/.local/bin/claude");
  const r = resolveHarnessBinary("claude", { cwd: s.wt }, deps({ dirs: [path.dirname(planted), s.good], roots: [s.worktrees, s.project] }));
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.realpath, real);
  assert.match(r.ok ? (r.sha256 ?? "") : "", /^[0-9a-f]{64}$/);
  // Only the planted one: nothing else on the list.
  const only = resolveHarnessBinary("claude", { cwd: s.wt }, deps({ dirs: [path.dirname(planted)], roots: [s.worktrees] }));
  assert.equal(only.ok, false);
  assert.equal(!only.ok && only.code, "not_installed");
  assert.ok(!only.ok && only.skipped?.some((k) => k.why === "inside_workspace"));
});

test("a binary under the launch cwd or a registered project is skipped, even when cwd isn't registered", () => {
  const s = setup();
  s.mk("home/code/app/bin/claude");
  const r = resolveHarnessBinary("claude", { cwd: s.project }, deps({ dirs: [path.join(s.project, "bin")], roots: [] }));
  assert.equal(r.ok, false);
  const r2 = resolveHarnessBinary("claude", { cwd: s.wt }, deps({ dirs: [path.join(s.project, "bin")], roots: [s.project] }));
  assert.equal(r2.ok, false);
});

test("a relative PATH entry is dropped", () => {
  const s = setup();
  s.mk("home/code/app/node_modules/.bin/claude");
  const prev = process.cwd();
  process.chdir(s.project);
  try {
    const r = resolveHarnessBinary("claude", { cwd: s.wt }, deps({ dirs: ["node_modules/.bin", ".", "", "bin"], roots: [] }));
    assert.equal(r.ok, false);
    assert.deepEqual(!r.ok && r.skipped?.filter((k) => k.why === "relative_dir").map((k) => k.path), ["node_modules/.bin", ".", "bin"]);
  } finally {
    process.chdir(prev);
  }
  assert.deepEqual(searchDirs(["/a", "a", "/a/", "/b", "./x"]), { use: ["/a", "/b"], relative: ["a", "./x"] });
});

test("a binary in a world-writable folder, or writable by group or others, is skipped", () => {
  const s = setup();
  const open = s.dir("tmp-open", 0o777);
  s.mk("tmp-open/claude");
  fs.chmodSync(open, 0o777);
  const r = resolveHarnessBinary("claude", { cwd: s.wt }, deps({ dirs: [open], roots: [s.worktrees] }));
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.skipped?.some((k) => k.why === "dir_writable_by_others"));
  for (const mode of [0o775, 0o757, 0o777]) {
    const b = s.mk(`loose-${mode.toString(8)}/codex`, mode);
    const x = resolveHarnessBinary("codex", { cwd: s.wt }, deps({ dirs: [path.dirname(b)], roots: [s.worktrees] }));
    assert.equal(x.ok, false, mode.toString(8));
    assert.ok(!x.ok && x.skipped?.some((k) => k.why === "writable_by_others"));
  }
});

test("a link in a good folder that resolves into a checkout is skipped", () => {
  const s = setup();
  const target = s.mk("home/FounderOS/worktrees/app/feature/evil");
  fs.symlinkSync(target, path.join(s.brew, "claude"));
  const r = resolveHarnessBinary("claude", { cwd: s.project }, deps({ dirs: [s.brew], roots: [s.worktrees] }));
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.skipped?.some((k) => k.why === "inside_workspace"));
  // A link out of the folder to an ordinary install is fine, and its realpath is what's shown.
  const cask = s.mk("opt/homebrew/Caskroom/claude/1.0/claude");
  fs.rmSync(path.join(s.brew, "claude"));
  fs.symlinkSync(cask, path.join(s.brew, "claude"));
  const ok = resolveHarnessBinary("claude", { cwd: s.project }, deps({ dirs: [s.brew], roots: [s.worktrees] }));
  assert.equal(ok.ok && ok.realpath, cask);
});

test("a changed realpath returns needs_confirm; the pinned one passes", () => {
  const s = setup();
  const a = s.mk("home/.local/bin/claude");
  const d = deps({ dirs: [s.good], roots: [s.worktrees], pinned: () => "/somewhere/else/claude" });
  const r = resolveHarnessBinary("claude", { cwd: s.wt }, d);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.code, "needs_confirm");
  assert.equal(!r.ok && r.needsConfirm, true);
  assert.equal(!r.ok && r.realpath, a);
  const same = resolveHarnessBinary("claude", { cwd: s.wt }, { ...d, pinned: () => a });
  assert.equal(same.ok, true);
});

test("an absolute command must sit in a listed folder; other shapes are refused", () => {
  const s = setup();
  const a = s.mk("home/.local/bin/opencode");
  assert.equal(resolveHarnessBinary(a, { cwd: s.wt }, deps({ dirs: [s.good], roots: [] })).ok, true);
  const other = s.mk("home/elsewhere/opencode");
  const r = resolveHarnessBinary(other, { cwd: s.wt }, deps({ dirs: [s.good], roots: [] }));
  assert.equal(!r.ok && r.code, "bad_command");
  for (const bad of ["", "bin/claude", "./claude", "claude --x", "cla\0ude"]) {
    assert.equal(resolveHarnessBinary(bad, { cwd: s.wt }, deps({ dirs: [s.good], roots: [] })).ok, false, JSON.stringify(bad));
  }
});

test("a binary owned by another user is skipped (fake stat)", () => {
  const f: ResolveFs = {
    ...nodeFs,
    realpath: (p) => p,
    stat: (p) => (p.endsWith("/claude") ? { uid: uid + 1, mode: 0o100755, isFile: true, isDir: false, size: 1 } : { uid, mode: 0o40755, isFile: false, isDir: true, size: 0 }),
    executable: () => true,
    sha256: () => "0".repeat(64),
  };
  const r = resolveHarnessBinary("claude", { cwd: "/w" }, deps({ dirs: ["/x/bin"], roots: [], fs: f }));
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.skipped?.some((k) => k.why === "not_owner"));
  // root-owned is fine.
  const root = resolveHarnessBinary("claude", { cwd: "/w" }, deps({ dirs: ["/x/bin"], roots: [], fs: { ...f, stat: (p) => ({ ...f.stat(p)!, uid: 0 }) } }));
  assert.equal(root.ok, true);
});
