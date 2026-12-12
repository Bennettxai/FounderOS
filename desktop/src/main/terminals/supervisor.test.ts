// T-03, T-04, T-08 (idle): the supervisor and the daemon's socket, run
// folder, token and runtime checks, against the real daemon (main.ts through
// tsx, real node-pty) in a temporary run folder. Nothing here touches
// ~/FounderOS.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { encodeFrame } from "../pty-daemon/protocol";
import { IdleTimer, Server } from "../pty-daemon/Server";
import { tempRunDir, tsxDaemonBundle } from "../pty-daemon/testing";
import { DaemonClient } from "./client";
import { daemonPaths, ensureRunDir, sha256File, Supervisor, SupervisorError, type SupervisorOptions } from "./supervisor";

const yes = async () => true;
const no = async () => false;

function setup(over: Partial<SupervisorOptions> = {}) {
  const dir = tempRunDir();
  const run = path.join(dir, "run");
  const paths = daemonPaths(path.join(run, "pty.sock"));
  const bundle = tsxDaemonBundle(dir);
  const spawned: { cmd: string; args: string[]; env: Record<string, string> }[] = [];
  const sup = new Supervisor({
    paths,
    bundle: () => bundle,
    node: () => process.execPath,
    expectedSha256: sha256File(bundle),
    packaged: false,
    parentEnv: { ...process.env, FOS_OPERATOR_SECRET: "op-secret-should-not-pass", HOME: process.env.HOME },
    shell: () => "/bin/sh",
    idleMs: 60_000,
    spawn: (cmd, args, o) => {
      spawned.push({ cmd, args, env: o.env as Record<string, string> });
      return require("node:child_process").spawn(cmd, args, o);
    },
    ...over,
  });
  return { dir, paths, bundle, sup, spawned };
}

async function stop(sup: Supervisor) {
  await sup.quitCompletely();
}

test("not spawned without operator", async () => {
  const { sup, paths, spawned } = setup();
  await assert.rejects(sup.ensure(no), (e: Error) => e instanceof SupervisorError && e.reason === "not_operator");
  assert.equal(spawned.length, 0);
  assert.equal(fs.existsSync(paths.runDir), false, "nothing was even created");
});

test("hash mismatch refuses", async () => {
  const { sup, spawned } = setup({ expectedSha256: "0".repeat(64) });
  await assert.rejects(sup.ensure(yes), (e: Error) => e instanceof SupervisorError && e.reason === "bundle_hash");
  assert.equal(spawned.length, 0);
  // A packaged build with no compiled hash refuses too.
  const p = setup({ expectedSha256: null, packaged: true });
  await assert.rejects(p.sup.ensure(yes), (e: Error) => e instanceof SupervisorError && e.reason === "bundle_hash");
  assert.equal(p.spawned.length, 0);
});

