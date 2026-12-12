// S's checks wired into T (2.2 P2 finisher, task 1): S's dash rule
// (checkPromptArg) in planLaunch; S's checkShellCwd on fos:term:open; the
// launch and refusal events and this Mac's binary pins through
// HarnessAudit (Go's security.HarnessEvent, DecidePin and
// ConfirmHarnessPin behind setup.ts's local harness routes).

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createTrustedIpc, type SenderEventLike } from "../../ipc/sender";
import type { TerminalEngine } from "../engine";
import { registerTermIpc } from "../ipc";
import { SEED_PRESETS, type Preset } from "../presets";
import { planLaunch, refusalReason } from "./launch";
import { createHarnessLauncher, NEEDS_OWNER_PIN } from "./launcher";
import type { BinaryResolution, HarnessAudit, HarnessAuditEvent, HarnessPolicy } from "./policy";
import { fakePolicy } from "./testing";

const WEB = "http://127.0.0.1:5300";
const SID = "00000000-0000-4000-8000-000000000001";
const WS = "0190f2a4-0000-7000-8000-0000000000aa";

const base = { operator: true, env: {}, loginShell: "/bin/zsh", cwd: os.tmpdir(), newUuid: () => "0190f2a4-1111-7000-8000-000000000002" };
const preset = (over: Partial<Preset> = {}): Preset => ({ id: "fake", label: "Fake", command: "/bin/echo", args: [], prompt_transport: "argument", prompt_args: [], ...over });

test("a dash-led prompt is refused unless the preset's prompt args end with --", async () => {
  for (const prompt of ["-x", "--fake-flag", "-c touch MARKER"]) {
    const r = await planLaunch({ workspaceId: "w", presetId: "fake", prompt }, preset(), { ...base, policy: fakePolicy() });
    assert.equal(r.ok, false);
    assert.equal(r.ok ? "" : r.code, "prompt");
    // Behind an option that takes a value, still refused.
    const v = await planLaunch({ workspaceId: "w", presetId: "fake", prompt }, preset({ prompt_args: ["--prompt"] }), { ...base, policy: fakePolicy() });
    assert.equal(v.ok ? "" : v.code, "prompt");
    // After "--" it is plain text, passed as one argument.
    const ok = await planLaunch({ workspaceId: "w", presetId: "fake", prompt }, preset({ prompt_args: ["--"] }), { ...base, policy: fakePolicy() });
    assert.ok(ok.ok);
    assert.deepEqual(ok.ok ? ok.plan.argv.slice(-2) : [], ["--", prompt]);
  }
  // A word-led prompt and the stdin transport are untouched.
  assert.ok((await planLaunch({ workspaceId: "w", presetId: "fake", prompt: "fix -x" }, preset(), { ...base, policy: fakePolicy() })).ok);
  assert.ok((await planLaunch({ workspaceId: "w", presetId: "fake", prompt: "-x" }, preset({ prompt_transport: "stdin" }), { ...base, policy: fakePolicy() })).ok);
  // Every seed whose prompt args don't end with "--" refuses one; the others take it.
  for (const s of SEED_PRESETS) {
    const p = { ...s, command: "/bin/echo" };
    const r = await planLaunch({ workspaceId: "w", presetId: s.id, prompt: "-x" }, p, { ...base, policy: fakePolicy() });
    const takes = s.prompt_transport !== "argument" || (s.prompt_args ?? []).at(-1) === "--";
    assert.equal(r.ok, takes, s.id);
  }
});

test("the refusal reason names a bypass preset and an unconfirmed binary", async () => {
  const bypass = await planLaunch({ workspaceId: "w", presetId: "fake" }, preset({ args: ["--fake-loosen"] }), { ...base, policy: fakePolicy() });
  assert.ok(!bypass.ok);
  assert.equal(refusalReason(bypass as never), "bypass_flag");
  const changed: BinaryResolution = { ok: false, reason: "changed", needsConfirm: true, realpath: "/opt/new/echo" };
  const nc = await planLaunch({ workspaceId: "w", presetId: "fake" }, preset(), { ...base, policy: fakePolicy({ resolveBinary: () => changed }) });
  assert.ok(!nc.ok);
  assert.equal(refusalReason(nc as never), "needs_confirm");
  assert.equal((nc as { needsConfirm?: string }).needsConfirm, "/opt/new/echo");
});

