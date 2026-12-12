import { contextBridge, ipcRenderer } from "electron";
import { DESKTOP_INVOKE_CHANNELS } from "../main/ipc/registry";
import type { DesktopTerminalBridge } from "./fos-types";

// The BusinessOS desktop window's preload (W13-09, CR3, W13 §4.2). It runs
// sandboxed and exposes exactly one thing: window.electron.terminal, in
// upstream's shape (frontend/src/lib/services/electron-terminal.service.ts),
// so the desktop's Terminal app finds a local shell. It is a thin adapter
// over the operator-gated fos:local-pty:* channels: main checks that the
// message comes from this window's main frame on the desktop origin, and
// that this is local operator mode, before any PTY starts.
//
// Upstream's `shell` and `env` options are accepted for its shape and
// dropped here; main would ignore them anyway. The FounderOS main window
// never gets window.electron (W01-SEC-05a).

type Channel = (typeof DESKTOP_INVOKE_CHANNELS)[number];

function invoke<T>(channel: Channel, ...args: unknown[]): Promise<T> {
  return ipcRenderer.invoke(channel, ...args) as Promise<T>;
}

type PtyData = { id: string; data: string };
type PtyExit = { id: string; exitCode: number };
const dataListeners = new Set<(p: PtyData) => void>();
const exitListeners = new Set<(p: PtyExit) => void>();
ipcRenderer.on("fos:local-pty:data", (_event, p: PtyData) => {
  if (!p || typeof p.id !== "string" || typeof p.data !== "string") return;
  for (const cb of dataListeners) cb({ id: p.id, data: p.data });
});
ipcRenderer.on("fos:local-pty:exit", (_event, p: PtyExit) => {
  if (!p || typeof p.id !== "string") return;
  for (const cb of exitListeners) cb({ id: p.id, exitCode: Number(p.exitCode) });
});

function message(error: unknown): string {
  const text = String((error as Error)?.message ?? error);
  // Electron prefixes a rejected invoke with its own wording.
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

const terminal: DesktopTerminalBridge = {
  available: async () => {
    try {
      const ok = await invoke<boolean>("fos:local-pty:available");
      return ok ? { available: true } : { available: false, reason: "This Mac's terminal opens only for the install operator, in the FounderOS app on this Mac." };
    } catch (error) {
      return { available: false, reason: message(error) };
    }
  },
  create: async (opts) => {
    try {
      const r = await invoke<{ id: string; shell?: string; cwd?: string }>("fos:local-pty:create", {
        cols: opts?.cols,
        rows: opts?.rows,
        cwd: opts?.cwd,
      });
      return { id: r.id, shell: r.shell, cwd: r.cwd };
    } catch (error) {
      return { error: message(error) };
    }
  },
  input: (id, data) => void invoke("fos:local-pty:input", { id, data }).catch(() => {}),
  resize: (id, cols, rows) => void invoke("fos:local-pty:resize", { id, cols, rows }).catch(() => {}),
  kill: (id) => invoke("fos:local-pty:kill", { id }).catch(() => ({ success: false })),
  // A reload ends the window's shells (main kills them on navigation), so
  // there is never a session to rebind to: the Terminal starts a new one.
  reconnect: async () => ({ alive: false }),
  list: async () => ({ ids: [] }),
  onData: (cb) => {
    dataListeners.add(cb);
    return () => void dataListeners.delete(cb);
  },
  onExit: (cb) => {
    exitListeners.add(cb);
    return () => void exitListeners.delete(cb);
  },
};

contextBridge.exposeInMainWorld("electron", { terminal });
