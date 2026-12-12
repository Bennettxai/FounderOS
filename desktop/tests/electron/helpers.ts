// Shared launch helpers for the FounderOS 2.1 Electron specs (W01-SEC-05,
// W02). Every launch is hidden (FOS_HIDE_WINDOW=1), on a temporary profile
// and home folder, with the dev OAuth relay on a free port, so a run never
// shows a window, touches the developer's FounderOS data, or reaches their
// running app.

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { _electron as electron, type ElectronApplication } from "@playwright/test";
import { interceptFileChoosers } from "./file-chooser";

export const desktopDir = path.resolve(__dirname, "../..");
export const fixtureDir = path.join(__dirname, "fixture");

export function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `fos-e2e-${prefix}-`));
}

export interface Served {
  url: string;
  close: () => Promise<void>;
}

// A static server with app://'s SPA fallback.
export async function serveStatic(root: string, headers: Record<string, string> = {}): Promise<Served> {
  const types: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript",
    ".css": "text/css",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
  };
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url || "/", "http://x").pathname);
    let file = path.join(root, path.normalize(pathname));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(root, "index.html");
    }
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", ...headers });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("static server did not bind");
  return {
    url: `http://127.0.0.1:${address.port}/`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export interface Launched {
  app: ElectronApplication;
  userData: string;
  logs: string[];
}

export async function launch(env: Record<string, string>, opts: { userData?: string } = {}): Promise<Launched> {
  const userData = opts.userData ?? tempDir("profile");
  const home = tempDir("home");
  const baseEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (["FOS_WEB_URL", "FOS_WEB_PORT", "FOS_RENDERER_DIR", "FOUNDEROS_API_URL", "FOUNDEROS_NO_GLOBAL_SHORTCUTS"].includes(key)) continue;
    baseEnv[key] = value;
  }
  const app = await electron.launch({
    args: [desktopDir],
    cwd: desktopDir,
    env: {
      ...baseEnv,
      FOUNDEROS_USER_DATA_DIR: userData,
      FOUNDEROS_HOME: home,
      FOUNDEROS_NO_GLOBAL_SHORTCUTS: "1",
      FOS_HIDE_WINDOW: "1",
      FOS_DEV_OAUTH_RELAY_PORT: "0",
      FOUNDEROS_API_URL: "http://127.0.0.1:9",
      // T (2.2): the PTY daemon's socket in a temporary run folder, never
      // ~/FounderOS/run; an idle daemon left by a test exits after 20 s; the
      // test's own node runs it (dev builds only).
      FOS_PTY_DAEMON_SOCKET: path.join(tempDir("run"), "pty.sock"),
      FOS_PTY_DAEMON_IDLE_MS: "20000",
      FOS_PTY_DAEMON_NODE: process.execPath,
      ...env,
    },
  });
  const logs: string[] = [];
  app.process().stdout?.on("data", (chunk) => logs.push(String(chunk)));
  app.process().stderr?.on("data", (chunk) => logs.push(String(chunk)));
  // Never the native file picker on the owner's screen (file-chooser.ts).
  interceptFileChoosers(app);
  return { app, userData, logs };
}

// The FounderOS main-process diagnostics (src/main/index.ts).
export interface MainDiagnostics {
  backendStatus(): { mode: string; state: string; reason?: string; url: string } | null;
  mainWindowId(): number | null;
  globalShortcuts(): string[];
  quickChatAccelerator: string;
  pendingSignIns(): number;
}
