#!/usr/bin/env node
// A throwaway FounderOS Go server for tests (W02-20, W15-04 and the Electron
// specs that need a real sign-in).
//
// It builds the Go server from this checkout, creates its own database on the
// test cluster (FOS_TEST_DATABASE_URL, default the dev cluster on :25432,
// which trusts loopback), starts its own Redis, and runs the server on a
// loopback port with every fake on and its working directory, home and
// storage in a temporary folder, so it never reads desktop/backend-go/.env,
// Brody's database, his Redis (:26379), his storage or his ports (:8801,
// :5300). With webDir it serves that web build (FOS_WEB_DIR, W15-04).
//
//   import { startTestServer } from "scripts/fos/test-server.mjs";
//   const srv = await startTestServer({ port: 8898, webDir: "/tmp/dist" });
//   ... srv.url ...
//   await srv.stop();   // stops the server and Redis, drops the database
//
// CLI (prints the URL, stops on Ctrl-C):
//   node scripts/fos/test-server.mjs [--port 8898] [--web-dir DIR] [--prefix fos_p1shell]
//     [--fakes a,b] [--oe | --oe-port 8851 --oe-root DIR --embedder ollama|none]
//
// FOS_TEST_SERVER_BIN reuses a server binary instead of building one.
//
// W06-48 to W06-51: with `oe` (CLI --oe-port, --oe-root, --embedder) it also
// starts a scratch OptimalEngine of its own (oe-scratch.mjs: auth on, its own
// key, data root and build) and points the server at it, with `oe` off the
// fakes, so ingest, search and ask reach a real engine and never the dev
// stack's :4200 or its data. `fakes` (CLI --fakes) replaces the fake list.

import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { startScratchEngine } from "./oe-scratch.mjs";

const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BACKEND = path.join(ROOT, "desktop", "backend-go");
const PG_BIN = process.env.BUSINESSOS_PG_BIN || "/opt/homebrew/opt/postgresql@18/bin";
// S-H-19: once scripts/fos/pg-scram has run, the dev cluster's logins take
// passwords. A URL without one gets the password the backend .env (0600)
// holds for the same login, host and port; on a trust cluster it's unused.
function devPassword(user, host) {
  let text = "";
  try {
    text = fs.readFileSync(path.join(BACKEND, ".env"), "utf8");
  } catch {
    return "";
  }
  for (const k of ["MIGRATE_DATABASE_URL", "DATABASE_URL", "FOS_DATABASE_URL"]) {
    const m = text.match(new RegExp(`^${k}=(.*)$`, "m"));
    if (!m) continue;
    try {
      const u = new URL(m[1].trim().replace(/^["']|["']$/g, ""));
      if (decodeURIComponent(u.username) === user && u.host === host && u.password) return decodeURIComponent(u.password);
    } catch {
      /* not a URL */
    }
  }
  return "";
}
function withDevPassword(raw) {
  const u = new URL(raw);
  if (!u.password && u.username) u.password = devPassword(decodeURIComponent(u.username), u.host);
  return u.toString();
}
const ADMIN_URL = withDevPassword(process.env.FOS_TEST_DATABASE_URL || "postgres://postgres@127.0.0.1:25432/postgres?sslmode=disable");

/** The admin login's password (FOS_TEST_DATABASE_URL's, else the dev .env's), for a test's PGPASSWORD. */
export function adminPassword() {
  return decodeURIComponent(new URL(ADMIN_URL).password);
}
const FAKES = "llm,miosa,cintel,zernio,apify,oe,stripe,worker,drive";
// Never these: Brody's running stack.
const RESERVED_PORTS = new Set([5300, 8801, 4200, 25432, 26379]);

export async function freePort() {
  for (;;) {
    const server = net.createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    await new Promise((resolve) => server.close(resolve));
    if (!RESERVED_PORTS.has(port)) return port;
  }
}

async function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });
}

function psqlPath() {
  const p = path.join(PG_BIN, "psql");
  return fs.existsSync(p) ? p : "psql";
}

