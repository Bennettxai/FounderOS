// Shared set-up for S's hidden Electron suites (s22-harness, s22-daemon,
// s22-import-canary). Every app is launched through helpers.ts (hidden,
// temporary profile), against S's stub server, with the PTY daemon's socket
// in a temporary run folder. HOME is moved to a fixture home inside the
// running main process (process.env.HOME), never in Chromium's launch env,
// so nothing reads the owner's real dot folders and no keychain is asked
// about a home that isn't the owner's.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, type ElectronApplication, type Page } from "@playwright/test";
import { launch, tempDir } from "../../electron/helpers";
import { secretFile } from "../../electron/w13-stubs";
import { s22Stub, S22_WORKSPACE, type S22Stub } from "./stub";

export const FAKE_HARNESS = path.join(__dirname, "harness", "fake-harness");

export interface S22App {
  app: ElectronApplication;
  page: Page;
  logs: string[];
  stub: S22Stub;
  socket: string;
  home: string;
  bin: string;
  secret: string;
  close(): Promise<void>;
}

/** A temporary bin folder with the fake harness under each name. */
export function fakeBin(names: string[]): string {
  const bin = fs.realpathSync(tempDir("s22-bin"));
  for (const n of names) {
    fs.copyFileSync(FAKE_HARNESS, path.join(bin, n));
    fs.chmodSync(path.join(bin, n), 0o755);
  }
  return bin;
}

/** A fixture home with the worktrees folder T's cwd rule registers. */
export function fixtureHome(): string {
  const home = fs.realpathSync(tempDir("s22-home"));
  fs.mkdirSync(path.join(home, "FounderOS", "worktrees"), { recursive: true });
  return home;
}

export function worktree(home: string, name: string): string {
  const p = path.join(home, "FounderOS", "worktrees", "app", name);
  fs.mkdirSync(p, { recursive: true });
  return p;
}

export async function startS22(o: { env?: Record<string, string>; home?: string; bin?: string; socket?: string; workspace?: string } = {}): Promise<S22App> {
  const s = secretFile();
  const stub = await s22Stub(s.secret);
  const home = o.home ?? fixtureHome();
  const bin = o.bin ?? fakeBin([]);
  const socket = o.socket ?? path.join(fs.realpathSync(tempDir("s22-run")), "pty.sock");
  const { app, logs } = await launch({
    FOS_WEB_URL: `${stub.url}/`,
    FOUNDEROS_API_URL: stub.url,
    FOS_OPERATOR_SECRET_FILE: s.file,
    FOS_PTY_DAEMON_SOCKET: socket,
    FOS_WORKTREES_DIR: path.join(home, "FounderOS", "worktrees"),
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
    ...o.env,
  });
  await expect.poll(() => app.windows().some((w) => w.url().startsWith(stub.url)), { timeout: 20_000 }).toBe(true);
  const page = app.windows().find((w) => w.url().startsWith(stub.url))!;
  await page.waitForLoadState("domcontentloaded");
  // HOME moves to the fixture before anything local runs (the daemon starts on first need).
  await app.evaluate(({ session }, a) => {
    process.env.HOME = a.home;
    return session.defaultSession.cookies.set({ url: a.url, name: "fos_session", value: "s22-session" });
  }, { home, url: stub.url });
  await page.evaluate((ws) => localStorage.setItem("fos-workspace-id", ws), o.workspace ?? S22_WORKSPACE);
  return {
    app,
    page,
    logs,
    stub,
    socket,
    home,
    bin,
    secret: s.secret,
    close: async () => {
      try {
        await page.evaluate(() => (globalThis as unknown as { fos: { term: { quitCompletely(): Promise<void> } } }).fos.term.quitCompletely()).catch(() => undefined);
      } finally {
        await app.close().catch(() => undefined);
        stopDaemonAt(socket);
        await stub.close();
      }
    },
  };
}

