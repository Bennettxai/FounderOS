// Canopy in the packaged app (W13-33, W13 §4.4 Run): Electron main starts
// the staged Canopy release (desktop/scripts/stage-canopy.sh puts it in
// resources/canopy/<platform>-<arch>/) on a random loopback port with a
// per-launch CANOPY_SHARED_SECRET, and hands CANOPY_URL and the secret to the
// local Go server only, never to process.env (terminals inherit that) or a
// page.
//
// It starts only when all of these hold, else its status is
// not_available_here with the reason:
// - the app runs its own local server (FOUNDEROS_ENABLE_LOCAL_BACKEND=1);
// - the release is in this build;
// - CANOPY_DATABASE_URL names a Postgres that answers (canopy-db.sh makes
//   the canopy database and role; 2.1 bundles no Postgres, CR9).
//
// MIOSA stays off for Canopy (MIOSA_API_URL and MIOSA_API_KEY empty), so
// Canopy can't make billable sandboxes outside FounderOS's spend gate.

import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { postgresTarget, readDotenvValue, tcpReachable, type PostgresTarget } from "../backend/sidecar";

export type CanopyState = "idle" | "starting" | "ready" | "not_available_here" | "error" | "stopped";

export interface CanopyStatus {
  state: CanopyState;
  reason?: string;
  url?: string;
}

export const CANOPY_RELEASE_NAME = "canopy";
const STARTUP_TIMEOUT = 60_000;

export function canopyReleaseBin(resourcesPath: string, platform = process.platform, arch = process.arch): string {
  const a = arch === "arm64" ? "arm64" : "x64";
  const bin = platform === "win32" ? `${CANOPY_RELEASE_NAME}.bat` : CANOPY_RELEASE_NAME;
  return path.join(resourcesPath, "canopy", `${platform}-${a}`, "bin", bin);
}

// Why Canopy can't start here; undefined when it can be tried.
export async function canopyPreflight(o: {
  localServer: boolean;
  releaseBin: string;
  databaseUrl: string | undefined;
  canConnect?: (t: PostgresTarget) => Promise<boolean>;
}): Promise<string | undefined> {
  if (!o.localServer) {
    return "Canopy runs only beside the app's own local server (FOUNDEROS_ENABLE_LOCAL_BACKEND=1); a remote server has no Canopy.";
  }
  if (!fs.existsSync(o.releaseBin)) {
    return `Canopy isn't in this build (${o.releaseBin} is missing). Stage it with desktop/scripts/stage-canopy.sh before packaging.`;
  }
  if (!o.databaseUrl) {
    return "Canopy needs its own Postgres database, and CANOPY_DATABASE_URL is not set. Create it with scripts/fos/canopy-db.sh, then set CANOPY_DATABASE_URL.";
  }
  let target: PostgresTarget;
  try {
    target = postgresTarget(o.databaseUrl);
  } catch {
    return "CANOPY_DATABASE_URL is not a postgres:// URL.";
  }
  if (!(await (o.canConnect ?? tcpReachable)(target))) {
    return `Canopy needs Postgres, and nothing answers at ${target.host}:${target.port} (CANOPY_DATABASE_URL).`;
  }
  return undefined;
}

// Canopy's own environment: a minimal one, not the app's (no keys, no
// operator secret), on loopback, with MIOSA off.
export function canopyEnv(o: {
  port: number;
  secret: string;
  databaseUrl: string;
  secretKeyBase: string;
  base?: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
  const base = o.base ?? process.env;
  const keep: NodeJS.ProcessEnv = {};
  for (const k of ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "SHELL"]) {
    if (base[k] !== undefined) keep[k] = base[k];
  }
  return {
    ...keep,
    PHX_SERVER: "true",
    PHX_HOST: "127.0.0.1",
    PORT: String(o.port),
    DATABASE_URL: o.databaseUrl,
    SECRET_KEY_BASE: o.secretKeyBase,
    CANOPY_SHARED_SECRET: o.secret,
    MIOSA_API_URL: "",
    MIOSA_API_KEY: "",
    RELEASE_DISTRIBUTION: "none",
  };
}

export function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const a = srv.address();
      const port = typeof a === "object" && a ? a.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