test("run folder 0700", async () => {
  const { sup, paths } = setup();
  try {
    await sup.ensure(yes);
    assert.equal(fs.statSync(paths.runDir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(paths.token).mode & 0o777, 0o600);
    assert.equal(fs.statSync(paths.log).mode & 0o777, 0o600);
  } finally {
    await stop(sup);
  }
  // A wider folder, a symlinked one and another user's are refused.
  const d = tempRunDir();
  const wide = path.join(d, "wide");
  fs.mkdirSync(wide, { mode: 0o755 });
  fs.chmodSync(wide, 0o755);
  assert.throws(() => ensureRunDir(wide), /private to you/);
  const link = path.join(d, "link");
  fs.symlinkSync(wide, link);
  assert.throws(() => ensureRunDir(link), /symlink/);
});

test("socket mode 0600", async () => {
  const { sup, paths } = setup();
  try {
    await sup.ensure(yes);
    const st = fs.lstatSync(paths.socket);
    assert.ok(st.isSocket());
    assert.equal(st.mode & 0o777, 0o600);
  } finally {
    await stop(sup);
  }
});

test("symlinked socket refused", async () => {
  const { sup, paths, spawned } = setup();
  fs.mkdirSync(paths.runDir, { mode: 0o700, recursive: true });
  fs.chmodSync(paths.runDir, 0o700);
  const elsewhere = path.join(tempRunDir(), "real.sock");
  const srv = net.createServer().listen(elsewhere);
  await new Promise((r) => srv.once("listening", r));
  fs.symlinkSync(elsewhere, paths.socket);
  try {
    await assert.rejects(sup.ensure(yes), (e: Error) => e instanceof SupervisorError && e.reason === "socket");
    assert.equal(spawned.length, 0);
  } finally {
    srv.close();
  }
});

test("stale socket replaced", async () => {
  const { sup, paths, spawned } = setup();
  fs.mkdirSync(paths.runDir, { mode: 0o700, recursive: true });
  fs.chmodSync(paths.runDir, 0o700);
  // Something listens on the path but never answers a hello.
  const mute = net.createServer(() => {}).listen(paths.socket);
  await new Promise((r) => mute.once("listening", r));
  mute.close(); // a dead socket file stays behind
  const t0 = Date.now();
  try {
    const c = await sup.ensure(yes);
    assert.ok(c.connected);
    assert.equal(spawned.length, 1);
    assert.ok(Date.now() - t0 < 12_000);
  } finally {
    await stop(sup);
  }
});

test("wrong or missing token closed with no reply", async () => {
  const { sup, paths } = setup();
  try {
    await sup.ensure(yes);
    for (const hello of [
      { type: "hello", protocols: [3] },
      { type: "hello", protocols: [3], token: crypto.randomBytes(32).toString("hex") },
    ]) {
      const got = await new Promise<{ bytes: number; closed: boolean }>((resolve) => {
        const s = net.createConnection(paths.socket);
        let bytes = 0;
        s.on("data", (b) => (bytes += b.length));
        s.on("close", () => resolve({ bytes, closed: true }));
        s.on("connect", () => s.write(encodeFrame(hello)));
        setTimeout(() => resolve({ bytes, closed: false }), 2000).unref();
      });
      assert.deepEqual(got, { bytes: 0, closed: true });
    }
    // The right token gets an ack.
    const ok = new DaemonClient({ socketPath: paths.socket, token: Buffer.from(fs.readFileSync(paths.token, "utf8"), "hex") });
    assert.equal((await ok.connect()).ok, true);
    ok.end();
  } finally {
    await stop(sup);
  }
});

test("token absent from child env", async () => {
  const { sup, paths, spawned } = setup();
  try {
    const c = await sup.ensure(yes);
    const token = fs.readFileSync(paths.token, "utf8").trim();
    // The daemon's own env: the allowlist, no token, no operator secret.
    const denv = spawned[0]!.env;
    assert.ok(!JSON.stringify(denv).includes(token));
    assert.equal(denv.FOS_OPERATOR_SECRET, undefined);
    // A session's env, as its shell sees it.
    let out = "";
    c.onOutput((e) => (out += e.data.toString("utf8")));
    await c.open("envdump", { shell: "/usr/bin/env", argv: [], cwd: paths.runDir, env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "/" }, cols: 200, rows: 50 });
    await c.subscribe("envdump");
    const until = Date.now() + 5000;
    while (!out.includes("PATH=") && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    assert.ok(out.includes("PATH="), "the child printed its env");
    assert.ok(!out.includes(token), "the token is not in the child's env");
    assert.ok(!out.includes(token.slice(0, 16)));
  } finally {
    await stop(sup);
  }
});

test("quit completely ends the daemon and its sessions", async () => {
  const { sup, paths } = setup();
  const c = await sup.ensure(yes);
  const { pid } = await c.open("q", { shell: "/bin/sh", argv: [], cwd: paths.runDir, env: { PATH: "/usr/bin:/bin" }, cols: 80, rows: 24 });
  await sup.quitCompletely();
  assert.equal(fs.existsSync(paths.socket), false);
  await new Promise((r) => setTimeout(r, 300));
  assert.throws(() => process.kill(pid, 0), "the shell is gone");
});

test("idle daemon exits after 10 minutes", async () => {
  // Fake clock: the daemon's idle timer, armed with no sessions, fires at
  // exactly 10 minutes, and an open in between disarms it.
  type T = { fn: () => void; at: number; unref?: () => void };
  const timers: T[] = [];
  let now = 0;
  const setTimer = (fn: () => void, ms: number): T => {
    const t: T = { fn, at: now + ms };
    timers.push(t);
    return t;
  };
  const clearTimer = (t: unknown) => {
    const i = timers.indexOf(t as never);
    if (i >= 0) timers.splice(i, 1);
  };
  const advance = (ms: number) => {
    now += ms;
    for (const t of [...timers]) if (t.at <= now) {
      clearTimer(t);
      t.fn();
    }
  };
  let fired = 0;
  const idle = new IdleTimer(10 * 60 * 1000, () => fired++, setTimer, clearTimer);
  idle.update(0);
  advance(9 * 60 * 1000 + 59_000);
  assert.equal(fired, 0);
  idle.update(1); // a session opened
  advance(60 * 60 * 1000);
  assert.equal(fired, 0);
  idle.update(0); // it ended
  advance(10 * 60 * 1000 - 1);
  assert.equal(fired, 0);
  advance(1);
  assert.equal(fired, 1);
  // The Server arms it with the same clock: no session, ten minutes, onIdle.
  const dir = tempRunDir();
  const tokenFile = path.join(dir, "t");
  fs.writeFileSync(tokenFile, "00".repeat(32), { mode: 0o600 });
  let idled = 0;
  const server = new Server({
    socketPath: path.join(dir, "s.sock"),
    daemonVersion: "x",
    token: Buffer.alloc(32),
    tokenFile,
    onIdle: () => idled++,
    setTimer,
    clearTimer,
  });
  server.armIdle();
  advance(10 * 60 * 1000);
  assert.equal(idled, 1);
});