function harness(o: { home: string; policy: () => HarnessPolicy; pinned?: Set<string> }) {
  const handlers = new Map<string, (e: SenderEventLike, ...a: unknown[]) => unknown>();
  const ipc = { handle: (c: string, l: (e: SenderEventLike, ...a: unknown[]) => unknown) => void handlers.set(c, l), on: () => undefined };
  const opened: unknown[] = [];
  const engine = new Proxy(
    {},
    {
      get: (_t, k) => {
        if (k === "onStatus" || k === "onNotice") return () => () => undefined;
        if (k === "open") return async (x: unknown) => (opened.push(x), { sessionId: SID, pid: 1 });
        return () => undefined;
      },
    },
  ) as unknown as TerminalEngine;
  const events: { workspace: string; e: HarnessAuditEvent }[] = [];
  const confirms: { workspace: string; presetId: string; realpath: string }[] = [];
  const pinned = o.pinned ?? new Set<string>();
  const audit: HarnessAudit = {
    record: (workspace, e) => void events.push({ workspace, e }),
    confirmPin: async (workspace, presetId, realpath) => {
      confirms.push({ workspace, presetId, realpath });
      pinned.add("/bin/echo");
    },
    pinned: (c) => pinned.has(c),
  };
  registerTermIpc(createTrustedIpc(ipc, () => WEB), {
    engine,
    isOperator: async () => true,
    home: () => o.home,
    defaultCwd: async () => o.home,
    loginShell: () => "/bin/zsh",
    env: {},
    policy: o.policy,
    audit: () => audit,
    presets: () => [preset({ id: "echo", label: "Echo", prompt_args: ["--"] })],
    newUuid: () => "0190f2a4-1111-7000-8000-000000000002",
  });
  const w = { id: 1, mainFrame: { url: WEB }, send: () => undefined, isDestroyed: () => false, on: () => undefined };
  const ev = { senderFrame: w.mainFrame, sender: w } as unknown as SenderEventLike;
  return { call: (ch: string, raw: unknown) => handlers.get(ch)!(ev, raw), events, confirms, opened };
}

function fixtureHome(): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fos-swire-")));
  for (const d of [".ssh", "Library/Keychains", "FounderOS/run", "code/app"]) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.symlinkSync(path.join(root, ".ssh"), path.join(root, "code", "ssh-link"));
  return root;
}

test("fos:term:open applies S's checkShellCwd: never ~/.ssh, ~/Library or ~/FounderOS/run, by realpath", async () => {
  const home = fixtureHome();
  const h = harness({ home, policy: () => fakePolicy() });
  for (const bad of [".ssh", "Library/Keychains", "FounderOS/run", "code/ssh-link"]) {
    await assert.rejects(async () => h.call("fos:term:open", { cols: 80, rows: 24, workspace: WS, cwd: path.join(home, bad) }), /never start in/, bad);
  }
  assert.equal(h.opened.length, 0);
  await h.call("fos:term:open", { cols: 80, rows: 24, workspace: WS, cwd: path.join(home, "code", "app") });
  assert.equal((h.opened[0] as { cwd: string }).cwd, path.join(home, "code", "app"));
});

test("a launch writes one launch event and pins its binary on first use; a refusal writes a refusal event", async () => {
  const home = fixtureHome();
  const h = harness({ home, policy: () => fakePolicy({ checkCwd: (c) => ({ ok: true, realpath: c }) }) });
  const raw = { presetId: "echo", prompt: "fix the build", workspace: WS, workspaceId: SID, cwd: path.join(home, "code", "app") };
  await h.call("fos:term:launch", raw);
  assert.equal(h.events.length, 1);
  const e = h.events[0]!;
  assert.equal(e.workspace, WS);
  assert.deepEqual(e.e, { refused: false, binaryRealpath: fs.realpathSync("/bin/echo"), presetId: "echo", initiator: "owner", termWorkspaceId: SID });
  assert.ok(!JSON.stringify(h.events).includes("fix the build"), "the prompt reached the event");
  assert.deepEqual(h.confirms, [{ workspace: WS, presetId: "echo", realpath: fs.realpathSync("/bin/echo") }]);
  // A second launch: the pin is known, nothing confirmed again.
  await h.call("fos:term:launch", raw);
  assert.equal(h.confirms.length, 1);
  assert.equal(h.events.length, 2);
});

test("a refused launch records its reason and no prompt", async () => {
  const home = fixtureHome();
  const h = harness({ home, policy: () => fakePolicy({ checkCwd: () => ({ ok: false, reason: "not a workspace" }) }) });
  await assert.rejects(async () => h.call("fos:term:launch", { presetId: "echo", prompt: "secret words", workspace: WS, cwd: path.join(home, "code", "app") }), /not a workspace/);
  assert.equal(h.opened.length, 0);
  assert.deepEqual(h.events.map((x) => x.e), [{ refused: true, reason: "cwd", presetId: "echo", initiator: "owner" }]);
  assert.ok(!JSON.stringify(h.events).includes("secret words"));
});

