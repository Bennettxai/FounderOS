// This Mac's terminal: the fos:local-pty:* handlers (W13-10, D8, CR3).
//
// The local owner, in the FounderOS app on loopback, gets this Mac's shell
// through Electron's PTY, so no host shell is ever on HTTP. Every handler:
//
// 1. the sender check (ipc/sender.ts): the FounderOS window's main frame on
//    the web app's origin, or the BusinessOS desktop window's main frame on
//    the desktop origin (W13's one allowance, for these channels only);
// 2. local operator mode, asked of the server on available and create
//    (operator/operator.ts); input, resize and kill act only on a PTY the
//    same window created;
// 3. no renderer-supplied shell or env: the shell is the user's login shell
//    when /etc/shells lists it and it is zsh, bash, sh or fish, and the env
//    is T-10's (terminals/env.ts: an allowlist plus a strip list, CR41) with
//    nothing from the page;
// 4. cwd must resolve (realpath) inside the home folder.
//
// A window's PTYs end when it navigates, reloads or closes. Input bytes and
// output are never logged.
//
// FounderOS 2.2 (T-12, D46): the PTYs run in the PTY daemon, through the
// core terminals/local-core.ts installs; this contract is unchanged.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TrustedIpc, SenderEventLike } from "../ipc/sender";
import type { PtyCore } from "./pty-manager";
import { loginShellArgs } from "./env";
import { buildSessionEnv } from "../terminals/env";
import { NOT_OPERATOR, workspaceOf } from "../operator/operator";

export const ALLOWED_SHELLS = ["zsh", "bash", "sh", "fish"] as const;
export const MAX_PTYS_PER_WINDOW = 8;
const MAX_INPUT = 64 * 1024;

// The user's login shell, if it is on the allowlist and /etc/shells lists
// it; else /bin/zsh, else /bin/sh.
export function pickLoginShell(opts: { loginShell?: string | null; etcShells: string; exists: (p: string) => boolean }): string {
  const listed = new Set(
    opts.etcShells
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#")),
  );
  const s = opts.loginShell?.trim();
  if (s && path.isAbsolute(s) && listed.has(s) && (ALLOWED_SHELLS as readonly string[]).includes(path.basename(s)) && opts.exists(s)) {
    return s;
  }
  return opts.exists("/bin/zsh") ? "/bin/zsh" : "/bin/sh";
}

export function systemLoginShell(): string {
  let etcShells = "";
  try {
    etcShells = fs.readFileSync("/etc/shells", "utf8");
  } catch {
    /* none: the fallback applies */
  }
  let login: string | null = null;
  try {
    login = os.userInfo().shell;
  } catch {
    login = process.env.SHELL ?? null;
  }
  return pickLoginShell({
    loginShell: login ?? process.env.SHELL,
    etcShells,
    exists: (p) => {
      try {
        fs.accessSync(p, fs.constants.X_OK);
        return true;
      } catch {
        return false;
      }
    },
  });
}

// The shell's environment: T-10's, the one module for every daemon session
// (CR41). `serverEnvKeys` are the key names in the local server's .env.
export function localPtyEnv(shell: string, serverEnvKeys: Iterable<string> = []): Record<string, string> {
  return buildSessionEnv({ parent: process.env, shell, serverEnvKeys });
}

// Resolves a requested cwd; null when it isn't a folder inside home.
export function resolveCwd(requested: unknown, home: string, fallback: string): string | null {
  const realHome = safeRealpath(home);
  if (!realHome) return null;
  const want = requested === undefined || requested === null || requested === "" ? fallback : requested;
  if (typeof want !== "string" || want.includes("\0") || !path.isAbsolute(want)) return null;
  const real = safeRealpath(want);
  if (!real) return null;
  if (real !== realHome && !real.startsWith(realHome + path.sep)) return null;
  try {
    if (!fs.statSync(real).isDirectory()) return null;
  } catch {
    return null;
  }
  return real;
}