// SECRET_KEY_BASE for Phoenix: generated once per install, kept at 0600.
export function loadOrCreateSecretKeyBase(dir: string): string {
  const file = path.join(dir, "secret_key_base");
  try {
    const v = fs.readFileSync(file, "utf8").trim();
    if (v.length >= 64) return v;
  } catch {
    /* first run */
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const v = crypto.randomBytes(48).toString("base64url");
  fs.writeFileSync(file, v, { mode: 0o600 });
  return v;
}

export function healthy(url: string, secret: string, timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(`${url}/api/v1/health`, { headers: { "x-canopy-secret": secret }, timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
  });
}

export class CanopyManager {
  private child: ChildProcess | null = null;
  private status: CanopyStatus = { state: "idle" };
  private secret = crypto.randomBytes(32).toString("base64url");
  private url = "";

  constructor(
    private readonly opts: {
      resourcesPath: string;
      dataDir: string;
      localServer: () => boolean;
      databaseUrl: () => string | undefined;
    },
  ) {}

  getStatus(): CanopyStatus {
    return { ...this.status };
  }

  // What the local Go server gets: empty until Canopy is healthy.
  getBackendEnv(): Record<string, string> {
    if (this.status.state !== "ready") return {};
    return { CANOPY_URL: this.url, CANOPY_SHARED_SECRET: this.secret };
  }

  async start(): Promise<CanopyStatus> {
    const releaseBin = canopyReleaseBin(this.opts.resourcesPath);
    const databaseUrl = this.opts.databaseUrl();
    const why = await canopyPreflight({ localServer: this.opts.localServer(), releaseBin, databaseUrl });
    if (why) {
      this.status = { state: "not_available_here", reason: why };
      console.log(`[canopy] not started: ${why}`);
      return this.getStatus();
    }
    this.status = { state: "starting" };
    const port = await freeLoopbackPort();
    this.url = `http://127.0.0.1:${port}`;
    const env = canopyEnv({
      port,
      secret: this.secret,
      databaseUrl: databaseUrl!,
      secretKeyBase: loadOrCreateSecretKeyBase(this.opts.dataDir),
    });
    this.child = spawn(releaseBin, ["start"], { env, stdio: ["ignore", "pipe", "pipe"] });
    const tail: string[] = [];
    const keep = (chunk: Buffer) => {
      for (const l of String(chunk).split("\n")) if (l.trim()) tail.push(l.slice(0, 300));
      while (tail.length > 20) tail.shift();
    };
    this.child.stdout?.on("data", keep);
    this.child.stderr?.on("data", keep);
    this.child.once("exit", (code) => {
      if (this.status.state !== "stopped") {
        this.status = { state: "error", reason: `Canopy stopped (exit ${code ?? "signal"}). ${tail.at(-1) ?? ""}`.trim() };
      }
      this.child = null;
    });
    const deadline = Date.now() + STARTUP_TIMEOUT;
    while (Date.now() < deadline && this.child) {
      if (await healthy(this.url, this.secret)) {
        this.status = { state: "ready", url: this.url };
        console.log(`[canopy] ready on ${this.url}`);
        return this.getStatus();
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (this.status.state === "starting") {
      this.status = { state: "error", reason: `Canopy didn't answer within ${STARTUP_TIMEOUT / 1000} s.` };
      await this.stop();
      this.status = { state: "error", reason: `Canopy didn't answer within ${STARTUP_TIMEOUT / 1000} s.` };
    }
    return this.getStatus();
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.status = { state: "stopped" };
    if (!child) return;
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 5000);
      child.once("exit", () => {
        clearTimeout(t);
        resolve();
      });
      child.kill("SIGTERM");
    });
    this.child = null;
  }
}

// CANOPY_DATABASE_URL from the environment, else the local server folder's
// .env (an app opened from Finder has no shell environment).
export function canopyDatabaseUrl(env: NodeJS.ProcessEnv, serverWorkDir: string): string | undefined {
  return env.CANOPY_DATABASE_URL?.trim() || readDotenvValue(path.join(serverWorkDir, ".env"), "CANOPY_DATABASE_URL");
}
