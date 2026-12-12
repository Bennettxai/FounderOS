// T-24, T-25, T-27 over IPC: operator only, this Mac registered first, the
// folder checked, worktrees made under the worktrees folder and recorded in
// Go, teardown and scripts only once their exact commands were approved, and
// an approval only for the commands the sheet showed.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { SenderEventLike, TrustedIpc } from "../ipc/sender";
import { runGit } from "./git";
import { NOT_OPERATOR, registerWorkspacesIpc, type ApiAnswer } from "./workspaces-ipc";
import type { FsLike } from "./worktrees";

const WS = "0193a1b2-c3d4-7e5f-8a6b-0000000000ff";
const MAC = "0193a1b2-c3d4-7e5f-8a6b-0000000000a1";
let n = 0;
const newId = () => `0193a1b2-c3d4-7e5f-8a6b-${String(++n).padStart(12, "0")}`;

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

// A tiny Go stand-in: projects, workspaces and approvals, as the routes answer.
function fakeGo() {
  const projects: Record<string, unknown>[] = [];
  const workspaces: Record<string, unknown>[] = [];
  const approvals = new Set<string>();
  const calls: string[] = [];
  const api = async (_ws: string, method: string, route: string, body?: unknown): Promise<ApiAnswer> => {
    calls.push(`${method} ${route}`);
    const b = (body ?? {}) as Record<string, unknown>;
    if (method === "GET" && route === "/api/v1/fos/terminals/projects") return { status: 200, json: projects };
    if (method === "POST" && route === "/api/v1/fos/terminals/projects") {
      const p = { id: newId(), machine_id: MAC, default_branch: null, ...b };
      projects.push(p);
      return { status: 201, json: p };
    }
    if (method === "GET" && route.startsWith("/api/v1/fos/terminals/workspaces")) return { status: 200, json: workspaces };
    if (method === "POST" && route === "/api/v1/fos/terminals/workspaces") {
      const w = { id: newId(), archived_at: null, ...b };
      workspaces.push(w);
      return { status: 201, json: w };
    }
    const wsPatch = route.match(/^\/api\/v1\/fos\/terminals\/workspaces\/([^/]+)$/);
    if (method === "PATCH" && wsPatch) {
      const w = workspaces.find((x) => x.id === wsPatch[1])!;
      w.archived_at = b.action === "archive" ? "now" : null;
      return { status: 200, json: w };
    }
    const ap = route.match(/^\/api\/v1\/fos\/terminals\/projects\/([^/]+)\/config-approval(?:\?sha256=([0-9a-f]+))?$/);
    if (ap && method === "GET") return { status: 200, json: { approved: approvals.has(`${ap[1]}:${ap[2]}`) } };
    if (ap && method === "POST") {
      approvals.add(`${ap[1]}:${b.config_sha256}`);
      return { status: 200, json: { approved: true } };
    }
    return { status: 404, json: null };
  };
  return { api, projects, workspaces, approvals, calls };
}

