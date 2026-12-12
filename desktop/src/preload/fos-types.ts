// The W13 additions to window.fos (spec/v2/workstreams/W13-desktop-canopy.md
// §6), as types only, so the web app and the tests can share them.
//
// - openDesktop: open or focus the BusinessOS desktop's window, optionally
//   on one module window (?open=) and app (?app=).
// - openCanopy: open or focus Canopy's window for a workspace.
// - local: This Mac's terminal and files (Compute's This Mac target). Every
//   call is checked in main: the sender (the FounderOS window's main frame)
//   and local operator mode (GET /api/v1/fos/local/operator, W01-SEC-07a).
//   There is no shell or env parameter: main picks the user's login shell
//   from a fixed list and builds the environment itself.

export interface FosLocalPty {
  available(): Promise<boolean>;
  create(o: { cols: number; rows: number; cwd?: string }): Promise<{ id: string }>;
  input(id: string, data: string): Promise<void>;
  resize(id: string, cols: number, rows: number): Promise<void>;
  kill(id: string): Promise<void>;
  onData(cb: (e: { id: string; data: string }) => void): () => void;
  onExit(cb: (e: { id: string; exitCode: number }) => void): () => void;
}

export interface FosLocalFsEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
}

export type FosLocalFsRead = { text: string; etag: string; size: number } | { error: "too_large" | "binary"; size: number };
export type FosLocalFsWrite = { etag: string; size: number } | { error: "file_changed"; currentEtag: string };

export interface FosLocalFs {
  root(): Promise<{ root: string; name: string }>;
  list(path: string): Promise<{ path: string; items: FosLocalFsEntry[] }>;
  read(path: string): Promise<FosLocalFsRead>;
  write(path: string, text: string, etag: string): Promise<FosLocalFsWrite>;
}

export interface FosW13Bridge {
  openDesktop(module?: string, app?: string): Promise<void>;
  openCanopy(workspaceId: string): Promise<void>;
  local?: { pty: FosLocalPty; fs: FosLocalFs };
}

