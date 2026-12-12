import fs from "node:fs";
import net from "node:net";
import path from "node:path";

// The bundled Go server ("the local server"), as a packaged build runs it.
//
// Decision (X32): a packaged FounderOS connects to FOUNDEROS_API_URL (default
// http://127.0.0.1:8801) and does not start a server of its own. The Go
// backend needs Postgres 14+ (it has no SQLite mode), and the app does not
// bundle Postgres. FOUNDEROS_ENABLE_LOCAL_BACKEND=1 starts the bundled binary
// on the API URL's port, with the bundled OptimalEngine, against the Postgres
// named by DATABASE_URL. Every way that can fail is reported with its reason
// (BackendStatus.reason), never swallowed.

export const SIDECAR_BINARY = "founderos-server";

export type BackendMode = "external" | "sidecar";
export type BackendState =
  | "idle"
  | "starting"
  | "ready"
  | "unreachable"
  | "failed"
  | "stopped";

export interface BackendStatus {
  mode: BackendMode;
  state: BackendState;
  url: string;
  port: number;
  running: boolean;
  reason?: string;
}

export function sidecarEnabled(
  env: NodeJS.ProcessEnv,
  isPackaged: boolean,
): boolean {
  return isPackaged && env.FOUNDEROS_ENABLE_LOCAL_BACKEND === "1";
}

// resources/bin/<platform>-<arch>/founderos-server(.exe)
export function sidecarBinaryPath(
  resourcesPath: string,
  platform: string = process.platform,
  arch: string = process.arch,
): string {
  const name = platform === "win32" ? `${SIDECAR_BINARY}.exe` : SIDECAR_BINARY;
  return path.join(resourcesPath, "bin", `${platform}-${arch}`, name);
}

// The local server's working directory (userData/server). The Go config reads
// `.env` from there, so settings can live in a file: an app opened from Finder
// gets no shell environment.
export function sidecarWorkDir(userData: string): string {
  return path.join(userData, "server");
}

// One key from a dotenv file (KEY=value, optional quotes). Undefined when the
// file or the key is missing.
export function readDotenvValue(file: string, key: string): string | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const name = line.slice(0, eq).replace(/^export\s+/, "").trim();
    if (name !== key) continue;
    const value = line.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, "$2");
    return value || undefined;
  }
  return undefined;
}

export interface PostgresTarget {
  host: string;
  port: number;
}

// Host and port of a postgres:// URL, for the reachability check.
export function postgresTarget(databaseUrl: string): PostgresTarget {
  const parsed = new URL(databaseUrl);
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("not a postgres:// URL");
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "") || "localhost";
  return { host, port: Number(parsed.port) || 5432 };
}

// Why the local server cannot start, before spawning it. Undefined when it
// can be tried.
export async function sidecarPreflight(options: {
  binaryPath: string;
  databaseUrl: string | undefined;
  canConnect?: (target: PostgresTarget) => Promise<boolean>;
}): Promise<string | undefined> {
  if (!fs.existsSync(options.binaryPath)) {
    return `The local FounderOS server is not in this build (${options.binaryPath} is missing). Build it with npm run build:backend before packaging.`;
  }
  if (!options.databaseUrl) {
    return "The local FounderOS server needs Postgres, and DATABASE_URL is not set. Set DATABASE_URL to a Postgres 14+ database (in the environment or the server folder's .env), or point FOUNDEROS_API_URL at a running FounderOS server.";
  }
  let target: PostgresTarget;
  try {
    target = postgresTarget(options.databaseUrl);
  } catch {
    return "The local FounderOS server needs Postgres, and DATABASE_URL is not a postgres:// URL.";
  }
  const reachable = await (options.canConnect ?? tcpReachable)(target);
  if (!reachable) {
    return `The local FounderOS server needs Postgres, and nothing answers at ${target.host}:${target.port} (DATABASE_URL). Start Postgres, or point FOUNDEROS_API_URL at a running FounderOS server.`;
  }
  return undefined;
}

export function tcpReachable(
  target: PostgresTarget,
  timeoutMs = 1500,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: target.host, port: target.port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

// The local server's environment: the app's own, minus keys the Go server
// never reads (upstream passed DATABASE_MODE=sqlite and DATABASE_PATH, which
// promised a SQLite mode that does not exist), plus its port, its database
// and the bundled engine's connection.
export function sidecarEnv(
  base: NodeJS.ProcessEnv,
  options: {
    port: number;
    databaseUrl: string;
    engine?: Record<string, string>;
  },
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  delete env.DATABASE_MODE;
  delete env.DATABASE_PATH;
  return {
    ...env,
    ...(options.engine ?? {}),
    // The Go config reads SERVER_PORT (PORT is kept for older builds).
    SERVER_PORT: String(options.port),
    PORT: String(options.port),
    DATABASE_URL: options.databaseUrl,
    ELECTRON_MODE: "true",
  };
}

// The last meaningful line a failed server wrote, for the reason text, with
// any URL credentials masked (the reason is shown in the app).
export function lastLogLine(lines: readonly string[]): string | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
      .trim()
      .replace(/(\w+:\/\/)[^/\s:@]+:[^@\s]+@/g, "$1***@")
      .replace(/(password=)\S+/gi, "$1***");
    if (line) return line.length > 300 ? `${line.slice(0, 300)}...` : line;
  }
  return undefined;
}

// ---- The web build for the local server (W02-19, D9) ---------------------
//
// Under D9 the window loads the page from the server it talks to, so the
// packaged app's own server must serve web/dist (FOS_WEB_DIR, W15-04). The
// package's copy sits inside app.asar (.vite/renderer/main_window), which the
// Go binary can't read, so it is copied out to <userData>/server/web, again
// only when the build changed (its index.html differs). Electron's fs reads
// asar paths, so the copy uses only readdir, readFile and writeFile.

export function sidecarWebDir(userData: string): string {
  return path.join(sidecarWorkDir(userData), "web");
}

function copyTree(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyTree(from, to);
    else if (entry.isFile()) fs.writeFileSync(to, fs.readFileSync(from));
  }
}

/**
 * Copy the package's web build to `dest` unless it is already there (same
 * index.html), and return `dest`. Undefined when there is no build to copy.
 */
export function prepareSidecarWebDir(rendererRoot: string, dest: string): string | undefined {
  let index: Buffer;
  try {
    index = fs.readFileSync(path.join(rendererRoot, "index.html"));
  } catch {
    return undefined;
  }
  try {
    if (fs.readFileSync(path.join(dest, "index.html")).equals(index)) return dest;
  } catch {
    // not copied yet
  }
  const staging = `${dest}.staging-${process.pid}`;
  fs.rmSync(staging, { recursive: true, force: true });
  copyTree(rendererRoot, staging);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(staging, dest);
  return dest;
}

/**
 * FOS_WEB_DIR for the local server: the package's web build, copied out of
 * the asar. An FOS_WEB_DIR the user set wins; no build gives nothing.
 */
export function sidecarWebEnv(
  base: NodeJS.ProcessEnv,
  rendererRoot: string | undefined,
  userData: string,
): Record<string, string> {
  if (base.FOS_WEB_DIR?.trim()) return { FOS_WEB_DIR: base.FOS_WEB_DIR.trim() };
  if (!rendererRoot) return {};
  const dir = prepareSidecarWebDir(rendererRoot, sidecarWebDir(userData));
  return dir ? { FOS_WEB_DIR: dir } : {};
}
