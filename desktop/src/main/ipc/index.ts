import { app, ipcMain } from "electron";
import { initializeDatabaseSystem, startSync, stopSync } from "../sync/start";
import { setupWorkerHandlers } from "../worker/ipc";
import { currentWebOrigin, loadWebApp, reopenOnServer, serverFetch, setWindowBackground, setupWatchdogIpc } from "../window";
import { defaultApiUrl } from "../api-url";
import { resolveServerAddress, testServerAddress, writeStoredServer } from "../server-address";
import { createTrustedIpc, type TrustedIpc } from "./sender";
import { setupShellHandlers } from "./shell";
import { promises as fs } from "fs";
import { existsSync, mkdirSync } from "fs";
import path from "path";
import os from "os";

// FounderOS 2.1 (W01-SEC-05a, CR3): upstream registered ~120 handlers here
// for the `window.electron` bridge (raw SQL, terminals with any binary and
// env, openExternal and openPath with no scheme or path check, engine
// control, dialogs, screenshots, agent runners, updates), none of them with a
// sender check, and the web app called none of them. They are gone with the
// bridge. What the window may call is ipc/registry.ts, every handler is
// registered through createTrustedIpc (ipc/sender.ts, W01-SEC-05e), and the
// desktop window's terminal gets its own preload in W13.

// --- FounderOS home directory -------------------------------------------
// The folder the built-in terminal opens in and agents cd into for context.
// Resolution order: FOUNDEROS_HOME env -> user override (persisted) ->
// dev repo root -> ~/FounderOS (created for packaged users) -> home.
// Previously a path was hardcoded to Roberto's dev machine
// (~/Desktop/OptimalOS/businessos), which was wrong for every other user.
let founderOSHomeOverride: string | null = null;
let fosSettingsLoaded = false;

function fosSettingsPath(): string {
  return path.join(app.getPath("userData"), "founderos-settings.json");
}

async function loadFosSettings(): Promise<void> {
  if (fosSettingsLoaded) return;
  fosSettingsLoaded = true;
  try {
    const raw = await fs.readFile(fosSettingsPath(), "utf8");
    const obj = JSON.parse(raw) as { home?: string };
    if (obj.home) founderOSHomeOverride = obj.home;
  } catch {
    // no settings file yet - fine
  }
}

export async function resolveFounderOSHomeDir(): Promise<string> {
  await loadFosSettings();
  return resolveFounderOSHome();
}

function resolveFounderOSHome(): string {
  const envHome = process.env.FOUNDEROS_HOME;
  if (envHome && existsSync(envHome)) return envHome;
  if (founderOSHomeOverride && existsSync(founderOSHomeOverride)) {
    return founderOSHomeOverride;
  }
  // Dev: the repo root (one level up from desktop/), which holds CLAUDE.md.
  if (!app.isPackaged) {
    const repo = path.resolve(app.getAppPath(), "..");
    if (
      existsSync(path.join(repo, "CLAUDE.md")) ||
      existsSync(path.join(repo, "package.json"))
    ) {
      return repo;
    }
  }
  // Packaged: a real folder the user owns, created on first use.
  const home = path.join(os.homedir(), "FounderOS");
  try {
    mkdirSync(home, { recursive: true });
    return home;
  } catch {
    return os.homedir();
  }
}

// Re-export database functions for use in main process
export { initializeDatabaseSystem, startSync, stopSync };

/**
 * Register the FounderOS window's IPC handlers: only the channels in
 * ipc/registry.ts, each behind the sender check.
 */
export function setupIpcHandlers(): TrustedIpc {
  // The origin the window is meant to be on: the web app's (CR17), or
  // app://localhost while it shows the "can't reach your server" page (D9).
  const ipc = createTrustedIpc(ipcMain, currentWebOrigin);
  try {
    setupWorkerHandlers(ipc); // window.fos.worker: "This Mac" (M06-U05)
  } catch (e) {
    console.error("[ipc] setupWorkerHandlers failed (continuing):", e);
  }
  setupWatchdogIpc(ipc); // the input watchdog's probe answers (W02-24)
  // The window background (W02-18), /connect's Retry (W02-19) and its
  // address form (W15-08).
  setupShellHandlers(ipc, {
    setWindowBackground,
    retryServer: () => loadWebApp(),
    getServer: () => ({ ...resolveServerAddress(process.env, app.getPath("userData")), defaultUrl: defaultApiUrl() }),
    testServer: (url) => testServerAddress(url, serverFetch),
    setServer: async (url) => {
      const saved = writeStoredServer(app.getPath("userData"), url);
      if (!saved.ok) return saved;
      const now = resolveServerAddress(process.env, app.getPath("userData"));
      // FOUNDEROS_API_URL wins over the saved address: say so, change nothing.
      if (now.source === "env") return { ok: true, url: saved.url, active: now.url, envWins: true };
      console.log(`[server] saved ${saved.url}; opening the window on it`);
      const loaded = await reopenOnServer();
      return { ok: true, url: saved.url, active: now.url, envWins: false, loaded };
    },
  });
  console.log("IPC handlers registered");
  return ipc;
}
