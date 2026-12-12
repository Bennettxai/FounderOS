// S-H-15 and S-H-16 (S §6, THREAT-MODEL.md §5 H10, H11): the PTY daemon is
// not a side door, and no PTY byte reaches a log. In the real main process,
// hidden, with the daemon's run folder in a temporary folder.
//
// A run folder owned by another user can't be made without root, so that
// refusal is proved by T's supervisor unit test (ensureRunDir's uid check);
// here the live process is shown refusing a symlinked folder and one that
// isn't private (mode 0755).

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { encodeFrame } from "../../src/main/pty-daemon/protocol/framing";
import { CURRENT_PROTOCOL_VERSION } from "../../src/main/pty-daemon/protocol/version";
import { tempDir } from "./helpers";
import { daemonPids, startS22, stopDaemonAt, term, worktree, type S22App } from "../fixtures/s22/electron";

let a: S22App | null = null;
const extra: string[] = [];
test.afterEach(async () => {
  await a?.close();
  a = null;
  for (const s of extra.splice(0)) stopDaemonAt(s);
});

/** Connects, sends one frame (or none), and reports what came back before the close. */
function probe(socket: string, frame: Buffer | null): Promise<{ closed: boolean; bytes: number }> {
  return new Promise((resolve) => {
    let bytes = 0;
    const c = net.createConnection(socket);
    const done = (closed: boolean) => {
      c.destroy();
      resolve({ closed, bytes });
    };
    const t = setTimeout(() => done(false), 3000);
    c.on("data", (d) => (bytes += d.length));
    c.on("close", () => {
      clearTimeout(t);
      resolve({ closed: true, bytes });
    });
    c.on("error", () => undefined);
    c.on("connect", () => {
      if (frame) c.write(frame);
      else c.write(encodeFrame({ type: "list" }));
    });
  });
}

async function startDaemon(app: S22App): Promise<number> {
  const r = await term<{ sessionId: string }>(app.page, "open", [{ cols: 80, rows: 24, cwd: worktree(app.home, "d") }]);
  expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
  await expect.poll(() => daemonPids(app.socket).length, { timeout: 15_000 }).toBe(1);
  return daemonPids(app.socket)[0]!;
}

test("socket: the run folder is 0700, the socket and token 0600, no TCP, and a client without the right token is closed with no reply", async () => {
  a = await startS22();
  const pid = await startDaemon(a);
  const run = path.dirname(a.socket);
  const mode = (p: string) => fs.statSync(p).mode & 0o777;
  expect(mode(run)).toBe(0o700);
  expect(mode(a.socket)).toBe(0o600);
  expect(fs.statSync(a.socket).isSocket()).toBe(true);
  expect(mode(path.join(run, "pty.token"))).toBe(0o600);
  expect(fs.statSync(run).uid).toBe(process.getuid!());
  // No TCP socket at all (lsof exits 1 when it lists nothing).
  let tcp = "";
  try {
    tcp = execFileSync("lsof", ["-a", "-p", String(pid), "-iTCP", "-n", "-P"], { stdio: ["ignore", "pipe", "ignore"] }).toString();
  } catch {
    tcp = "";
  }
  expect(tcp.trim()).toBe("");
  const token = fs.readFileSync(path.join(run, "pty.token"), "utf8").trim();
  const hello = (tok?: string) => encodeFrame({ type: "hello", protocols: [CURRENT_PROTOCOL_VERSION], ...(tok === undefined ? {} : { token: tok }) });
  for (const [name, frame] of [
    ["no hello", null],
    ["no token", hello()],
    ["wrong token", hello(crypto.randomBytes(32).toString("hex"))],
    ["short token", hello(token.slice(0, 32))],
    ["a token that isn't hex", hello("z".repeat(64))],
  ] as const) {
    const r = await probe(a.socket, frame);
    expect(r, name).toEqual({ closed: true, bytes: 0 });
  }
  // The right token is answered (the probe proves the check, not a dead socket).
  const ok = await probe(a.socket, hello(token));
  expect(ok.bytes).toBeGreaterThan(0);
});

test("a symlinked run folder or one that isn't private stops the daemon", async () => {
  a = await startS22();
  // A symlink to a private folder.
  const real = fs.realpathSync(tempDir("s22-real-run"));
  const link = path.join(fs.realpathSync(tempDir("s22-link")), "run");
  fs.symlinkSync(real, link);
  const wide = path.join(fs.realpathSync(tempDir("s22-wide")), "run");
  fs.mkdirSync(wide, { mode: 0o755 });
  fs.chmodSync(wide, 0o755);
  await a.close();
  a = null;
  for (const dir of [link, wide]) {
    const socket = path.join(dir, "pty.sock");
    extra.push(socket);
    const app = await startS22({ socket });
    try {
      const r = await term(app.page, "open", [{ cols: 80, rows: 24, cwd: worktree(app.home, "x") }]);
      expect(r.ok, dir).toBe(false);
      expect(fs.existsSync(socket)).toBe(false);
      expect(fs.existsSync(path.join(real, "pty.sock"))).toBe(false);
      expect(daemonPids(socket)).toEqual([]);
    } finally {
      await app.close();
    }
  }
});

test("logs: a marker typed in and printed out of a session reaches no daemon, main or server log", async () => {
  a = await startS22();
  const marker = `S22PTYMARK${crypto.randomBytes(6).toString("hex")}`;
  const outMarker = `${marker}OUT`;
  const r = await term<{ sessionId: string }>(a.page, "open", [{ cols: 100, rows: 30, cwd: worktree(a.home, "logs") }]);
  expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
  const id = r.ok ? r.value.sessionId : "";
  // Typed in (input) and printed out (output): the shell echoes the input and prints the output.
  const seen = await a.page.evaluate(
    async ({ id, cmd, want }) => {
      const t = (globalThis as unknown as { fos: { term: { attach(id: string): Promise<{ snapshot: string }>; input(id: string, d: string): Promise<void>; onOutput(cb: (e: { id: string; data: string }) => void): () => void } } }).fos.term;
      let out = "";
      const off = t.onOutput((e) => {
        if (e.id === id) out += e.data;
      });
      out += (await t.attach(id)).snapshot;
      await t.input(id, cmd);
      const end = Date.now() + 10_000;
      while (!out.includes(want) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
      off();
      return out.includes(want);
    },
    { id, cmd: `echo ${marker}; printf '%sOUT\\n' ${marker}\r`, want: outMarker },
  );
  expect(seen).toBe(true);
  await new Promise((x) => setTimeout(x, 500));
  const daemonLog = fs.readFileSync(path.join(path.dirname(a.socket), "pty-daemon.log"), "utf8");
  expect(daemonLog.length).toBeGreaterThan(0);
  expect(daemonLog).not.toContain(marker);
  expect(a.logs.join("")).not.toContain(marker);
  expect(a.stub.log.join("\n")).not.toContain(marker);
  for (const r2 of a.stub.requests) expect(`${r2.path} ${JSON.stringify(r2.headers)} ${r2.body}`).not.toContain(marker);
});
