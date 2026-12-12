// T-32: resume and fork fill {sessionId}; without an id, Resume runs the
// "latest in this folder" args and says so; no harness file is ever read.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { tempRunDir } from "../../pty-daemon/testing";
import { SEED_PRESETS, type Preset } from "../presets";
import { planLaunch } from "./launch";
import { forkPlan, resumePlan } from "./resume";
import { fakePolicy, fixtureHome } from "./testing";

const ID = "0190f2a4-1111-7aaa-8bbb-cccccccccccc";
const claude = SEED_PRESETS.find((p) => p.id === "claude")!;
const codex = SEED_PRESETS.find((p) => p.id === "codex")!;
const omp = SEED_PRESETS.find((p) => p.id === "omp")!;

test("resume fills the id", () => {
  const r = resumePlan(claude, ID);
  assert.ok(r.ok);
  assert.deepEqual(r.args, ["--resume", ID]);
  assert.equal(r.mode, "id");
  // Guarded default args stay in front (codex's sandbox and approvals).
  const c = resumePlan(codex, ID);
  assert.ok(c.ok);
  assert.deepEqual(c.args.slice(-2), ["resume", ID]);
  assert.deepEqual(c.args.slice(0, codex.args.length), codex.args);
});

test("fork fills the id", () => {
  const f = forkPlan(claude, ID);
  assert.ok(f.ok);
  assert.deepEqual(f.args, ["--resume", ID, "--fork-session"]);
  assert.equal(forkPlan(claude, null).ok, false);
  assert.equal(forkPlan(omp, ID).ok, false, "a preset with no fork args has no fork");
});

test("fallback labelled", () => {
  const r = resumePlan(claude, null);
  assert.ok(r.ok);
  assert.equal(r.mode, "latest");
  assert.deepEqual(r.args, ["--continue"]);
  assert.match(r.label, /latest in this folder/);
  const none = resumePlan(omp, null);
  assert.equal(none.ok, false);
});

test("reads no harness file", async () => {
  // A fixture HOME whose harness folders hold session files: resume, fork
  // and planning read none of them (an fs spy over the whole run).
  const root = tempRunDir();
  const home = fixtureHome(root);
  fs.mkdirSync(path.join(home, ".claude", "projects", "x"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "projects", "x", `${ID}.jsonl`), "{}\n");
  const opened: string[] = [];
  const spied = ["readFileSync", "openSync", "readdirSync", "statSync", "existsSync", "lstatSync"] as const;
  const orig = new Map<string, unknown>();
  for (const k of spied) {
    const f = (fs as unknown as Record<string, (...a: unknown[]) => unknown>)[k]!;
    orig.set(k, f);
    (fs as unknown as Record<string, unknown>)[k] = (...a: unknown[]) => {
      opened.push(String(a[0]));
      return f.apply(fs, a);
    };
  }
  try {
    const p: Preset = { ...claude };
    resumePlan(p, ID);
    resumePlan(p, null);
    forkPlan(p, ID);
    await planLaunch({ workspaceId: "w", presetId: "claude" }, p, {
      operator: true,
      env: {},
      policy: fakePolicy({ resolveBinary: () => ({ ok: true, realpath: "/opt/fake/claude" }), checkCwd: () => ({ ok: true, realpath: root }) }),
      loginShell: "/bin/zsh",
      cwd: root,
      newUuid: () => ID,
    });
  } finally {
    for (const k of spied) (fs as unknown as Record<string, unknown>)[k] = orig.get(k);
  }
  assert.deepEqual(opened.filter((f) => f.startsWith(home)), []);
});