test("a changed binary launches only after the owner confirms the exact realpath it now resolves to", async () => {
  const home = fixtureHome();
  let pin = "/opt/old/echo";
  const policy = () =>
    fakePolicy({
      checkCwd: (c) => ({ ok: true, realpath: c }),
      resolveBinary: () => (pin === "/bin/echo" ? { ok: true, realpath: "/bin/echo" } : { ok: false, reason: "echo now resolves to a different file.", needsConfirm: true, realpath: "/bin/echo" }),
    });
  const h = harness({ home, policy, pinned: new Set(["/bin/echo"]) });
  const raw = { presetId: "echo", workspace: WS, cwd: path.join(home, "code", "app") };
  // The page gets the new realpath to show, not an error.
  assert.deepEqual(await h.call("fos:term:launch", raw), { needsConfirm: "/bin/echo", reason: "echo now resolves to a different file." });
  // Confirming another path changes nothing.
  assert.deepEqual(await h.call("fos:term:launch", { ...raw, confirmBinary: "/tmp/other" }), { needsConfirm: "/bin/echo", reason: "echo now resolves to a different file." });
  assert.equal(h.opened.length, 0);
  assert.equal(h.confirms.length, 0);
  assert.deepEqual(
    h.events.map((x) => x.e.reason),
    ["needs_confirm", "needs_confirm"],
  );
  // The exact realpath: Go confirms it (DecidePin, ConfirmHarnessPin), then the launch runs.
  const before = h.confirms.length;
  const orig = h.confirms.push.bind(h.confirms);
  h.confirms.push = (...x) => ((pin = "/bin/echo"), orig(...x));
  await h.call("fos:term:launch", { ...raw, confirmBinary: "/bin/echo" });
  assert.equal(h.confirms.length, before + 1);
  assert.equal(h.opened.length, 1);
  assert.equal(h.events.at(-1)!.e.refused, false);
});

test("the bridge launcher: a dispatch runs only a binary the owner already pinned on this Mac, and every outcome is recorded", async () => {
  const opened: unknown[] = [];
  const engine = {
    onStatus: () => () => undefined,
    onExit: () => () => undefined,
    open: async (x: unknown) => (opened.push(x), { sessionId: "s1", pid: 1 }),
  } as unknown as TerminalEngine;
  const claude = { ...SEED_PRESETS[0]!, id: "0190f2a4-0000-7000-8000-000000000001" };
  const events: HarnessAuditEvent[] = [];
  const pinned = new Set<string>();
  const l = createHarnessLauncher({
    engine,
    policy: () => fakePolicy({ resolveBinary: () => ({ ok: true, realpath: "/opt/fake/claude", sha256: "ab".repeat(32) }), checkCwd: (c) => ({ ok: true, realpath: c }) }),
    env: {},
    loginShell: () => "/bin/zsh",
    newUuid: () => "0190f2a4-1111-7000-8000-000000000002",
    workspace: async () => ({ cwd: "/Users/x/code/app", vars: { rootPath: "/Users/x/code/app", name: "app", path: "/Users/x/code/app" } }),
    preset: async () => claude,
    audit: () => ({ record: (_w, e) => void events.push(e), confirmPin: async () => undefined, pinned: (c) => pinned.has(c) }),
  });
  const tw = "0190f2a4-2222-7000-8000-000000000003";
  await assert.rejects(l.launch("w1", { term_workspace_id: tw, preset_id: claude.id, prompt: "hi", initiator: { kind: "dispatch", run_id: "r1" } }), new RegExp(NEEDS_OWNER_PIN.slice(0, 20)));
  assert.equal(opened.length, 0);
  pinned.add("claude");
  await l.launch("w1", { term_workspace_id: tw, preset_id: claude.id, prompt: "hi", initiator: { kind: "dispatch", run_id: "r1" } });
  await assert.rejects(l.launch("w1", { term_workspace_id: tw, preset_id: claude.id, initiator: { kind: "guest" } }));
  assert.deepEqual(events, [
    { refused: true, reason: "needs_confirm", presetId: claude.id, initiator: "dispatch", termWorkspaceId: tw },
    { refused: false, binaryRealpath: "/opt/fake/claude", binarySha256: "ab".repeat(32), presetId: claude.id, initiator: "dispatch", termWorkspaceId: tw },
    { refused: true, reason: "guest", presetId: claude.id, initiator: "dispatch", termWorkspaceId: tw },
  ]);
});

test("setup.ts feeds S's policy the pins from Go and sends events to Go's local harness route", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "setup.ts"), "utf8");
  assert.match(src, /createHarnessPolicy\(\{[^}]*pinned: \(command\) => pins\.get\(command\)/);
  assert.ok(src.includes('"/api/v1/fos/local/harness/pins"'));
  assert.ok(src.includes('"/api/v1/fos/local/harness/events"'));
  assert.match(src, /audit: \(\) => audit/);
});
