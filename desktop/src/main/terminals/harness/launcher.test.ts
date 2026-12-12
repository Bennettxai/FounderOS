// The window-less launcher behind the HarnessBridge (T-54, CR68): the same
// checks as a page launch, a guest-rooted request refused, state from the
// engine, prompt and stop only for its own sessions.

import assert from "node:assert/strict";
import test from "node:test";
import type { TerminalEngine } from "../engine";
import { SEED_PRESETS } from "../presets";
import { createHarnessLauncher, initiatorOf } from "./launcher";
import { GUEST_REFUSED } from "./launch";
import { fakePolicy } from "./testing";

function fakeEngine() {
  const status = new Set<(e: { sessionId: string; status: string; at: number }) => void>();
  const exits = new Set<(e: { sessionId: string; code: number | null; reason: string }) => void>();
  const calls: { fn: string; args: unknown[] }[] = [];
  const engine = {
    onStatus: (cb: never) => (status.add(cb), () => status.delete(cb)),
    onExit: (cb: never) => (exits.add(cb), () => exits.delete(cb)),
    open: async (o: unknown) => (calls.push({ fn: "open", args: [o] }), { sessionId: "s1", pid: 1 }),
    input: (id: string, d: string) => void calls.push({ fn: "input", args: [id, d] }),
    kill: async (id: string) => void calls.push({ fn: "kill", args: [id] }),
  } as unknown as TerminalEngine;
  return { engine, calls, status: (s: string) => status.forEach((l) => l({ sessionId: "s1", status: s, at: 0 })), exit: (c: number) => exits.forEach((l) => l({ sessionId: "s1", code: c, reason: "exit" })) };
}

const claude = { ...SEED_PRESETS[0]!, id: "0190f2a4-0000-7000-8000-000000000001" };
const deps = (engine: TerminalEngine) => ({
  engine,
  policy: () => fakePolicy({ resolveBinary: () => ({ ok: true as const, realpath: "/opt/fake/claude" }), checkCwd: (cwd: string) => ({ ok: true as const, realpath: cwd }) }),
  env: {},
  loginShell: () => "/bin/zsh",
  newUuid: () => "0190f2a4-1111-7000-8000-000000000002",
  workspace: async () => ({ cwd: "/Users/x/code/app", vars: { rootPath: "/Users/x/code/app", name: "app", path: "/Users/x/code/app" } }),
  preset: async (_w: string, id: string) => (id === claude.id ? claude : null),
});

test("launch runs the H4 form on the engine and reports started, waiting and exited", async () => {
  const f = fakeEngine();
  const l = createHarnessLauncher(deps(f.engine));
  const states: string[] = [];
  l.onState((e) => states.push(e.state));
  const r = await l.launch("w1", { term_workspace_id: "tw", preset_id: claude.id, prompt: "fix it", initiator: { kind: "owner" } });
  assert.equal(r.sessionId, "s1");
  const o = f.calls[0]!.args[0] as { shell: string; argv: string[]; harness: string; harnessSessionId: string };
  assert.equal(o.shell, "/bin/zsh");
  assert.deepEqual(o.argv.slice(0, 4), ["-l", "-c", '"$@"; exec "$SHELL" -l', "fos-harness"]);
  assert.equal(o.harness, "claude");
  assert.ok(o.argv.includes("fix it"));
  f.status("working");
  f.status("needs_attention");
  f.exit(0);
  assert.deepEqual(states, ["started", "waiting", "exited"]);
});

test("refuses guest-rooted request", async () => {
  const f = fakeEngine();
  const l = createHarnessLauncher(deps(f.engine));
  for (const initiator of [{ kind: "guest" }, { kind: "dispatch", run_id: "r1", guest_text: true }]) {
    await assert.rejects(l.launch("w1", { term_workspace_id: "tw", preset_id: claude.id, initiator }), new RegExp(GUEST_REFUSED.slice(0, 20)));
  }
  assert.deepEqual(f.calls, []);
  assert.deepEqual(initiatorOf({ kind: "dispatch", run_id: "r", guest_text: false }), { actor: { kind: "system" }, run: { id: "r", carries_guest_text: false } });
});

test("prompt and stop only for its own sessions in that workspace", async () => {
  const f = fakeEngine();
  const l = createHarnessLauncher(deps(f.engine));
  await assert.rejects(l.prompt("w1", "s1", "hi"), /wasn't started through the bridge/);
  await l.launch("w1", { term_workspace_id: "tw", preset_id: claude.id, initiator: { kind: "owner" } });
  await assert.rejects(l.stop("w2", "s1"), /wasn't started/);
  await l.prompt("w1", "s1", "continue");
  await l.stop("w1", "s1");
  assert.deepEqual(f.calls.slice(1).map((c) => [c.fn, ...c.args]), [
    ["input", "s1", "continue\r"],
    ["kill", "s1"],
  ]);
  await assert.rejects(l.launch("w1", { term_workspace_id: "tw", preset_id: "missing", initiator: { kind: "owner" } }), /preset doesn't exist/);
});
