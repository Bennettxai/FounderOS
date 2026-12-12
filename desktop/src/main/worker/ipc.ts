// IPC for window.fos.worker (spec/modules/M06-compute.md 6.4 step 2, M06-U05).
// Only the app's own main frame, on the web app the window was opened on,
// may call these: they are registered through ipc/sender.ts's trusted
// registrar (W01-SEC-05e), which refuses everything else before a handler runs.

import { app, session } from "electron";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveApiUrl, SESSION_COOKIE_NAME } from "../api-url";
import type { TrustedIpc } from "../ipc/sender";
import * as local from "./local";

function run(cmd: string, args: string[], cwd?: string, timeout = 20_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, cwd, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === "number" ? Number((err as { code: number }).code) : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr || (err && !stdout ? err.message : "")) });
    });
  });
}

function agentPath(): string {
  return [path.join(os.homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
}

// The watcher program: FOS_WATCHER_BIN, the packaged resources/bin, or (in
// development) the repo's desktop/resources/bin.
function watcherSource(): string | null {
  const candidates = [
    process.env.FOS_WATCHER_BIN,
    app.isPackaged ? path.join(process.resourcesPath, "bin", "fos-watcher") : path.join(app.getAppPath(), "resources", "bin", "fos-watcher"),
  ];
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  return null;
}

// In development only, with Go on this Mac: build the watcher from workers/studio.
async function devBuild(paths: local.WorkerPaths): Promise<void> {
  if (app.isPackaged || process.env.FOS_WATCHER_BIN || existsSync(paths.watcherPath)) return;
  const studio = path.resolve(app.getAppPath(), "..", "workers", "studio");
  if (!existsSync(path.join(studio, "cmd", "fos-watcher"))) return;
  await import("node:fs/promises").then((fs) => fs.mkdir(paths.binDir, { recursive: true }));
  const r = await run("go", ["build", "-o", paths.watcherPath, "./cmd/fos-watcher"], studio, 180_000);
  if (r.code !== 0) console.warn("[worker] building the watcher failed:", local.scrub(r.stderr).slice(0, 300));
}

function deps(): local.Deps {
  return {
    paths: local.pathsFor(os.homedir()),
    uid: typeof process.getuid === "function" ? process.getuid() : 501,
    launchctl: process.env.FOS_LAUNCHCTL || "/bin/launchctl",
    watcherSource: watcherSource(),
    exec: (cmd, args) => run(cmd, args),
    agentPath: agentPath(),
  };
}

function macOnly(): void {
  if (process.platform !== "darwin") {
    throw new Error("This Mac setup runs on macOS only.");
  }
}

const unsupported: local.WorkerStatus = {
  supported: false,
  installed: false,
  loaded: false,
  running: false,
  pid: null,
  apiUrl: null,
  tokenHint: null,
  watcherPresent: false,
  lastLog: null,
};

export function setupWorkerHandlers(ipc: TrustedIpc): void {
  ipc.handle("worker:install-local", async (_event, input: unknown) => {
    macOnly();
    const d = deps();
    await devBuild(d.paths);
    return local.installLocal(input, { ...d, watcherSource: watcherSource() });
  });
  ipc.handle("worker:register-local", async (_event, input: unknown) => {
    macOnly();
    const d = deps();
    await devBuild(d.paths);
    const apiUrl = resolveApiUrl();
    return local.registerLocal(input, {
      ...d,
      watcherSource: watcherSource(),
      apiUrl,
      fetch: globalThis.fetch,
      sessionCookie: async () => {
        const [c] = await session.defaultSession.cookies.get({ url: new URL(apiUrl).origin, name: SESSION_COOKIE_NAME });
        return c ? `${c.name}=${c.value}` : null;
      },
    });
  });
  ipc.handle("worker:status", async () => {
    if (process.platform !== "darwin") return unsupported;
    return local.status(deps());
  });
  ipc.handle("worker:uninstall", async () => {
    macOnly();
    return local.uninstall(deps());
  });
}