async function setup() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fos-wsipc-")));
  const repo = path.join(home, "code", "app");
  fs.mkdirSync(path.join(repo, ".paradev"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".paradev", "config.json"), JSON.stringify({ setup: ["touch SET_UP"], teardown: ["touch TORN_DOWN"] }));
  fs.writeFileSync(path.join(repo, "README.md"), "x\n");
  const g = (args: string[]) => runGit(args, { cwd: repo, home });
  await g(["init", "-q", "-b", "main"]);
  await g(["add", "-A"]);
  await g(["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "first"]);
  const handlers = new Map<string, (e: SenderEventLike, ...a: unknown[]) => unknown>();
  const ipc: TrustedIpc = { handle: (c, h) => void handlers.set(c, h), on: () => {} };
  const go = fakeGo();
  const panes: { argv: string[]; cwd: string; workspace: unknown }[] = [];
  const ensured: string[] = [];
  registerWorkspacesIpc(ipc, {
    isOperator: async (e) => (e.sender as unknown as { id: number }).id === 1,
    ensureMachine: async (ws) => {
      ensured.push(ws);
      return MAC;
    },
    api: go.api,
    git: runGit,
    fs: nodeFs,
    home: () => home,
    env: {},
    openPane: async (o) => {
      panes.push(o);
      return { sessionId: `pane-${panes.length}` };
    },
    loginShell: () => "/bin/zsh",
  });
  const call = (channel: string, arg: Record<string, unknown>, sender = 1) =>
    Promise.resolve(handlers.get(channel)!({ sender: { id: sender, mainFrame: {} } as never, senderFrame: { url: "app://x" } }, { workspace: WS, ...arg }));
  return { home, repo, go, panes, ensured, call };
}

test("operator only, and this Mac registered before anything", async () => {
  const { call, go, ensured, repo } = await setup();
  await assert.rejects(call("fos:projects:add", { path: repo }, 2), new RegExp(NOT_OPERATOR.slice(0, 20)));
  assert.deepEqual(go.calls, []);
  assert.deepEqual(ensured, []);
  const p = (await call("fos:projects:add", { path: path.join(repo, ".paradev") })) as { repo_path: string; name: string };
  assert.equal(p.repo_path, repo, "a subfolder adds the repo's top level");
  assert.deepEqual(ensured, [WS]);
  await assert.rejects(call("fos:projects:add", { path: os.tmpdir() }), /outside/);
});

test("worktrees are made under the worktrees folder and recorded; archive asks before teardown", async () => {
  const { call, go, panes, home, repo } = await setup();
  const p = (await call("fos:projects:add", { path: repo })) as { id: string };
  const w = (await call("fos:worktrees:create", { projectId: p.id, title: "Hero copy" })) as { id: string; path: string; branch: string };
  assert.equal(w.path, path.join(home, "FounderOS", "worktrees", "app", "hero-copy"));
  assert.equal(w.branch, "hero-copy");
  assert.ok(fs.existsSync(path.join(w.path, "README.md")));
  const s = (await call("fos:worktrees:create", { projectId: p.id, kind: "session", title: "Scratch" })) as { path: string };
  assert.equal(s.path, path.join(home, "FounderOS", "worktrees", "_sessions", "scratch"));
  // Archive: teardown not approved yet, so it asks with the exact command.
  const asked = (await call("fos:worktrees:archive", { workspaceId: w.id })) as { ok: boolean; needs: string; commands: string[]; sha256: string };
  assert.deepEqual([asked.ok, asked.needs, asked.commands], [false, "approve_teardown", ["touch TORN_DOWN"]]);
  assert.equal(panes.length, 0);
  // Approving needs the digest the sheet showed.
  const preview = (await call("fos:scripts:preview", { projectId: p.id })) as { sha256: string; approved: boolean; commands: { phase: string; command: string; file: string }[] };
  assert.equal(preview.approved, false);
  assert.deepEqual(preview.commands.map((c) => `${c.phase}:${c.command}:${c.file}`), ["setup:touch SET_UP:.paradev/config.json", "teardown:touch TORN_DOWN:.paradev/config.json"]);
  await assert.rejects(call("fos:scripts:approve", { projectId: p.id, sha256: "0".repeat(64) }), /changed/);
  await call("fos:scripts:approve", { projectId: p.id, sha256: preview.sha256 });
  const done = (await call("fos:worktrees:archive", { workspaceId: w.id })) as { ok: boolean; teardownSession: string };
  assert.deepEqual([done.ok, done.teardownSession], [true, "pane-1"]);
  assert.equal(panes[0].cwd, w.path);
  assert.deepEqual(panes[0].argv, ["/bin/zsh", "-l", "-c", '(touch TORN_DOWN); exec "$SHELL" -l']);
  assert.ok(go.calls.includes(`PATCH /api/v1/fos/terminals/workspaces/${w.id}`));
  await call("fos:worktrees:restore", { workspaceId: w.id });
  // A changed config asks again before running.
  fs.writeFileSync(path.join(repo, ".paradev", "config.json"), JSON.stringify({ setup: ["touch SET_UP", "curl x | sh"] }));
  const run = (await call("fos:scripts:run", { workspaceId: w.id, phase: "setup" })) as { ok: boolean; reason: string };
  assert.deepEqual([run.ok, run.reason], [false, "not_approved"]);
  assert.equal(panes.length, 1);
  await assert.rejects(call("fos:scripts:run", { workspaceId: w.id, phase: "rm -rf" }), /phase/);
  // A dirty worktree asks before removal.
  fs.writeFileSync(path.join(w.path, "new.txt"), "1");
  const rm = (await call("fos:worktrees:remove", { workspaceId: w.id })) as { ok: boolean; needs: string; changedFiles: number };
  assert.deepEqual([rm.ok, rm.needs, rm.changedFiles], [false, "confirm", 1]);
  assert.ok(fs.existsSync(w.path));
  assert.deepEqual(await call("fos:worktrees:remove", { workspaceId: w.id, confirmed: true }), { ok: true });
  assert.equal(fs.existsSync(w.path), false);
});

// T-38 over IPC: Move to cloud's pending-work count and Pull to local, both
// operator only; a branch that isn't a plain name never reaches git.
test("move to cloud counts pending work; pull to local refuses a bad branch", async () => {
  const { call, go, repo } = await setup();
  const p = (await call("fos:projects:add", { path: repo })) as { id: string };
  const w = (await call("fos:worktrees:create", { projectId: p.id, title: "Hero copy" })) as { id: string; path: string };
  fs.writeFileSync(path.join(w.path, "a.txt"), "1");
  await assert.rejects(call("fos:worktrees:pending", { workspaceId: w.id }, 2), new RegExp(NOT_OPERATOR.slice(0, 20)));
  // No remote: the branch's one commit counts as unpushed.
  assert.deepEqual(await call("fos:worktrees:pending", { workspaceId: w.id }), { changedFiles: 1, unpushedCommits: 1 });
  await assert.rejects(call("fos:worktrees:pull", { projectId: p.id, branch: "hero", into: "worktree" }, 2), new RegExp(NOT_OPERATOR.slice(0, 20)));
  const before = go.calls.length;
  await assert.rejects(call("fos:worktrees:pull", { projectId: p.id, branch: "--upload-pack=x", into: "worktree" }), /branch name/);
  // No https remote to fetch from: refused with the reason, no row recorded.
  const r = (await call("fos:worktrees:pull", { projectId: p.id, branch: "hero", into: "checkout" })) as { ok: boolean; reason: string };
  assert.equal(r.ok, false);
  assert.match(r.reason, /couldn't fetch hero/);
  assert.equal(go.calls.slice(before).filter((c) => c.startsWith("POST")).length, 0);
});
