#!/usr/bin/env node
// A throwaway OptimalEngine for tests and live checks (W06-48 to W06-51).
//
// It runs this checkout's optimal-engine with `mix run --no-halt` on a
// loopback port of its own, with auth on and a bootstrap key made for it, and
// keeps everything it writes in a folder of its own: the data root, its
// SQLite index and cache (OPTIMAL_ENGINE_ROOT, _DB, _CACHE), its home, and
// its compiled deps and build (MIX_DEPS_PATH, MIX_BUILD_ROOT). So it never
// reads or writes the dev stack's engine on :4200, its data under .run/, or
// optimal-engine/deps and _build, which that running engine loads code from.
//
//   import { startScratchEngine } from "scripts/fos/oe-scratch.mjs";
//   const oe = await startScratchEngine({ port: 8851, root: "/tmp/oe" });
//   ... oe.url, oe.key ...
//   await oe.stop();
//
// CLI (prints the URL; the key goes to <root>/bootstrap_key, mode 600, never
// to the terminal; stops on Ctrl-C):
//   node scripts/fos/oe-scratch.mjs --port 8851 --root DIR [--embedder ollama|none]
//
// The build folder is FOS_OE_BUILD_DIR, default <tmp>/fos-oe-build, shared
// between runs. It is built only from this checkout's mix.lock: `mix
// deps.get`, then `mix compile` (RocksDB's C++ from source the first time,
// several minutes), again only when mix.lock changes. Nothing is copied from
// optimal-engine/deps or _build: rocksdb builds inside its dep folder, and a
// copied CMake cache names the folder it came from, which fails the build. The
// embedder: "ollama" passes
// OLLAMA_HOST (FOS_OLLAMA_URL, default http://127.0.0.1:11434); "none" points
// it at a closed port, so the engine reports keyword-only search.

import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ENGINE_DIR = path.join(ROOT, "optimal-engine");
// Never these: the dev stack's ports.
const RESERVED_PORTS = new Set([4200, 5300, 8801, 25432, 26379]);

async function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });
}

async function freePort() {
  for (;;) {
    const s = net.createServer();
    await new Promise((r) => s.listen(0, "127.0.0.1", r));
    const { port } = s.address();
    await new Promise((r) => s.close(r));
    if (!RESERVED_PORTS.has(port)) return port;
  }
}

/** The key format dev.sh makes: oe_<24 hex>_<48 hex>. */
export function makeKey() {
  return `oe_${crypto.randomBytes(12).toString("hex")}_${crypto.randomBytes(24).toString("hex")}`;
}

function lockSum() {
  return crypto.createHash("sha1").update(fs.readFileSync(path.join(ENGINE_DIR, "mix.lock"))).digest("hex");
}

/** The last lines of a failed command's output, for its error. */
function tail(e, n = 40) {
  return `${e?.stdout ?? ""}\n${e?.stderr ?? ""}`.trim().split("\n").slice(-n).join("\n");
}

/**
 * The scratch build folder, fetched and compiled for this checkout's
 * mix.lock (one process at a time: a lock folder beside it). Returns the env
 * that points mix at it.
 */