function safeRealpath(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

// What a handler needs of the window that sent the message.
export interface PtyOwner {
  id: number;
  send(channel: "fos:local-pty:data" | "fos:local-pty:exit", payload: unknown): void;
  isDestroyed(): boolean;
  on(event: "destroyed" | "did-start-navigation", listener: (...args: unknown[]) => void): unknown;
}

export interface LocalPtyDeps {
  core: PtyCore;
  // Local operator mode for the window that sent this message, in the
  // workspace the call names (null: none named).
  isOperator(event: SenderEventLike, workspace: string | null): Promise<boolean>;
  home: () => string;
  // The default cwd: the FounderOS home folder when it is inside home.
  defaultCwd: () => Promise<string>;
  shell: () => string;
  env: (shell: string) => Record<string, string>;
}

function intIn(v: unknown, lo: number, hi: number, dflt: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : dflt;
  return Math.min(hi, Math.max(lo, n));
}

export function registerLocalPty(ipc: TrustedIpc, deps: LocalPtyDeps): { ownerOf(id: string): number | undefined } {
  const owners = new Map<string, number>(); // pty id -> webContents id
  const perWindow = new Map<number, Set<string>>();
  const watched = new Set<number>();

  const ownerOf = (event: SenderEventLike) => event.sender as unknown as PtyOwner;

  const endWindow = (wcId: number) => {
    for (const id of perWindow.get(wcId) ?? []) {
      deps.core.kill(id);
      owners.delete(id);
    }
    perWindow.delete(wcId);
  };

  const watch = (wc: PtyOwner) => {
    if (watched.has(wc.id)) return;
    watched.add(wc.id);
    wc.on("destroyed", () => {
      endWindow(wc.id);
      watched.delete(wc.id);
    });
    // A reload or a navigation ends the window's shells: the page that
    // opened them is gone.
    wc.on("did-start-navigation", (...args: unknown[]) => {
      const d = args[0] as { isMainFrame?: boolean; isSameDocument?: boolean } | undefined;
      const isMainFrame = d && typeof d === "object" && "isMainFrame" in d ? d.isMainFrame : args[3];
      const isSameDocument = d && typeof d === "object" && "isSameDocument" in d ? d.isSameDocument : args[2];
      if (isMainFrame && !isSameDocument) endWindow(wc.id);
    });
  };

  const owned = (event: SenderEventLike, id: unknown): string => {
    if (typeof id !== "string" || owners.get(id) !== ownerOf(event).id) {
      throw new Error("That terminal isn't open in this window.");
    }
    return id;
  };

  ipc.handle("fos:local-pty:available", async (event, raw) => {
    if (!deps.core.available().available) return false;
    return deps.isOperator(event, workspaceOf(raw));
  });

  ipc.handle("fos:local-pty:create", async (event, raw) => {
    // W12-29: the window's workspace goes to the server's answer, so a demo
    // workspace never gets a PTY (its terminal slug is the scripted fake).
    if (!(await deps.isOperator(event, workspaceOf(raw)))) throw new Error(NOT_OPERATOR);
    const avail = deps.core.available();
    if (!avail.available) throw new Error(avail.reason);
    const wc = ownerOf(event);
    const mine = perWindow.get(wc.id) ?? new Set<string>();
    if (mine.size >= MAX_PTYS_PER_WINDOW) throw new Error(`A window can have at most ${MAX_PTYS_PER_WINDOW} terminals open.`);
    // Only cols, rows and cwd are read. A renderer's shell or env is ignored.
    const o = (raw && typeof raw === "object" ? raw : {}) as { cols?: unknown; rows?: unknown; cwd?: unknown };
    const home = deps.home();
    const cwd = resolveCwd(o.cwd, home, await deps.defaultCwd());
    if (!cwd) throw new Error("A terminal opens only in a folder inside your home folder.");
    const shell = deps.shell();
    let ptyId = "";
    const r = await deps.core.spawn({
      program: shell,
      args: loginShellArgs(shell),
      cwd,
      cols: intIn(o.cols, 2, 500, 80),
      rows: intIn(o.rows, 1, 300, 24),
      env: deps.env(shell),
      onData: (data) => {
        if (ptyId && !wc.isDestroyed()) wc.send("fos:local-pty:data", { id: ptyId, data });
      },
      onExit: (exitCode) => {
        if (!ptyId) return;
        owners.delete(ptyId);
        perWindow.get(wc.id)?.delete(ptyId);
        if (!wc.isDestroyed()) wc.send("fos:local-pty:exit", { id: ptyId, exitCode });
      },
    });
    if (!r.ok) throw new Error(r.error);
    ptyId = r.id;
    owners.set(r.id, wc.id);
    mine.add(r.id);
    perWindow.set(wc.id, mine);
    watch(wc);
    return { id: r.id, shell: path.basename(shell), cwd };
  });

  ipc.handle("fos:local-pty:input", async (event, raw) => {
    const p = (raw ?? {}) as { id?: unknown; data?: unknown };
    const id = owned(event, p.id);
    if (typeof p.data !== "string" || p.data.length > MAX_INPUT) throw new Error("Terminal input must be text, at most 64 KB at a time.");
    deps.core.write(id, p.data);
  });

  ipc.handle("fos:local-pty:resize", async (event, raw) => {
    const p = (raw ?? {}) as { id?: unknown; cols?: unknown; rows?: unknown };
    const id = owned(event, p.id);
    deps.core.resize(id, intIn(p.cols, 2, 500, 80), intIn(p.rows, 1, 300, 24));
  });

  ipc.handle("fos:local-pty:kill", async (event, raw) => {
    const p = (raw ?? {}) as { id?: unknown };
    const id = owned(event, p.id);
    deps.core.kill(id);
    owners.delete(id);
    perWindow.get(ownerOf(event).id)?.delete(id);
  });

  return { ownerOf: (id) => owners.get(id) };
}