// The desktop window's window.electron.terminal: upstream's shape
// (frontend/src/lib/services/electron-terminal.service.ts), over
// fos:local-pty:*. shell and env are accepted for that shape and ignored.
export interface DesktopTerminalBridge {
  available(): Promise<{ available: boolean; reason?: string }>;
  create(opts?: { cols?: number; rows?: number; cwd?: string; shell?: string; env?: Record<string, string> }): Promise<{
    id?: string;
    shell?: string;
    cwd?: string;
    warning?: string;
    error?: string;
  }>;
  input(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  kill(id: string): Promise<unknown>;
  reconnect(id: string): Promise<{ alive: boolean; shell?: string; buffer?: string }>;
  list(): Promise<{ ids: string[] }>;
  onData(cb: (p: { id: string; data: string }) => void): () => void;
  onExit(cb: (p: { id: string; exitCode: number }) => void): () => void;
}

// window.fos.term (T-13, spec/v3/workstreams/T-terminals.md §6.2):
// Terminals on the PTY daemon. Every call is checked in main (the sender and
// local operator mode). There is no shell, env or path-outside-home
// parameter; launches name a preset id.
export type FosTermStatus = "idle" | "working" | "needs_attention" | "finished" | "exited";
export type FosTermEndReason = "exit" | "daemon_stopped" | "killed";

export interface FosTermSession {
  id: string;
  pid: number;
  workspaceId: string | null;
  presetId: string | null;
  harnessSessionId: string | null;
  title: string;
  status: FosTermStatus;
  exited: boolean;
  endedReason: FosTermEndReason | null;
  exitCode: number | null;
  startedAt: number;
}

export interface FosTermPreset {
  id: string;
  label: string;
  command: string;
  promptTransport: "argument" | "stdin";
  canResume: boolean;
  canFork: boolean;
  /** null: unknown (main couldn't check). */
  installed: boolean | null;
}

export interface FosTermPort {
  port: number;
  pid: number;
  address: string;
  processName: string;
  sessionId: string;
  workspaceId: string | null;
  label: string | null;
  preview: boolean;
}

export type FosImportSkipReason =
  | "deleted" | "archived" | "detached" | "outside_home" | "not_git" | "bypass_flag"
  | "never_read" | "parse_error" | "cli_unavailable" | "locked" | "unreadable";

export interface FosImportPreview {
  sources: { source: string; found: { projects: number; workspaces: number; presets: number }; skipped: { reason: FosImportSkipReason }[] }[];
}

export interface FosImportRow {
  id: string;
  kind: "project" | "workspace" | "preset";
  source: string;
  label: string;
  detail: string;
  checked: boolean;
  reason?: FosImportSkipReason;
  untracked?: boolean; // found only on disk, unticked (CR76)
  project?: string;
  commands?: { phase: "setup" | "teardown" | "run"; command: string; file: string; cwd?: string }[];
}

export interface FosTerm {
  available(): Promise<{ ok: boolean; reason?: string }>;
  open(o: { workspaceId?: string; cwd?: string; cols: number; rows: number }): Promise<{ sessionId: string }>;
  attach(sessionId: string): Promise<{ snapshot: string; seq: number }>;
  detach(sessionId: string): Promise<void>;
  input(sessionId: string, data: string): Promise<void>;
  resize(sessionId: string, cols: number, rows: number): Promise<void>;
  focus(sessionId: string): Promise<void>;
  kill(sessionId: string): Promise<void>;
  list(): Promise<FosTermSession[]>;
  presets(): Promise<FosTermPreset[]>;
  /**
   * A harness whose binary now resolves to a file this Mac hasn't confirmed
   * answers needsConfirm with that realpath; launching again with
   * confirmBinary set to it confirms it (S H5).
   */
  launch(o: { workspaceId?: string; presetId: string; prompt?: string; cwd?: string; cols?: number; rows?: number; confirmBinary?: string }): Promise<{ sessionId: string; display: string } | { needsConfirm: string; reason: string }>;
  resume(sessionId: string): Promise<{ sessionId: string; display: string }>;
  fork(sessionId: string): Promise<{ sessionId: string; display: string }>;
  ports: {
    list(workspaceId?: string): Promise<FosTermPort[]>;
    visible(visible: boolean): Promise<void>;
    kill(pid: number): Promise<{ killed: number; command: string }>;
  };
  quitCompletely(): Promise<void>;
  // T-24, T-25, T-27: Electron main checks the folder, makes the worktree,
  // resolves the scripts and records rows in Go; operator only.
  projects: {
    add(o: { path: string; name?: string }): Promise<unknown>;
  };
  worktrees: {
    create(o: { projectId: string; kind?: "worktree" | "session" | "local"; title?: string; base?: string }): Promise<unknown>;
    archive(workspaceId: string): Promise<{ ok: true; teardownSession: string | null } | { ok: false; needs: "approve_teardown"; sha256: string; commands: string[] } | { ok: false; reason: string }>;
    restore(workspaceId: string): Promise<unknown>;
    remove(workspaceId: string, confirmed?: boolean): Promise<{ ok: true } | { ok: false; needs: "confirm"; changedFiles: number; unpushedCommits: number } | { ok: false; reason: string }>;
    // T-38: Move to cloud's count of unpushed commits and changed files.
    pending(workspaceId: string): Promise<{ changedFiles: number; unpushedCommits: number }>;
    // T-38: Pull to local: fetch the branch and check it out in the
    // project's checkout or a new worktree; answers the workspace row.
    pull(o: { projectId: string; branch: string; into: "checkout" | "worktree" }): Promise<{ ok: true; workspace: unknown } | { ok: false; reason: string }>;
  };
  scripts: {
    preview(projectId: string): Promise<{
      sha256: string;
      approved: boolean;
      family: string;
      sources: string[];
      commands: { phase: "setup" | "teardown" | "run"; command: string; file: string; cwd?: string }[];
      problems: { file: string; reason: string }[];
    }>;
    approve(projectId: string, sha256: string): Promise<unknown>;
    run(workspaceId: string, phase: "setup" | "teardown" | "run"): Promise<{ ok: true; sessionId: string } | { ok: false; reason: string; sha256: string }>;
  };
  // Q-T-8: registers this Mac's own_machine row for the window's workspace
  // on the first Terminals open (operator only). The id stays in main.
  registerMachine(): Promise<{ ok: true }>;
  // T-41: "Import from other tools" (operator only). The preview is K10's
  // plus rows to tick; commit sends row ids, never records or paths.
  import: {
    preview(): Promise<{ preview: FosImportPreview; rows: FosImportRow[] }>;
    // restored: projects removed from Terminals that this import brought back (CR82).
    commit(rowIds: string[]): Promise<{ created: Record<string, number>; updated: Record<string, number>; restored: Record<string, number>; skipped: number }>;
  };
  onOutput(cb: (e: { id: string; seq: number; data: string }) => void): () => void;
  onExit(cb: (e: { id: string; code: number | null; reason: FosTermEndReason }) => void): () => void;
  onStatus(cb: (e: { id: string; status: FosTermStatus; at: number }) => void): () => void;
  onNotice(cb: (e: { id: string; notice: string }) => void): () => void;
  onPorts(cb: (ports: FosTermPort[]) => void): () => void;
}
