import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createTrustedIpc, REFUSED_SENDER, type DesktopSender, type SenderEventLike } from "../ipc/sender";
import { createPtyCore, type PtySpawner } from "./pty-manager";
import { localPtyEnv, pickLoginShell, registerLocalPty, resolveCwd } from "./local-pty";

// W13-10: This Mac's terminal over fos:local-pty:*. Every refusal happens
// before a PTY exists; the renderer's shell and env never reach node-pty.

const WEB = "http://127.0.0.1:5300";
const DESKTOP = "http://127.0.0.1:5273";

type Handler = (e: SenderEventLike, ...a: unknown[]) => unknown;

interface FakeWc {
  id: number;
  sent: { channel: string; payload: unknown }[];
  listeners: Map<string, ((...a: unknown[]) => void)[]>;
  mainFrame: { url: string };
  send(channel: string, payload: unknown): void;
  isDestroyed(): boolean;
  on(event: string, l: (...a: unknown[]) => void): void;
  emit(event: string, ...a: unknown[]): void;
}

let nextWc = 1;
function wc(url: string): FakeWc {
  const w: FakeWc = {
    id: nextWc++,
    sent: [],
    listeners: new Map(),
    mainFrame: { url },
    send(channel, payload) {
      this.sent.push({ channel, payload });
    },
    isDestroyed: () => false,
    on(event, l) {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), l]);
    },
    emit(event, ...a) {
      for (const l of this.listeners.get(event) ?? []) l(...a);
    },
  };
  return w;
}

function eventFrom(w: FakeWc, opts: { subframe?: boolean } = {}): SenderEventLike {
  return { senderFrame: opts.subframe ? { url: w.mainFrame.url } : w.mainFrame, sender: w as unknown as { mainFrame: unknown } };
}

function setup(opts: { operator?: boolean; desktopWc?: FakeWc; home?: string; demo?: string } = {}) {
  const handlers = new Map<string, Handler>();
  const ipc = { handle: (c: string, l: Handler) => void handlers.set(c, l), on: () => undefined };
  const desktop: DesktopSender = { origin: () => DESKTOP, isDesktopContents: (s) => s === opts.desktopWc };
  const trusted = createTrustedIpc(ipc, () => WEB, desktop);
  const spawns: { shell: string; args: string[]; o: { cwd: string; env: Record<string, string>; cols: number; rows: number } }[] = [];
  const writes: string[] = [];
  const fakeSpawn: PtySpawner = (shell, args, o) => {
    spawns.push({ shell, args, o });
    return { write: (d) => void writes.push(d), resize: () => {}, kill: () => {}, onData: () => {}, onExit: () => {} };
  };
  const core = createPtyCore(() => fakeSpawn);
  const home = opts.home ?? fs.mkdtempSync(path.join(os.tmpdir(), "fos-pty-home-"));
  let operatorCalls = 0;
  const askedFor: (string | null)[] = [];
  registerLocalPty(trusted, {
    core,
    // The server's answer: off in the demo workspace (W12-29).
    isOperator: async (_e, workspace) => {
      operatorCalls++;
      askedFor.push(workspace);
      return opts.operator !== false && (!opts.demo || workspace !== opts.demo);
    },
    home: () => home,
    defaultCwd: async () => home,
    shell: () => "/bin/zsh",
    env: (shell) => ({ SHELL: shell, PATH: "/usr/bin:/bin", TERM: "xterm-256color" }),
  });
  const call = (channel: string, e: SenderEventLike, ...a: unknown[]) => (async () => handlers.get(channel)!(e, ...a))();
  return { call, spawns, writes, home, core, operatorCalls: () => operatorCalls, askedFor };
}

test("refuses webview sender: a <webview> guest, a subframe or another origin never reaches the PTY", async () => {
  const desktopWin = wc(`${DESKTOP}/window`);
  const s = setup({ desktopWc: desktopWin });
  // A webview guest inside the desktop window: its own web contents, even
  // when it shows the desktop origin.
  const guest = wc(`${DESKTOP}/window`);
  const evil = wc("https://evil.example/");
  for (const e of [eventFrom(guest), eventFrom(desktopWin, { subframe: true }), eventFrom(evil), eventFrom(wc(`${WEB}/`), { subframe: true })]) {
    await assert.rejects(s.call("fos:local-pty:create", e, { cols: 80, rows: 24 }), new RegExp(REFUSED_SENDER.replace(/[.]/g, "\\.")));
  }
  assert.equal(s.spawns.length, 0);
  assert.equal(s.operatorCalls(), 0, "the sender check runs before the operator check");
  // The desktop window's own main frame is allowed for fos:local-pty:* ...
  const ok = (await s.call("fos:local-pty:create", eventFrom(desktopWin), { cols: 80, rows: 24 })) as { id: string };
  assert.match(ok.id, /^[0-9a-f-]{36}$/);
  // ... and so is the FounderOS window's.
  await s.call("fos:local-pty:create", eventFrom(wc(`${WEB}/compute/this-mac`)), { cols: 80, rows: 24 });
  assert.equal(s.spawns.length, 2);
});

test("refuses non-operator: no PTY without local operator mode", async () => {
  const s = setup({ operator: false });
  const e = eventFrom(wc(`${WEB}/compute/this-mac`));
  assert.equal(await s.call("fos:local-pty:available", e), false);
  await assert.rejects(s.call("fos:local-pty:create", e, { cols: 80, rows: 24 }), /install operator/);
  assert.equal(s.spawns.length, 0);
});

