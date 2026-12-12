// The PTY daemon's supervisor (T-03, T-04, T §3.1, S §6 H10). Electron main
// starts the daemon on first need, and only after the operator check passed
// for the calling window; connects to one that is already running (app
// quit and relaunch, T-06); asks an older one to hand its PTYs to a
// successor from this build's bundle (T-07); and stops it on Quit
// completely (T-08).
//
// - Run folder: the socket's folder (default ~/FounderOS/run), created 0700.
//   A folder that is a symlink, belongs to another uid or is wider than 0700
//   stops the daemon from starting.
// - Socket: 0600. A path that is a symlink, belongs to another uid or isn't
//   a socket is refused. A socket that answers no hello within 1 s is stale
//   and replaced.
// - Token: 32 random bytes in <run>/pty.token (0600), read by the daemon at
//   start and sent in every hello. Never in any env, never logged.
// - Runtime: the pinned Node 22 binary staged with the app (CR51), never
//   ELECTRON_RUN_AS_NODE (the RunAsNode fuse stays off). Detached, its own
//   process group, unref'd, stdio to <run>/pty-daemon.log (0600).
// - Bundle: the daemon bundle lives outside the integrity-checked asar, so
//   its SHA-256 must equal the value compiled into main before it runs.
// - Env: the daemon itself gets T-10's allowlist env (S-H-02).
//
// No electron import, so the unit tests run under plain Node.

import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compareVersions, PTY_DAEMON_VERSION } from "../pty-daemon/protocol";
import { DaemonClient, DaemonError } from "./client";
import { buildSessionEnv } from "./env";

export const DEFAULT_SOCKET = path.join(os.homedir(), "FounderOS", "run", "pty.sock");
export const NOT_OPERATOR = "Local terminals open only in the FounderOS app on this Mac, for its owner.";
export const HELLO_TIMEOUT_MS = 1000;

export class SupervisorError extends Error {
  constructor(
    message: string,
    readonly reason: "not_operator" | "run_dir" | "socket" | "token" | "bundle_hash" | "runtime" | "start" | "upgrade",
  ) {
    super(message);
  }
}

export interface DaemonPaths {
  socket: string;
  runDir: string;
  token: string;
  log: string;
}

export function daemonPaths(socket = process.env.FOS_PTY_DAEMON_SOCKET?.trim() || DEFAULT_SOCKET): DaemonPaths {
  const s = path.resolve(socket);
  const runDir = path.dirname(s);
  return { socket: s, runDir, token: path.join(runDir, "pty.token"), log: path.join(runDir, "pty-daemon.log") };
}

const uid = (): number | null => (typeof process.getuid === "function" ? process.getuid() : null);

/** Creates the run folder 0700, or checks the one there (S §6). */
export function ensureRunDir(dir: string): void {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(dir);
  } catch {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    st = fs.lstatSync(dir);
  }
  if (st.isSymbolicLink()) throw new SupervisorError("The terminal service's folder is a symlink; it won't start there.", "run_dir");
  if (!st.isDirectory()) throw new SupervisorError("The terminal service's folder isn't a folder.", "run_dir");
  const me = uid();
  if (me !== null && st.uid !== me) throw new SupervisorError("The terminal service's folder belongs to another user.", "run_dir");
  if ((st.mode & 0o777) !== 0o700) throw new SupervisorError("The terminal service's folder must be private to you (mode 700).", "run_dir");
}

/** Reads the token, or makes it (32 random bytes, 0600) when there is none. */
export function ensureToken(file: string): Buffer {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile()) throw new SupervisorError("The terminal service's token isn't a regular file.", "token");
    const me = uid();
    if (me !== null && st.uid !== me) throw new SupervisorError("The terminal service's token belongs to another user.", "token");
    if ((st.mode & 0o077) !== 0) throw new SupervisorError("The terminal service's token is readable by others.", "token");
    const hex = fs.readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) return Buffer.from(hex, "hex");
    throw new SupervisorError("The terminal service's token file is damaged.", "token");
  } catch (e) {
    if (e instanceof SupervisorError) throw e;
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const token = crypto.randomBytes(32);
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
  try {
    fs.writeSync(fd, token.toString("hex"));
  } finally {
    fs.closeSync(fd);
  }
  return token;
}

