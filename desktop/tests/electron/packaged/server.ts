// A real FounderOS Go server for the D9 Electron specs (W02-19, W02-20,
// W02-18): scripts/fos/test-server.mjs builds this checkout's server and runs
// it on a free loopback port with its own database (FOS_TEST_DB_PREFIX,
// default fos_p1shell), its own Redis, every fake on, and FOS_WEB_DIR on a
// production build of web/ made in a temp folder (never web/dist, which a
// running `make fos-app` may be serving; FOS_GO_WEB_DIR reuses a build).
// Nothing here reaches :8801, :5300 or the developer's database.
//
// W06-47, W06-51: `oe` also starts a scratch OptimalEngine (test-server.mjs
// --oe: auth on, its own key, data root and build, never :4200) and takes
// `oe` off the fakes; `fakes` replaces the fake list; `webDir` serves that
// build instead of the one made here (the Brain's GPU spec serves a build
// with the test hooks).
//
// The helper runs as its own process (its CLI), so this CommonJS test code
// doesn't load an ES module.

import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const repo = path.resolve(__dirname, "../../../..");
const helper = path.join(repo, "scripts", "fos", "test-server.mjs");

export interface TestServer {
  url: string;
  logs: string[];
  stop(): Promise<void>;
}

let webBuild: Promise<string> | null = null;

/** One production build of web/ per test process, in a temp folder. */
export function webDist(): Promise<string> {
  if (process.env.FOS_GO_WEB_DIR) return Promise.resolve(process.env.FOS_GO_WEB_DIR);
  webBuild ??= (async () => {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fos-web-build-")), "dist");
    console.log(`[server] building web/ into ${out}`);
    await run("npx", ["vite", "build", "--outDir", out, "--emptyOutDir", "--logLevel", "error"], { cwd: path.join(repo, "web"), timeout: 600_000, maxBuffer: 32 << 20 });
    return out;
  })();
  return webBuild;
}

/** A Go server serving the web build (D9), or with web: false the API only (the no_web case). */
export async function startServer(
  opts: { web?: boolean; port?: number; webDir?: string; fakes?: string; oe?: { port?: number; embedder?: "ollama" | "none" } } = {},
): Promise<TestServer> {
  const args = [helper, "--prefix", process.env.FOS_TEST_DB_PREFIX || "fos_p1shell"];
  if (opts.webDir) args.push("--web-dir", opts.webDir);
  else if (opts.web !== false) args.push("--web-dir", await webDist());
  if (opts.port) args.push("--port", String(opts.port));
  if (opts.fakes) args.push("--fakes", opts.fakes);
  if (opts.oe) {
    args.push("--oe", "--embedder", opts.oe.embedder ?? "none");
    if (opts.oe.port) args.push("--oe-port", String(opts.oe.port));
  }
  const child: ChildProcess = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"], env: process.env });
  const logs: string[] = [];
  child.stderr?.on("data", (c) => logs.push(String(c)));
  const url = await new Promise<string>((resolve, reject) => {
    let out = "";
    // A scratch engine's first build compiles RocksDB from source (oe-scratch.mjs).
    const timer = setTimeout(() => reject(new Error(`test server did not start: ${logs.join("")}`)), opts.oe ? 2_700_000 : 600_000);
    child.stdout?.on("data", (c) => {
      out += String(c);
      const m = /^(http:\/\/127\.0\.0\.1:\d+)\s*$/m.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`test server exited ${code}: ${logs.join("")}`));
    });
  });
  return {
    url,
    logs,
    stop: () =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once("exit", () => resolve());
        child.kill("SIGTERM");
      }),
  };
}

export async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const { port } = s.address() as net.AddressInfo;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}