function dbUrl(name, user) {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${name}`;
  if (user) {
    const given = { fos_app: process.env.FOS_TEST_FOS_APP_PASSWORD, bos_app: process.env.FOS_TEST_BOS_APP_PASSWORD }[user];
    u.username = user;
    u.password = given || devPassword(user, u.host);
  }
  return u.toString();
}

// The password reaches psql through its environment, never its argv.
async function psql(sql) {
  const u = new URL(ADMIN_URL);
  const password = decodeURIComponent(u.password);
  u.password = "";
  await run(psqlPath(), [u.toString(), "-v", "ON_ERROR_STOP=1", "-qAtc", sql], { timeout: 60_000, env: { ...process.env, ...(password ? { PGPASSWORD: password } : {}) } });
}

/**
 * A production build of web/ in a temp folder (never web/dist, which a
 * running `make fos-app` may be serving). FOS_GO_WEB_DIR reuses one.
 */
export async function buildWebInto(dir, log = () => {}) {
  if (process.env.FOS_GO_WEB_DIR) return process.env.FOS_GO_WEB_DIR;
  const out = dir ?? path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fos-web-build-")), "dist");
  log(`[test-server] building web/ into ${out}`);
  await run("npx", ["vite", "build", "--outDir", out, "--emptyOutDir", "--logLevel", "error"], {
    cwd: path.join(ROOT, "web"),
    timeout: 600_000,
    maxBuffer: 32 << 20,
  });
  return out;
}

let builtBinary = null;
export async function serverBinary(log = () => {}) {
  if (process.env.FOS_TEST_SERVER_BIN) return process.env.FOS_TEST_SERVER_BIN;
  if (builtBinary && fs.existsSync(builtBinary)) return builtBinary;
  // One shared binary (each build replaces it atomically), so runs don't
  // leave 100 MB copies behind.
  const out = path.join(os.tmpdir(), "fos-test-server-bin", "founderos-server");
  const tmp = `${out}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  log(`[test-server] building ${out}`);
  try {
    await run("go", ["build", "-ldflags=-s -w", "-o", tmp, "./cmd/server"], { cwd: BACKEND, timeout: 600_000, maxBuffer: 16 << 20 });
    fs.renameSync(tmp, out);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  builtBinary = out;
  return out;
}

async function waitFor(check, timeoutMs, what) {
  const until = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < until) {
    try {
      if (await check()) return;
    } catch (e) {
      last = String(e);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${what} did not come up in ${timeoutMs} ms ${last}`);
}

/**
 * @param {{ port?: number, webDir?: string, prefix?: string, env?: Record<string,string>, log?: (m: string) => void,
 *   fakes?: string, oe?: { port?: number, root?: string, embedder?: "ollama" | "none" } }} [opts]
 */
export async function startTestServer(opts = {}) {
  const log = opts.log ?? (() => {});
  const prefix = (opts.prefix || process.env.FOS_TEST_DB_PREFIX || "fos_p1shell").replace(/[^a-z0-9_]/g, "");
  const port = opts.port ?? (await freePort());
  if (RESERVED_PORTS.has(port)) throw new Error(`port ${port} belongs to the running dev stack`);
  if (!(await portFree(port))) throw new Error(`port ${port} is in use`);
  const bin = await serverBinary(log);
  const dbName = `${prefix}_srv_${crypto.randomBytes(3).toString("hex")}`;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "fos-test-server-"));
  for (const d of ["home", "storage"]) fs.mkdirSync(path.join(work, d));
  const logs = [];
  const children = [];
  let dbCreated = false;
  let engine = null;

  const stop = async () => {
    for (const child of children.reverse()) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        await new Promise((r) => {
          const t = setTimeout(() => {
            child.kill("SIGKILL");
            r();
          }, 10_000);
          child.once("exit", () => {
            clearTimeout(t);
            r();
          });
        });
      }
    }
    if (engine) await engine.stop();
    if (dbCreated) await psql(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`).catch((e) => log(`[test-server] drop ${dbName}: ${e}`));
    fs.rmSync(work, { recursive: true, force: true });
  };

  try {
    // Redis of its own.
    const redisPort = await freePort();
    const redis = spawn("redis-server", ["--port", String(redisPort), "--bind", "127.0.0.1", "--save", "", "--appendonly", "no", "--dir", work], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    children.push(redis);
    await waitFor(
      () =>
        new Promise((resolve) => {
          const s = net.connect(redisPort, "127.0.0.1", () => {
            s.end();
            resolve(true);
          });
          s.once("error", () => resolve(false));
        }),
      15_000,
      "redis",
    );

    await psql(`CREATE DATABASE "${dbName}"`);
    dbCreated = true;

    let fakes = opts.fakes ?? FAKES;
    let oeEnv = {};
    if (opts.oe) {
      engine = await startScratchEngine({ ...opts.oe, root: opts.oe.root || path.join(work, "oe"), log });
      fakes = fakes.split(",").filter((f) => f && f !== "oe").join(",");
      oeEnv = {
        OPTIMAL_ENGINE_URL: engine.url,
        OPTIMAL_AUTH_REQUIRED: "true",
        OPTIMAL_BOOTSTRAP_KEY: engine.key,
        OPTIMAL_ENGINE_API_KEY: engine.key,
      };
    }

    const env = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: path.join(work, "home"),
      TMPDIR: os.tmpdir(),
      ENVIRONMENT: "development",
      SERVER_HOST: "127.0.0.1",
      SERVER_PORT: String(port),
      BASE_URL: `http://127.0.0.1:${port}`,
      MIGRATE_DATABASE_URL: dbUrl(dbName),
      DATABASE_URL: dbUrl(dbName, "bos_app"),
      FOS_DATABASE_URL: dbUrl(dbName, "fos_app"),
      REDIS_URL: `redis://127.0.0.1:${redisPort}/0`,
      SECRET_KEY: crypto.randomBytes(32).toString("hex"),
      // Workspace key storage (the brain link's minted engine key) and
      // two-step sign-in (W01-SEC-06b: owners set it up before any workspace
      // route answers) both seal with it; without it they are Not configured.
      TOKEN_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64"),
      FOS_FAKES: fakes,
      // The specs sign up and in with accounts, not as the local owner.
      FOS_SIGN_IN: "1",
      FOS_LIVE_SPEND_CAP_USD: "0",
      FOS_STORAGE_DIR: path.join(work, "storage"),
      ...(opts.webDir ? { FOS_WEB_DIR: path.resolve(opts.webDir) } : {}),
      ...oeEnv,
      ...(opts.env ?? {}),
    };
    const server = spawn(bin, [], { cwd: work, env, stdio: ["ignore", "pipe", "pipe"] });
    children.push(server);
    const keep = (chunk) => {
      logs.push(String(chunk));
      if (logs.length > 400) logs.splice(0, logs.length - 400);
    };
    server.stdout.on("data", keep);
    server.stderr.on("data", keep);
    const url = `http://127.0.0.1:${port}`;
    await waitFor(
      async () => {
        if (server.exitCode !== null) throw new Error(`server exited ${server.exitCode}: ${logs.join("").slice(-2000)}`);
        const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) });
        return res.ok;
      },
      240_000,
      `the Go server on ${url}`,
    );
    log(`[test-server] ${url} on database ${dbName}${opts.webDir ? `, serving ${opts.webDir}` : ""}${engine ? `, OptimalEngine ${engine.url}` : ""}`);
    return { url, port, dbName, logs, stop, oe: engine ? { url: engine.url, root: engine.root, logFile: engine.logFile } : null };
  } catch (e) {
    await stop();
    throw e;
  }
}

// CLI (no top-level await, so CommonJS test files can require this module)
async function cli() {
  const args = process.argv.slice(2);
  const arg = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const srv = await startTestServer({
    port: arg("--port") ? Number(arg("--port")) : undefined,
    webDir: arg("--web-dir"),
    prefix: arg("--prefix"),
    fakes: arg("--fakes"),
    oe:
      arg("--oe-port") || arg("--oe-root") || args.includes("--oe")
        ? {
            port: arg("--oe-port") ? Number(arg("--oe-port")) : undefined,
            root: arg("--oe-root"),
            embedder: arg("--embedder") === "none" ? "none" : "ollama",
          }
        : undefined,
    log: (m) => console.error(m),
  });
  console.log(srv.url);
  const quit = async () => {
    await srv.stop();
    process.exit(0);
  };
  process.on("SIGINT", quit);
  process.on("SIGTERM", quit);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  cli().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