export async function prepareBuild(log = () => {}) {
  const asked = path.resolve(process.env.FOS_OE_BUILD_DIR || path.join(os.tmpdir(), "fos-oe-build"));
  fs.mkdirSync(asked, { recursive: true });
  // The real path: on macOS os.tmpdir() is /var/..., a link to /private/var/...,
  // and mix builds relative priv links from mixed forms that point nowhere
  // (tz's compile then can't list its priv folder).
  const dir = fs.realpathSync(asked);
  const deps = path.join(dir, "deps");
  const build = path.join(dir, "_build");
  const home = os.homedir();
  const env = {
    MIX_DEPS_PATH: deps,
    MIX_BUILD_ROOT: build,
    MIX_HOME: process.env.MIX_HOME || path.join(home, ".mix"),
    HEX_HOME: process.env.HEX_HOME || path.join(home, ".hex"),
  };
  // The stamp is the mix.lock the folder was last fetched and compiled for.
  const stamp = path.join(dir, "mix.lock.sha");
  const sum = lockSum();
  const current = () => fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8").trim() === sum;
  if (current()) return env;
  const lock = `${dir}.lock`;
  const until = Date.now() + 2_400_000;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch {
      if (Date.now() > until) throw new Error(`${lock} is still held after 40 min; remove it if no build is running`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  try {
    if (current()) return env; // another process built it meanwhile
    // rocksdb's rebar pre-hook runs `git submodule update`, which fails
    // outside a git work tree; an empty repository makes it a no-op.
    if (!fs.existsSync(path.join(dir, ".git"))) await run("git", ["init", "-q", dir]);
    const menv = { ...process.env, ...env, MIX_ENV: "dev" };
    log(`[oe-scratch] fetching and compiling optimal-engine's deps into ${dir} (the first build takes several minutes)`);
    for (const [args, timeout] of [
      [["deps.get"], 600_000],
      [["compile"], 2_400_000],
    ]) {
      try {
        await run("mix", args, { cwd: ENGINE_DIR, env: menv, timeout, maxBuffer: 128 << 20 });
      } catch (e) {
        throw new Error(`mix ${args.join(" ")} failed in ${dir}:\n${tail(e)}`);
      }
    }
    fs.writeFileSync(stamp, `${sum}\n`);
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
  return env;
}

async function status(url, key) {
  try {
    const res = await fetch(`${url}/api/health`, {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(2000),
    });
    return res.status;
  } catch {
    return 0;
  }
}

/**
 * @param {{ port?: number, root: string, key?: string, embedder?: "ollama" | "none", log?: (m: string) => void }} opts
 */
export async function startScratchEngine(opts) {
  const log = opts.log ?? (() => {});
  if (!opts.root) throw new Error("startScratchEngine needs a root folder");
  const port = opts.port ?? (await freePort());
  if (RESERVED_PORTS.has(port)) throw new Error(`port ${port} belongs to the running dev stack`);
  if (!(await portFree(port))) throw new Error(`port ${port} is in use`);
  const root = path.resolve(opts.root);
  const devData = path.join(ROOT, ".run");
  if (root === ENGINE_DIR || root.startsWith(`${devData}${path.sep}`) || root === devData) {
    throw new Error(`${root} is the dev stack's; give the scratch engine a folder of its own`);
  }
  const data = path.join(root, "data");
  const cache = path.join(root, "cache");
  const home = path.join(root, "home");
  for (const d of [path.join(data, ".optimal"), cache, home]) fs.mkdirSync(d, { recursive: true });
  const buildEnv = await prepareBuild(log);
  const key = opts.key ?? makeKey();
  // The key also goes to <root>/bootstrap_key (mode 600) for a person
  // diagnosing the scratch engine; it is never printed.
  fs.writeFileSync(path.join(root, "bootstrap_key"), `${key}\n`, { mode: 0o600 });
  const ollama = process.env.FOS_OLLAMA_URL || "http://127.0.0.1:11434";
  const embedder = opts.embedder ?? "ollama";
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    TMPDIR: os.tmpdir(),
    LANG: process.env.LANG || "en_US.UTF-8",
    MIX_ENV: "dev",
    ...buildEnv,
    OPTIMAL_ENGINE_ROOT: data,
    OPTIMAL_ENGINE_DB: path.join(data, ".optimal", "index.db"),
    OPTIMAL_ENGINE_CACHE: cache,
    OPTIMAL_API_ENABLED: "true",
    OPTIMAL_API_PORT: String(port),
    OPTIMAL_AUTH_REQUIRED: "true",
    OPTIMAL_BOOTSTRAP_KEY: key,
    OPTIMAL_BOOTSTRAP_SCOPES: "*",
    OPTIMAL_BOOTSTRAP_WORKSPACES: "*",
    CONNECTOR_KEY: crypto.randomBytes(32).toString("hex"),
    // "none": a closed port, so the engine's embedder check is honestly down.
    OLLAMA_HOST: embedder === "none" ? "http://127.0.0.1:9" : ollama,
  };
  const logFile = path.join(root, "engine.log");
  const out = fs.openSync(logFile, "a");
  const child = spawn("mix", ["run", "--no-halt"], { cwd: ENGINE_DIR, env, stdio: ["ignore", out, out] });
  fs.closeSync(out);
  const url = `http://127.0.0.1:${port}`;
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    await new Promise((r) => {
      const t = setTimeout(() => {
        child.kill("SIGKILL");
        r();
      }, 15_000);
      child.once("exit", () => {
        clearTimeout(t);
        r();
      });
    });
  };
  try {
    const until = Date.now() + 180_000;
    for (;;) {
      if (child.exitCode !== null) throw new Error(`the scratch engine exited ${child.exitCode}; see ${logFile}`);
      if ((await status(url, key)) === 200) break;
      if (Date.now() > until) throw new Error(`the scratch engine did not answer in 180 s; see ${logFile}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
    const anon = await status(url);
    if (anon !== 401) throw new Error(`the scratch engine answered an anonymous call with ${anon}: auth is off`);
    log(`[oe-scratch] ${url} (auth on, data ${data}, embedder ${embedder})`);
    return { url, port, key, root, logFile, embedder, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

async function cli() {
  const args = process.argv.slice(2);
  const arg = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const oe = await startScratchEngine({
    port: arg("--port") ? Number(arg("--port")) : undefined,
    root: arg("--root") || fs.mkdtempSync(path.join(os.tmpdir(), "fos-oe-scratch-")),
    embedder: arg("--embedder") === "none" ? "none" : "ollama",
    log: (m) => console.error(m),
  });
  console.log(oe.url);
  const quit = async () => {
    await oe.stop();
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