test("ignores renderer env", async () => {
  const s = setup();
  const e = eventFrom(wc(`${WEB}/`));
  await s.call("fos:local-pty:create", e, { cols: 80, rows: 24, env: { LD_PRELOAD: "/tmp/evil.dylib", PATH: "/tmp/evil" } });
  assert.equal(s.spawns.length, 1);
  assert.equal(s.spawns[0].o.env.LD_PRELOAD, undefined);
  assert.equal(s.spawns[0].o.env.PATH, "/usr/bin:/bin");
  // The real env builder never hands a shell the app's own secrets.
  const saved = { ...process.env };
  process.env.FOS_OPERATOR_SECRET = "x".repeat(40);
  process.env.CANOPY_SHARED_SECRET = "y".repeat(40);
  try {
    const env = localPtyEnv("/bin/zsh");
    assert.equal(env.FOS_OPERATOR_SECRET, undefined);
    assert.equal(env.CANOPY_SHARED_SECRET, undefined);
    assert.equal(env.SHELL, "/bin/zsh");
  } finally {
    process.env = saved;
  }
});

test("ignores renderer shell", async () => {
  const s = setup();
  await s.call("fos:local-pty:create", eventFrom(wc(`${WEB}/`)), { cols: 80, rows: 24, shell: "/usr/bin/python3" });
  assert.equal(s.spawns[0].shell, "/bin/zsh");
  assert.deepEqual(s.spawns[0].args, ["-l"]);
  // The login shell is used only when /etc/shells lists it and it is on the allowlist.
  const etc = "/bin/bash\n/bin/zsh\n/opt/homebrew/bin/fish\n/usr/local/bin/xonsh\n";
  const exists = () => true;
  assert.equal(pickLoginShell({ loginShell: "/bin/bash", etcShells: etc, exists }), "/bin/bash");
  assert.equal(pickLoginShell({ loginShell: "/opt/homebrew/bin/fish", etcShells: etc, exists }), "/opt/homebrew/bin/fish");
  assert.equal(pickLoginShell({ loginShell: "/usr/local/bin/xonsh", etcShells: etc, exists }), "/bin/zsh", "listed but not allowed");
  assert.equal(pickLoginShell({ loginShell: "/tmp/zsh", etcShells: etc, exists }), "/bin/zsh", "allowed name, not listed");
  assert.equal(pickLoginShell({ loginShell: "zsh", etcShells: etc, exists }), "/bin/zsh", "not absolute");
});

test("refuses cwd outside home", async () => {
  const s = setup();
  const e = eventFrom(wc(`${WEB}/`));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "fos-pty-outside-"));
  await assert.rejects(s.call("fos:local-pty:create", e, { cols: 80, rows: 24, cwd: outside }), /inside your home folder/);
  await assert.rejects(s.call("fos:local-pty:create", e, { cols: 80, rows: 24, cwd: path.join(s.home, "..") }), /inside your home folder/);
  // A symlink inside home that points out is resolved and refused.
  fs.symlinkSync(outside, path.join(s.home, "out"));
  await assert.rejects(s.call("fos:local-pty:create", e, { cols: 80, rows: 24, cwd: path.join(s.home, "out") }), /inside your home folder/);
  assert.equal(s.spawns.length, 0);
  fs.mkdirSync(path.join(s.home, "proj"));
  await s.call("fos:local-pty:create", e, { cols: 80, rows: 24, cwd: path.join(s.home, "proj") });
  assert.equal(s.spawns[0].o.cwd, fs.realpathSync(path.join(s.home, "proj")));
  assert.equal(resolveCwd("relative/path", s.home, s.home), null);
});

test("input, resize and kill act only on a PTY the same window made; navigation ends them", async () => {
  const s = setup();
  const a = wc(`${WEB}/`);
  const b = wc(`${WEB}/`);
  const { id } = (await s.call("fos:local-pty:create", eventFrom(a), { cols: 80, rows: 24 })) as { id: string };
  await s.call("fos:local-pty:input", eventFrom(a), { id, data: "echo hi\r" });
  assert.deepEqual(s.writes, ["echo hi\r"]);
  await assert.rejects(s.call("fos:local-pty:input", eventFrom(b), { id, data: "rm -rf ~\r" }), /isn't open in this window/);
  await assert.rejects(s.call("fos:local-pty:kill", eventFrom(b), { id }), /isn't open in this window/);
  assert.deepEqual(s.writes, ["echo hi\r"]);
  // A reload of window a ends its shell.
  a.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  assert.equal(s.core.has(id), false);
  await assert.rejects(s.call("fos:local-pty:input", eventFrom(a), { id, data: "x" }), /isn't open in this window/);
});

test("refuses a demo workspace: the window's workspace goes to the operator check, and demo gets no PTY (W12-29)", async () => {
  const DEMO = "7c0f8a52-3c1e-4b8e-9d39-2a6f0f5b1d11";
  const REAL = "1b2c3d4e-5f60-4718-8a9b-0c1d2e3f4a5b";
  const s = setup({ demo: DEMO });
  const e = eventFrom(wc(`${WEB}/compute/this-mac`));
  assert.equal(await s.call("fos:local-pty:available", e, { workspace: DEMO }), false);
  await assert.rejects(s.call("fos:local-pty:create", e, { cols: 80, rows: 24, workspace: DEMO }), /install operator/);
  assert.equal(s.spawns.length, 0, "no PTY in the demo workspace");
  // The real workspace opens one; a name that isn't a workspace id is dropped, never forwarded.
  await s.call("fos:local-pty:create", e, { cols: 80, rows: 24, workspace: REAL });
  await s.call("fos:local-pty:create", e, { cols: 80, rows: 24, workspace: "../x" });
  assert.equal(s.spawns.length, 2);
  assert.deepEqual(s.askedFor, [DEMO, DEMO, REAL, null]);
});
