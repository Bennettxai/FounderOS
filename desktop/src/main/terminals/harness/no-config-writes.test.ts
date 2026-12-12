// T-33 (S H9): no T path writes a harness's config. Launch, resume, fork and
// status run over a fixture HOME with every harness dot folder, with an fs
// spy on every write call; nothing is written under them, and their tree
// hashes are unchanged afterwards.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { tempRunDir, tsxDaemonBundle } from "../../pty-daemon/testing";
import { buildSessionEnv } from "../env";
import { SEED_PRESETS } from "../presets";
import { StatusClassifier } from "../status/classify";
import { daemonPaths, sha256File, Supervisor } from "../supervisor";
import { planLaunch } from "./launch";
import { forkPlan, resumePlan } from "./resume";
import { fakeHarness, fakePolicy, fixtureHome } from "./testing";

function treeHash(dir: string): string {
  const h = crypto.createHash("sha256");
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      h.update(p);
      if (e.isDirectory()) walk(p);
      else h.update(fs.readFileSync(p));
    }
  };
  walk(dir);
  return h.digest("hex");
}

const WRITES = ["writeFileSync", "appendFileSync", "mkdirSync", "rmSync", "unlinkSync", "renameSync", "copyFileSync", "symlinkSync", "chmodSync", "writeSync", "openSync"] as const;

test("launch, resume, fork and status write nothing under the fixture home's dot folders", async () => {
  const root = tempRunDir();
  const home = fixtureHome(root);
  const dots = [".claude", ".codex", ".config", ".gemini", ".paradev"].map((d) => path.join(home, d));
  const before = dots.map(treeHash);
  const out = path.join(root, "argv.json");
  const bin = fakeHarness(path.join(root, "bin"), out);
  const bundle = tsxDaemonBundle(root);
  const sup = new Supervisor({
    paths: daemonPaths(path.join(root, "run", "pty.sock")),
    bundle: () => bundle,
    node: () => process.execPath,
    expectedSha256: sha256File(bundle),
    packaged: false,
    parentEnv: { PATH: "/usr/bin:/bin", HOME: home },
    shell: () => "/bin/sh",
  });
  const written: string[] = [];
  const orig = new Map<string, unknown>();
  for (const k of WRITES) {
    const f = (fs as unknown as Record<string, (...a: unknown[]) => unknown>)[k]!;
    orig.set(k, f);
    (fs as unknown as Record<string, unknown>)[k] = (...a: unknown[]) => {
      const target = typeof a[0] === "string" ? a[0] : "";
      // openSync counts only when it opens for writing.
      if (k !== "openSync" || (typeof a[1] === "string" ? /[wa+]/.test(a[1]) : typeof a[1] === "number" && (a[1] & (fs.constants.O_WRONLY | fs.constants.O_RDWR)) !== 0)) written.push(target);
      return f.apply(fs, a);
    };
  }
  try {
    const client = await sup.ensure(async () => true);
    const claude = { ...SEED_PRESETS[0]!, command: bin };
    const policy = fakePolicy();
    const deps = { operator: true, env: {}, policy, loginShell: "/bin/zsh", cwd: root, newUuid: () => crypto.randomUUID() };
    const launched = await planLaunch({ workspaceId: "w", presetId: "claude", prompt: "hi" }, claude, deps);
    assert.ok(launched.ok);
    const r = resumePlan(claude, launched.plan.harnessSessionId);
    const f = forkPlan(claude, launched.plan.harnessSessionId);
    assert.ok(r.ok && f.ok);
    const env = buildSessionEnv({ parent: { HOME: home, PATH: "/usr/bin:/bin" }, shell: "/bin/sh" });
    let i = 0;
    for (const argvTail of [null, r.args, f.args]) {
      const plan = argvTail ? await planLaunch({ workspaceId: "w", presetId: "claude" }, claude, deps, { args: argvTail }) : launched;
      assert.ok(plan.ok);
      const id = `cfg-${i++}`;
      const status = new StatusClassifier({ harness: path.basename(bin) });
      client.onOutput((e) => e.id === id && status.output(e.data, Date.now()));
      await client.open(id, { shell: plan.plan.shell, argv: plan.plan.argv, cwd: root, env, cols: 80, rows: 24 });
      await client.subscribe(id);
      const end = Date.now() + 10_000;
      while (!fs.existsSync(out) && Date.now() < end) await new Promise((res) => setTimeout(res, 50));
      fs.rmSync(out, { force: true });
      await client.close(id).catch(() => {});
    }
  } finally {
    for (const k of WRITES) (fs as unknown as Record<string, unknown>)[k] = orig.get(k);
    await sup.quitCompletely();
  }
  assert.deepEqual(written.filter((w) => dots.some((d) => w.startsWith(d))), []);
  assert.deepEqual(dots.map(treeHash), before);
});