/** Stop the daemon listening on this socket (found by lsof, so nothing else is touched). */
export function stopDaemonAt(socket: string): void {
  for (const p of daemonPids(socket)) {
    try {
      process.kill(p, "SIGTERM");
    } catch {
      /* gone */
    }
  }
}

export function daemonPids(socket: string): number[] {
  try {
    const pids = execFileSync("lsof", ["-t", socket], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim().split("\n").map(Number).filter((p) => p > 0);
    return pids.filter((p) => {
      try {
        return execFileSync("ps", ["-o", "command=", "-p", String(p)], { stdio: ["ignore", "pipe", "ignore"] }).toString().includes("pty-daemon");
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
}

/** Files the fake harness wrote under `dir/.s22-out`, by extension. */
export function harnessOutputs(dir: string): { argv: string[]; env: string[] } {
  const out = path.join(dir, ".s22-out");
  if (!fs.existsSync(out)) return { argv: [], env: [] };
  const names = fs.readdirSync(out);
  return {
    argv: names.filter((n) => n.endsWith(".argv")).map((n) => path.join(out, n)),
    env: names.filter((n) => n.endsWith(".env")).map((n) => path.join(out, n)),
  };
}

/** The NUL-separated argv the fake harness recorded. */
export function readArgv(file: string): string[] {
  const t = fs.readFileSync(file, "utf8");
  return t === "" ? [] : t.slice(0, -1).split("\0");
}

export type TermApi = {
  launch(o: { presetId: string; prompt?: string; cwd?: string; workspaceId?: string }): Promise<{ sessionId: string; display: string }>;
  resume(id: string): Promise<{ sessionId: string }>;
  fork(id: string): Promise<{ sessionId: string }>;
  open(o: { cols: number; rows: number; cwd?: string }): Promise<{ sessionId: string }>;
  attach(id: string): Promise<{ snapshot: string; seq: number }>;
  input(id: string, d: string): Promise<void>;
  kill(id: string): Promise<void>;
  list(): Promise<{ id: string; pid: number; exited: boolean }[]>;
  onOutput(cb: (e: { id: string; data: string }) => void): () => void;
  import: { preview(): Promise<unknown>; commit(ids: string[]): Promise<unknown> };
  scripts: { preview(p: string): Promise<{ sha256: string }>; approve(p: string, sha: string): Promise<unknown>; run(w: string, phase: string): Promise<unknown> };
};

/** Calls window.fos.term in the page; resolves to {ok, value} or {ok: false, error}. */
export async function term<T>(page: Page, fn: string, args: unknown[] = []): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  return page.evaluate(
    async ({ fn, args }) => {
      const t = (globalThis as unknown as { fos: { term: Record<string, unknown> } }).fos.term;
      const parts = fn.split(".");
      let target: unknown = t;
      let self: unknown = t;
      for (const p of parts) {
        self = target;
        target = (target as Record<string, unknown>)[p];
      }
      try {
        const value = await (target as (...a: unknown[]) => Promise<unknown>).apply(self, args);
        return { ok: true as const, value: value as never };
      } catch (e) {
        return { ok: false as const, error: String((e as Error).message) };
      }
    },
    { fn, args },
  );
}

/** Calls a live ipcMain handler with a subframe sender, as an iframe would; resolves to the error or "ran". */
export async function asSubframe(app: ElectronApplication, channel: string, raw: unknown, url: string): Promise<string> {
  return app.evaluate(
    async ({ ipcMain }, a) => {
      const h = (ipcMain as unknown as { _invokeHandlers: Map<string, (e: unknown, ...x: unknown[]) => unknown> })._invokeHandlers.get(a.channel);
      if (!h) return "no handler";
      try {
        await h({ senderFrame: { url: a.url }, sender: { id: 99_999, mainFrame: { url: a.url } } }, a.raw);
        return "ran";
      } catch (e) {
        return String((e as Error).message);
      }
    },
    { channel, raw, url },
  );
}

export const realHome = os.homedir();
