// Shared launch for the packaged specs (d9, signin, icon, packaged): the
// FounderOS.app `npm run make` built (out/FounderOS-<platform>-<arch>, or
// FOS_PACKAGED_APP), run as the inspectable test copy (test-copy.ts) with
// FOS_HIDE_WINDOW=1, a temporary profile and home folder, and none of the
// developer's FounderOS variables.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron, type ElectronApplication } from "@playwright/test";
import { inspectableCopy } from "./test-copy";
import { interceptFileChoosers } from "../file-chooser";

export const desktopDir = path.resolve(__dirname, "../../..");
export const target = `${process.platform}-${process.arch}`;
export const appBundle = process.env.FOS_PACKAGED_APP || path.join(desktopDir, "out", `FounderOS-${target}`, "FounderOS.app");
export const shippedExecutable = path.join(appBundle, "Contents", "MacOS", "FounderOS");
export const resourcesDir = path.join(appBundle, "Contents", "Resources");

export function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `fos-pkg-${prefix}-`));
}

export async function packagedExecutable(): Promise<string> {
  if (!fs.existsSync(shippedExecutable)) {
    throw new Error(`No packaged app at ${appBundle}. Build it with npm run make (or npm run package).`);
  }
  return inspectableCopy(appBundle);
}

export interface Launched {
  app: ElectronApplication;
  userData: string;
  logs: string[];
}

export async function launchPackaged(env: Record<string, string>, opts: { userData?: string } = {}): Promise<Launched> {
  const executable = await packagedExecutable();
  const userData = opts.userData ?? tempDir("profile");
  const home = tempDir("home");
  const baseEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    // The test decides these; inherited values would hide what it checks.
    if (
      key.startsWith("FOUNDEROS_") ||
      key.startsWith("OPTIMAL_") ||
      ["FOS_WEB_URL", "FOS_WEB_PORT", "FOS_RENDERER_DIR", "FOS_WEB_DIR", "DATABASE_URL", "CONNECTOR_KEY", "ELECTRON_RUN_AS_NODE"].includes(key)
    ) {
      continue;
    }
    baseEnv[key] = value;
  }
  const app = await electron.launch({
    executablePath: executable,
    args: [],
    env: {
      ...baseEnv,
      FOUNDEROS_USER_DATA_DIR: userData,
      FOUNDEROS_HOME: home,
      FOUNDEROS_NO_GLOBAL_SHORTCUTS: "1",
      FOS_HIDE_WINDOW: "1",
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

export interface D9Diagnostics {
  mainWindowId(): number;
  webTarget(): { kind: string; baseUrl: string };
  serverProblem(): { reason: string; error: string; server: string } | null;
  backendStatus(): { mode: string; state: string; reason?: string; url: string } | null;
}

export function diag<T>(app: ElectronApplication, fn: (d: D9Diagnostics) => T): Promise<T> {
  return app.evaluate((_e, src) => {
    const d = (globalThis as unknown as { __fosMainDiagnostics: D9Diagnostics }).__fosMainDiagnostics;
    return new Function("d", `return (${src})(d)`)(d);
  }, fn.toString()) as Promise<T>;
}

/** The main window's current URL, read through main (survives renderer swaps). */
export function mainUrl(app: ElectronApplication): Promise<string> {
  return app.evaluate(({ BrowserWindow }) => {
    const d = (globalThis as unknown as { __fosMainDiagnostics: D9Diagnostics }).__fosMainDiagnostics;
    return BrowserWindow.fromId(d.mainWindowId())!.webContents.getURL();
  });
}
