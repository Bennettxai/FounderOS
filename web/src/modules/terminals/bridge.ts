/**
 * window.fos.term (T-13, spec/v3/workstreams/T-terminals.md §6.2): the
 * Terminals bridge in the FounderOS app. The Electron side is
 * desktop/src/preload/fos-types.ts; the types here mirror it, so web never
 * imports from desktop/. Main checks the sender and local operator mode on
 * every call; outside the app there is no bridge at all.
 */

import type { ImportBridge } from './import/model';

export type TermStatus = 'idle' | 'working' | 'needs_attention' | 'finished' | 'exited';
export type TermEndReason = 'exit' | 'daemon_stopped' | 'killed';

export interface TermSessionInfo {
  id: string;
  pid: number;
  workspaceId: string | null;
  presetId: string | null;
  harnessSessionId: string | null;
  title: string;
  status: TermStatus;
  exited: boolean;
  endedReason: TermEndReason | null;
  exitCode: number | null;
  startedAt: number;
}

export interface TermPresetInfo {
  id: string;
  label: string;
  command: string;
  promptTransport: 'argument' | 'stdin';
  canResume: boolean;
  canFork: boolean;
  installed: boolean | null;
}

export interface TermPort {
  port: number;
  pid: number;
  address: string;
  processName: string;
  sessionId: string;
  workspaceId: string | null;
  label: string | null;
  preview: boolean;
}

export type ScriptPhase = 'setup' | 'teardown' | 'run';

/** fos:scripts:preview: every command exactly, with its phase and the file it came from. */
export interface ScriptPreview {
  sha256: string;
  approved: boolean;
  family: string;
  sources: string[];
  commands: {
    phase: ScriptPhase;
    command: string;
    file: string;
    cwd?: string;
  }[];
  problems: { file: string; reason: string }[];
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
  list(): Promise<TermSessionInfo[]>;
  presets(): Promise<TermPresetInfo[]>;
  /** needsConfirm: the harness now resolves to this realpath; launch again with confirmBinary set to it once the owner confirms (S H5). */
  launch(o: { workspaceId?: string; presetId: string; prompt?: string; cwd?: string; cols?: number; rows?: number; confirmBinary?: string }): Promise<{ sessionId: string; display: string } | { needsConfirm: string; reason: string }>;
  resume(sessionId: string): Promise<{ sessionId: string; display: string }>;
  fork(sessionId: string): Promise<{ sessionId: string; display: string }>;
  ports: {
    list(workspaceId?: string): Promise<TermPort[]>;
    visible(visible: boolean): Promise<void>;
    kill(pid: number): Promise<{ killed: number; command: string }>;
  };
  quitCompletely(): Promise<void>;
  /** T-25, T-38: main's worktree side. Absent in an older app. */
  worktrees?: {
    /** Move to cloud: the workspace's unpushed commits and changed files. */
    pending(workspaceId: string): Promise<{ changedFiles: number; unpushedCommits: number }>;
    /** Pull to local: fetch the branch and check it out in the project's checkout or a new worktree. */
    pull(o: { projectId: string; branch: string; into: 'checkout' | 'worktree' }): Promise<{ ok: true; workspace: unknown } | { ok: false; reason: string }>;
  };
  /** T-27: a project's scripts, shown before they first run; approval is by the commands' SHA-256. */
  scripts?: {
    preview(projectId: string): Promise<ScriptPreview>;
    approve(projectId: string, sha256: string): Promise<unknown>;
    run(workspaceId: string, phase: ScriptPhase): Promise<{ ok: true; sessionId: string } | { ok: false; reason: string; sha256: string }>;
  };
  /** Q-T-8: register this Mac's own_machine row for the window's workspace (main keeps the id). */
  registerMachine?(): Promise<{ ok: true }>;
  /** T-41: "Import from other tools" (operator only). A K10 preview with rows to tick; commit sends row ids only. Absent in an older app. */
  import?: ImportBridge;
  onOutput(cb: (e: { id: string; seq: number; data: string }) => void): () => void;
  onExit(cb: (e: { id: string; code: number | null; reason: TermEndReason }) => void): () => void;
  onStatus(cb: (e: { id: string; status: TermStatus; at: number }) => void): () => void;
  onNotice(cb: (e: { id: string; notice: string }) => void): () => void;
  onPorts(cb: (ports: TermPort[]) => void): () => void;
}

/** window.fos.term in the FounderOS app, else null. */
export function termBridge(): FosTerm | null {
  const t = (globalThis as { fos?: { term?: FosTerm } }).fos?.term;
  return t && typeof t === 'object' && typeof t.open === 'function' ? t : null;
}

/** Copy the page and the tests read (exact strings). */
export const TERM_COPY = {
  localElsewhere: 'Local terminals open in the FounderOS app on this Mac.',
  ended: 'The program ended.',
  daemonStopped: 'This terminal ended when the terminal service stopped.',
  openNewShell: 'Open new shell',
  onlyThisMac: 'Only on this Mac',
  slowShell: 'The shell is slow to start.',
  copied: 'Context copied',
  /** compute.NoTmuxNotice, the first frame of a cloud stream on a machine without tmux (T-37, Q-T-10). */
  noTmux: '\r\nThis machine has no tmux, so if the connection drops this terminal ends.\r\n',
  cloudDropped: 'The connection dropped, and this machine has no tmux, so the terminal ended.',
  reconnecting: 'Reconnecting to the same shell...',
} as const;

export const STATUS_LABEL: Record<TermStatus, string> = {
  idle: 'Idle',
  working: 'Working',
  needs_attention: 'Needs attention',
  finished: 'Finished',
  exited: 'Ended',
};

/** Status dots: tokens only. */
export const STATUS_DOT: Record<TermStatus, string> = {
  idle: 'bg-g-muted',
  working: 'bg-g-accent',
  needs_attention: 'bg-g-warn',
  finished: 'bg-g-ok',
  exited: 'bg-g-dim',
};
