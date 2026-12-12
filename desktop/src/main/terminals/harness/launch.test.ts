// T-31 and T-35: the harness launch in S's H4 form, run for real on the
// daemon with a fake harness under a fixture HOME.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { tempRunDir, tsxDaemonBundle } from "../../pty-daemon/testing";
import type { DaemonClient } from "../client";
import { buildSessionEnv } from "../env";
import { SEED_PRESETS, type Preset } from "../presets";
import { daemonPaths, sha256File, Supervisor } from "../supervisor";
import { GUEST_REFUSED, H4_NAME, H4_SCRIPT, harnessesEnabled, planLaunch, type PlanDeps } from "./launch";
import { POLICY_MISSING } from "./policy";
import { fakeHarness, fakePolicy, fixtureHome, HOSTILE_PROMPTS } from "./testing";

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

function preset(bin: string, over: Partial<Preset> = {}): Preset {
  return { id: "fake", label: "Fake harness", command: bin, args: ["--model", "x"], prompt_transport: "argument", prompt_args: ["--"], ...over };
}

async function daemon() {
  const dir = tempRunDir();
  const bundle = tsxDaemonBundle(dir);
  const sup = new Supervisor({
    paths: daemonPaths(path.join(dir, "run", "pty.sock")),
    bundle: () => bundle,
    node: () => process.execPath,
    expectedSha256: sha256File(bundle),
    packaged: false,
    parentEnv: { PATH: "/usr/bin:/bin", HOME: dir },
    shell: () => "/bin/sh",
  });
  const client = await sup.ensure(async () => true);
  return { dir, sup, client };
}

async function runPlan(client: DaemonClient, id: string, shell: string, argv: string[], cwd: string, home: string) {
  let out = "";
  client.onOutput((e) => {
    if (e.id === id) out += e.data.toString("utf8");
  });
  const env = buildSessionEnv({ parent: { HOME: home, USER: "fixture", PATH: "/usr/bin:/bin" }, shell: "/bin/sh" });
  await client.open(id, { shell, argv, cwd, env, cols: 120, rows: 40 });
  await client.subscribe(id);
  return { text: () => out };
}

async function until(f: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  return f();
}

test("hostile prompts reach argv exactly", async () => {
  const { dir, sup, client } = await daemon();
  const home = fixtureHome(dir);
  const work = path.join(dir, "work");
  fs.mkdirSync(work);
  try {
    for (const shell of ["/bin/zsh", "/bin/bash", "/bin/sh"]) {
      // The 30 prompts run at once, one session each.
      await Promise.all(
        HOSTILE_PROMPTS.map(async (prompt, i) => {
          const out = path.join(dir, `argv-${path.basename(shell)}-${i}.json`);
          const bin = fakeHarness(path.join(dir, `bin-${path.basename(shell)}-${i}`), out);
          const deps: PlanDeps = { operator: true, env: {}, policy: fakePolicy(), loginShell: shell, cwd: work, newUuid: uuid };
          const r = await planLaunch({ workspaceId: "w", presetId: "fake", prompt }, preset(bin), deps);
          assert.ok(r.ok, r.ok ? "" : r.reason);
          // The program is S's H4 form, with the constant script.
          assert.equal(r.plan.shell, shell);
          assert.deepEqual(r.plan.argv.slice(0, 5), ["-l", "-c", H4_SCRIPT, H4_NAME, fs.realpathSync(bin)]);
          const id = `h-${path.basename(shell)}-${i}`;
          await runPlan(client, id, r.plan.shell, r.plan.argv, r.plan.cwd, home);
          assert.ok(await until(() => fs.existsSync(out) && fs.statSync(out).size > 0), `${shell} #${i} ran the harness`);
          const argv = JSON.parse(fs.readFileSync(out, "utf8")) as string[];
          const expected = prompt === "" ? ["--model", "x"] : ["--model", "x", "--", prompt];
          assert.deepEqual(argv, expected, `${shell} #${i}`);
          await client.close(id).catch(() => {});
        }),
      );
    }
    // No payload ever ran as shell code.
    for (const d of [dir, work, home]) assert.equal(fs.existsSync(path.join(d, "MARKER")), false, `MARKER in ${d}`);
  } finally {
    await sup.quitCompletely();
  }
});

test("pane falls back to a login shell after exit", async () => {
  const { dir, sup, client } = await daemon();
  const home = fixtureHome(dir);
  try {
    const out = path.join(dir, "argv.json");
    const bin = fakeHarness(dir, out, 3);
    const r = await planLaunch({ workspaceId: "w", presetId: "fake", prompt: "hi" }, preset(bin), {
      operator: true,
      env: {},
      policy: fakePolicy(),
      loginShell: "/bin/zsh",
      cwd: dir,
      newUuid: uuid,
    });
    assert.ok(r.ok);
    const s = await runPlan(client, "fb", r.plan.shell, r.plan.argv, r.plan.cwd, home);
    assert.ok(await until(() => s.text().includes("fake-harness-ran")));
    // The harness exited (code 3); the pane is a shell that answers.
    client.input("fb", "echo fos-after-$((6*7))\r");
    assert.ok(await until(() => s.text().includes("fos-after-42")), "the pane became a login shell");
    const live = (await client.list()).find((x) => x.id === "fb");
    assert.equal(live?.alive, true);
  } finally {
    await sup.quitCompletely();
  }
});