/** What is at the socket path: nothing, a socket we may talk to, or a refusal. */
export function checkSocketPath(socket: string): "absent" | "socket" {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(socket);
  } catch {
    return "absent";
  }
  if (st.isSymbolicLink()) throw new SupervisorError("The terminal service's socket is a symlink; refusing it.", "socket");
  const me = uid();
  if (me !== null && st.uid !== me) throw new SupervisorError("The terminal service's socket belongs to another user; refusing it.", "socket");
  if (!st.isSocket()) throw new SupervisorError("Something that isn't a socket is at the terminal service's path; refusing it.", "socket");
  return "socket";
}

export function sha256File(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

export type Spawner = (cmd: string, args: string[], o: SpawnOptions) => Pick<ChildProcess, "pid" | "unref" | "on">;

export interface SupervisorOptions {
  paths: DaemonPaths;
  /** The daemon bundle (JS) and the pinned Node runtime that runs it. */
  bundle: () => string;
  node: () => string | null;
  /** The bundle's SHA-256 compiled into main; null only in an unpackaged dev build. */
  expectedSha256: string | null;
  /** Packaged builds refuse a missing hash and an unpinned runtime. */
  packaged: boolean;
  /** main's own environment; only T-10's allowlist reaches the daemon. */
  parentEnv: Record<string, string | undefined>;
  serverEnvKeys?: () => Iterable<string>;
  shell: () => string;
  idleMs?: number;
  /** This build's daemon version (the update handoff compares with it). */
  version?: string;
  spawn?: Spawner;
  log?: (line: string) => void;
}

export class Supervisor {
  private client: DaemonClient | null = null;
  private connecting: Promise<DaemonClient> | null = null;
  private spawned = 0;

  constructor(private readonly opts: SupervisorOptions) {}

  /** How many daemons this supervisor has started (tests). */
  get spawnCount(): number {
    return this.spawned;
  }

  /** The connected client, if any (never starts anything). */
  get current(): DaemonClient | null {
    return this.client?.connected ? this.client : null;
  }

  /**
   * The daemon connection, starting the daemon if needed, only after the
   * caller's operator check passes. A refusal starts nothing.
   */
  async ensure(isOperator: () => Promise<boolean>): Promise<DaemonClient> {
    if (!(await isOperator())) throw new SupervisorError(NOT_OPERATOR, "not_operator");
    if (this.client?.connected) return this.client;
    this.connecting ??= this.connectOrStart().finally(() => (this.connecting = null));
    return this.connecting;
  }

  /** Connect to a daemon that is already running, without starting one (relaunch). */
  async attachExisting(): Promise<DaemonClient | null> {
    const { paths } = this.opts;
    try {
      // Never creates the run folder: nothing was started if it isn't there.
      if (!fs.existsSync(paths.runDir)) return null;
      ensureRunDir(paths.runDir);
      if (checkSocketPath(paths.socket) !== "socket") return null;
      if (!fs.existsSync(paths.token)) return null;
      const c = await this.hello(ensureToken(paths.token));
      if (!c) return null;
      return await this.adopt(c);
    } catch {
      return null;
    }
  }

  /** Bundle and runtime present, and the bundle's hash is the compiled one. */
  available(): { ok: true } | { ok: false; reason: string } {
    try {
      this.verifyBundle();
      this.runtime();
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: (e as Error).message };
    }
  }

  private verifyBundle(): string {
    const bundle = this.opts.bundle();
    if (!fs.existsSync(bundle)) throw new SupervisorError("The terminal service isn't part of this build.", "bundle_hash");
    if (this.opts.expectedSha256 === null) {
      if (this.opts.packaged) throw new SupervisorError("This build carries no hash for the terminal service; refusing to run it.", "bundle_hash");
      return bundle;
    }
    if (sha256File(bundle) !== this.opts.expectedSha256.toLowerCase()) {
      throw new SupervisorError("The terminal service's files don't match this app's build; refusing to run them.", "bundle_hash");
    }
    return bundle;
  }

  private runtime(): string {
    const node = this.opts.node();
    if (!node || !fs.existsSync(node)) throw new SupervisorError("The terminal service's runtime isn't part of this build.", "runtime");
    return node;
  }

  private async connectOrStart(): Promise<DaemonClient> {
    const { paths } = this.opts;
    ensureRunDir(paths.runDir);
    const token = ensureToken(paths.token);
    if (checkSocketPath(paths.socket) === "socket") {
      const c = await this.hello(token);
      if (c) return this.adopt(c);
      // Stale: it answered no hello within 1 s. Ours to replace.
      this.opts.log?.("[terminals] replacing a stale terminal-service socket");
      fs.unlinkSync(paths.socket);
    }
    this.start();
    const c = await this.waitForHello(token, 10_000);
    if (!c) throw new SupervisorError("The terminal service didn't start.", "start");
    return this.adopt(c);
  }

  /** Connect and hello within 1 s; null when nothing answers. */
  private async hello(token: Buffer): Promise<DaemonClient | null> {
    const c = new DaemonClient({ socketPath: this.opts.paths.socket, token, helloTimeoutMs: HELLO_TIMEOUT_MS });
    try {
      const r = await c.connect();
      if (r.ok) return c;
      if (r.code === "EVERSION") {
        // Another protocol: only the update path is open. Hand off.
        await this.upgrade(c);
        return this.waitForHello(token, 10_000);
      }
      c.end();
      return null;
    } catch {
      c.end();
      return null;
    }
  }

  private async waitForHello(token: Buffer, ms: number): Promise<DaemonClient | null> {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (fs.existsSync(this.opts.paths.socket)) {
        const c = new DaemonClient({ socketPath: this.opts.paths.socket, token, helloTimeoutMs: HELLO_TIMEOUT_MS });
        try {
          const r = await c.connect();
          if (r.ok) return c;
          c.end();
        } catch {
          c.end();
        }
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    return null;
  }

  /** Keep a connection; an older daemon first hands off to this build's bundle (T-07). */
  private async adopt(c: DaemonClient): Promise<DaemonClient> {
    const mine = this.opts.version ?? PTY_DAEMON_VERSION;
    const running = c.ack?.daemonVersion ?? "0";
    if (compareVersions(running, mine) < 0) {
      this.opts.log?.(`[terminals] updating the terminal service ${running} -> ${mine}`);
      await this.upgrade(c);
      const token = ensureToken(this.opts.paths.token);
      const next = await this.waitForHello(token, 10_000);
      if (!next) throw new SupervisorError("The terminal service didn't come back after the update.", "upgrade");
      if (compareVersions(next.ack?.daemonVersion ?? "0", mine) < 0) {
        next.end();
        throw new SupervisorError("The terminal service didn't update. Quit completely, then open FounderOS again.", "upgrade");
      }
      c = next;
    }
    this.client = c;
    c.onDisconnect(() => {
      if (this.client === c) this.client = null;
    });
    return c;
  }

  private async upgrade(c: DaemonClient): Promise<void> {
    // The successor runs the bundle on disk: check it before asking.
    this.verifyBundle();
    const r = await c.prepareUpgrade();
    c.end();
    if (!r.ok) throw new SupervisorError(`The terminal service couldn't update: ${r.reason}`, "upgrade");
    // The predecessor exits after its reply; the successor binds the socket.
    await new Promise((res) => setTimeout(res, 100));
  }

  private start(): void {
    const bundle = this.verifyBundle();
    const node = this.runtime();
    const { paths } = this.opts;
    const logFd = fs.openSync(paths.log, "a", 0o600);
    fs.fchmodSync(logFd, 0o600);
    const env = buildSessionEnv({
      parent: this.opts.parentEnv,
      shell: this.opts.shell(),
      serverEnvKeys: this.opts.serverEnvKeys?.() ?? [],
    });
    const args = [bundle, `--socket=${paths.socket}`, `--token-file=${paths.token}`];
    if (this.opts.idleMs) args.push(`--idle-ms=${this.opts.idleMs}`);
    const spawn = this.opts.spawn ?? (nodeSpawn as unknown as Spawner);
    const child = spawn(node, args, { detached: true, stdio: ["ignore", logFd, logFd], env, cwd: paths.runDir });
    fs.closeSync(logFd);
    child.on("error", () => this.opts.log?.("[terminals] the terminal service failed to start"));
    child.unref();
    this.spawned++;
  }

  /**
   * Quit completely (T-08): close every session, then stop the daemon. The
   * pid comes from the daemon's own authenticated hello-ack.
   */
  async quitCompletely(): Promise<void> {
    const c = this.client?.connected ? this.client : await this.attachExisting();
    if (!c) return;
    const pid = c.ack?.daemonPid;
    try {
      for (const s of await c.list()) {
        try {
          await c.close(s.id, "SIGHUP");
        } catch {
          // Already gone.
        }
      }
    } catch (e) {
      if (!(e instanceof DaemonError)) throw e;
    }
    c.end();
    this.client = null;
    if (pid && pid > 1) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // Already gone.
      }
      const until = Date.now() + 5000;
      while (Date.now() < until && fs.existsSync(this.opts.paths.socket)) await new Promise((r) => setTimeout(r, 50));
    }
  }

  /** Drop the connection without touching the daemon (app quit: it keeps running). */
  detach(): void {
    this.client?.end();
    this.client = null;
  }
}
