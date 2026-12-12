// Every IPC channel the FounderOS window may use (W01-SEC-05a, 05e).
//
// The preload (src/preload/index.ts) can reach only these, and main registers
// only these, each through ipc/sender.ts's sender check. Upstream's
// `window.electron` bridge and its ~120 handlers are gone (FounderOS 2.1,
// CR3): the web app never called them. A new channel is added here, in the
// preload and in its handler in the same commit; registry.test.ts and the
// Electron smoke test fail on any drift.
//
// Pure data: imported by the preload, which runs sandboxed.

// ipcRenderer.invoke -> ipcMain.handle
export const FOS_INVOKE_CHANNELS = [
  // window.fos.worker (M06-U05), macOS only
  "worker:install-local",
  "worker:register-local",
  "worker:status",
  "worker:uninstall",
  // window.fos.setWindowBackground (W02-18): the ground's --g-bg
  "shell:set-window-background",
  // window.fos.server.retry (W02-19): the /connect page's Retry
  "shell:server-retry",
  // window.fos.server.get, set and test (W15-08): the /connect page's
  // address form
  "shell:server-get",
  "shell:server-set",
  "shell:server-test",
  // window.fos.openDesktop and openCanopy (W13-08): open or focus the
  // BusinessOS desktop's window and Canopy's window
  "fos:open-desktop",
  "fos:open-canopy",
  // window.fos.local.pty (W13-10): This Mac's terminal, operator only. The
  // desktop window's terminal-only preload (preload/desktop.ts) reaches
  // these five too, and nothing else (sender.ts, W13's one allowance).
  "fos:local-pty:available",
  "fos:local-pty:create",
  "fos:local-pty:input",
  "fos:local-pty:resize",
  "fos:local-pty:kill",
  // window.fos.local.fs (W13-19): This Mac's editor, operator only, rooted
  // at the FounderOS home folder
  "fos:local-fs:root",
  "fos:local-fs:list",
  "fos:local-fs:read",
  "fos:local-fs:write",
  // window.fos.browserLocal.clearData (S-E-01, Q-S-3): Settings' "Clear
  // local browser data", operator only. The partition is S's
  // security/browser-local-main.ts.
  "fos:browser-local:clear-data",
  // window.fos.browserView (C-52, 2.2): browser_local windows on the canvas,
  // operator only. Each canvas window's WebContentsView is made by S's
  // createLocalBrowserView; main shows one at a time at the frame's bounds.
  "fos:browser-view:open",
  "fos:browser-view:bounds",
  "fos:browser-view:hide",
  "fos:browser-view:capture",
  "fos:browser-view:close",
  // window.fos.term (T-13, 2.2): Terminals on the PTY daemon, operator only.
  // Never reachable from the desktop window (its allowance is
  // fos:local-pty:* only).
  "fos:term:available",
  "fos:term:open",
  "fos:term:attach",
  "fos:term:detach",
  "fos:term:input",
  "fos:term:resize",
  "fos:term:focus",
  "fos:term:kill",
  "fos:term:list",
  "fos:term:presets",
  "fos:term:launch",
  "fos:term:resume",
  "fos:term:fork",
  "fos:term:ports-list",
  "fos:term:ports-visible",
  "fos:term:ports-kill",
  "fos:term:quit-completely",
  // window.fos.term.import (T-41): "Import from other tools", operator
  // only; main reads through S's guard and the renderer gets a preview.
  "fos:import:preview",
  "fos:import:commit",
  // window.fos.term.registerMachine (Q-T-8): registers this Mac's
  // own_machine row on the first Terminals open, operator only; the id
  // stays in main.
  "fos:machine:ensure",
  // window.fos.term.projects, .worktrees and .scripts (T-24, T-25, T-27):
  // operator only; main does the disk side and records rows in Go.
  "fos:projects:add",
  "fos:worktrees:create",
  "fos:worktrees:archive",
  "fos:worktrees:restore",
  "fos:worktrees:remove",
  "fos:worktrees:pending",
  "fos:worktrees:pull",
  "fos:scripts:preview",
  "fos:scripts:approve",
  "fos:scripts:run",
] as const;

// ipcRenderer.send -> ipcMain.on
export const FOS_SEND_CHANNELS = [
  // The input watchdog's probe answer (W02-24): the page's input counter.
  "watchdog:ack",
] as const;

// webContents.send -> ipcRenderer.on: what main pushes to a window.
export const FOS_EVENT_CHANNELS = [
  // The input watchdog's probe (W02-24).
  "watchdog:probe",
  // A local PTY's output and exit (W13-10), only to the window that made it.
  "fos:local-pty:data",
  "fos:local-pty:exit",
  // Terminals (T-13): output to the windows attached to a session, its exit,
  // status changes, pane notices and port changes.
  "fos:term:output",
  "fos:term:exit",
  "fos:term:status",
  "fos:term:notice",
  "fos:term:ports",
] as const;

// The channels the desktop window's preload (preload/desktop.ts) may use:
// the local PTY only (W13-09, CR3).
export const DESKTOP_INVOKE_CHANNELS = [
  "fos:local-pty:available",
  "fos:local-pty:create",
  "fos:local-pty:input",
  "fos:local-pty:resize",
  "fos:local-pty:kill",
] as const;
export const DESKTOP_EVENT_CHANNELS = ["fos:local-pty:data", "fos:local-pty:exit"] as const;

// The prefix of the one channel family the desktop window may send on.
export const LOCAL_PTY_PREFIX = "fos:local-pty:";

export type FosInvokeChannel = (typeof FOS_INVOKE_CHANNELS)[number];
export type FosSendChannel = (typeof FOS_SEND_CHANNELS)[number];

export function isRegisteredChannel(channel: string): boolean {
  return (
    (FOS_INVOKE_CHANNELS as readonly string[]).includes(channel) ||
    (FOS_SEND_CHANNELS as readonly string[]).includes(channel)
  );
}