test("stdin transport types the prompt into the harness, not argv", async () => {
  const deps: PlanDeps = { operator: true, env: {}, policy: fakePolicy(), loginShell: "/bin/zsh", cwd: "/", newUuid: uuid };
  const r = await planLaunch({ workspaceId: "w", presetId: "amp", prompt: "do it" }, preset("/bin/cat", { prompt_transport: "stdin" }), deps);
  assert.ok(r.ok);
  assert.ok(!r.plan.argv.includes("do it"));
  assert.equal(r.plan.typeAfterQuiet, "do it\r");
});

test("NUL refused", async () => {
  const deps: PlanDeps = { operator: true, env: {}, policy: fakePolicy(), loginShell: "/bin/zsh", cwd: "/", newUuid: uuid };
  const r = await planLaunch({ workspaceId: "w", presetId: "fake", prompt: "a\0b" }, preset("/bin/echo"), deps);
  assert.equal(r.ok, false);
  assert.equal(r.ok ? "" : r.code, "prompt");
});

test("refuses guest-rooted request", async () => {
  const deps: PlanDeps = { operator: true, env: {}, policy: fakePolicy(), loginShell: "/bin/zsh", cwd: "/", newUuid: uuid };
  for (const initiator of [
    { actor: { kind: "guest" as const } },
    { actor: { kind: "system" as const }, run: { id: "r1", root_actor_kind: "guest" as const } },
    { actor: { kind: "member" as const }, run: { id: "r2", root_actor_kind: "member" as const, carries_guest_text: true } },
  ]) {
    const r = await planLaunch({ workspaceId: "w", presetId: "fake", initiator }, preset("/bin/echo"), deps);
    assert.deepEqual(r.ok ? null : [r.code, r.reason], ["guest", GUEST_REFUSED]);
  }
  const ok = await planLaunch({ workspaceId: "w", presetId: "fake", initiator: { actor: { kind: "member" }, run: { root_actor_kind: "member" } } }, preset("/bin/echo"), deps);
  assert.equal(ok.ok, true);
});

test("launch refused without operator, with FOS_HARNESSES off, without S's policy, or with a bypass flag", async () => {
  const base: PlanDeps = { operator: true, env: {}, policy: fakePolicy(), loginShell: "/bin/zsh", cwd: "/", newUuid: uuid };
  const p = preset("/bin/echo");
  assert.equal(((await planLaunch({ workspaceId: "w", presetId: "x" }, p, { ...base, operator: false })) as { code: string }).code, "off");
  assert.equal(((await planLaunch({ workspaceId: "w", presetId: "x" }, p, { ...base, env: { FOS_HARNESSES: "off" } })) as { code: string }).code, "off");
  const np = await planLaunch({ workspaceId: "w", presetId: "x" }, p, { ...base, policy: null });
  assert.deepEqual(np.ok ? null : [np.code, np.reason], ["policy", POLICY_MISSING]);
  for (const bad of [{ args: ["--fake-loosen"] }, { resume_args: ["x", "--fake-skip-checks=1"] }]) {
    const r = await planLaunch({ workspaceId: "w", presetId: "x" }, preset("/bin/echo", bad), base);
    assert.equal(r.ok ? "" : r.code, "preset");
  }
  // The env value can turn launches off, never on without operator mode.
  assert.equal(harnessesEnabled({ FOS_HARNESSES: "on" }, false), false);
  assert.equal(harnessesEnabled({}, true), true);
  assert.equal(harnessesEnabled({ FOS_HARNESSES: "off" }, true), false);
});

test("a claude-style seed passes its session id at launch", async () => {
  const claude = SEED_PRESETS.find((p) => p.id === "claude")!;
  const deps: PlanDeps = { operator: true, env: {}, policy: fakePolicy({ resolveBinary: () => ({ ok: true, realpath: "/opt/fake/claude" }) }), loginShell: "/bin/zsh", cwd: "/", newUuid: uuid };
  const r = await planLaunch({ workspaceId: "w", presetId: "claude", prompt: "fix it" }, claude, deps);
  assert.ok(r.ok);
  assert.ok(r.plan.harnessSessionId);
  assert.deepEqual(r.plan.argv.slice(5), ["--session-id", r.plan.harnessSessionId, "fix it"]);
});
