// fos:term:* (T-13, T §6.2): the Terminals page's and terminal windows'
// way to the PTY daemon. The renderer never sees the socket.
//
// Every handler:
// 1. the sender check (ipc/sender.ts, W01-SEC-05e): the FounderOS window's
//    main frame on the web app's origin. A webview, a subframe or the
//    BusinessOS desktop window is refused (the desktop window's one
//    allowance is fos:local-pty:* only);
// 2. local operator mode, asked of the server on every call for the
//    window's workspace (W13 §4.2, 2.1 CR4);
// 3. no shell, no env and no path outside home is ever accepted from the
//    renderer: a cwd must realpath inside home and pass S's checkShellCwd
//    (never ~/FounderOS/run, ~/.ssh or ~/Library); launches name a preset
//    id and pass S's harness policy.
//
// Sessions outlive windows (T-05): a window that closes or navigates is
// detached from its sessions, which keep running.

import fs from "node:fs";
import path from "node:path";
import type { SenderEventLike, TrustedIpc } from "../ipc/sender";
import { NOT_OPERATOR, workspaceOf } from "../operator/operator";
import { resolveCwd } from "../terminal/local-pty";
import type { EndReason, Sink, TerminalEngine } from "./engine";
import type { WorkspaceVars } from "./env";
import { checkShellCwd } from "../security/harness-policy";
import { harnessesEnabled, HARNESSES_OFF, planLaunch, refusalReason } from "./harness/launch";
import type { HarnessAudit, HarnessPolicy } from "./harness/policy";
import { forkPlan, resumePlan } from "./harness/resume";
import type { DetectedPort, PortPoller } from "./ports/scanner";
import { SEED_PRESETS, type Preset } from "./presets";

/** A launch refused because the harness now resolves to a file this Mac hasn't confirmed (S H5). */
export class NeedsConfirmError extends Error {
  constructor(
    message: string,
    readonly realpath: string,
  ) {
    super(message);
  }
}

export const TERM_EVENTS = ["fos:term:output", "fos:term:exit", "fos:term:status", "fos:term:notice", "fos:term:ports"] as const;
export type TermEvent = (typeof TERM_EVENTS)[number];

/** What a handler needs of the window that sent the message. */
export interface TermWindow {
  id: number;
  send(channel: TermEvent, payload: unknown): void;
  isDestroyed(): boolean;
  on(event: "destroyed" | "did-start-navigation", listener: (...args: unknown[]) => void): unknown;
}

export interface TermIpcDeps {
  engine: TerminalEngine;
  isOperator(event: SenderEventLike, workspace: string | null): Promise<boolean>;
  home: () => string;
  defaultCwd: () => Promise<string>;
  loginShell: () => string;
  env: Record<string, string | undefined>;
  /** S's modules; null until they are in the build (every launch is then refused). */
  policy: () => HarnessPolicy | null;
  /**
   * Launch and refusal events and this Mac's binary pins, in Go (S H5,
   * H11). Absent in unit tests; then nothing is recorded or pinned.
   */
  audit?: () => HarnessAudit | null;
  /**
   * A session opened from a window: main records it in Go (fos_term_sessions)
   * for the window's workspace, so its status changes go out as K7's
   * terminal.status on the workspace stream (T-36).
   */
  opened?: (sessionId: string, workspace: string | null, o: { title: string; termWorkspaceId: string | null; harnessSessionId: string | null }) => void;
  /** Before a launch: refresh what S's cwd rule treats as registered places. */
  beforeLaunch?: (workspaceId: string | null) => Promise<void>;
  /** Presets main may launch: the seeds, plus the workspace's own when Go serves them. */
  presets: () => Preset[];
  ports?: PortPoller;
  lastPorts?: () => DetectedPort[];
  /** Whether a preset's command is on this Mac (for "Not installed"); display only. */
  installed?: (command: string) => boolean;
  newUuid: () => string;
}

const MAX_INPUT = 64 * 1024;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function int(v: unknown, lo: number, hi: number, d: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : d;
  return Math.min(hi, Math.max(lo, n));
}

export interface TermIpcHandle {
  /** How many windows are attached to a session (tests). */
  windowsAttached(id: string): number;
  /** Send the port list to the windows that show ports. */
  broadcastPorts(ports: DetectedPort[]): void;
}

export function registerTermIpc(ipc: TrustedIpc, deps: TermIpcDeps): TermIpcHandle {
  const { engine } = deps;
  // window id -> session id -> its sink
  const attached = new Map<number, Map<string, Sink>>();
  const watched = new Set<number>();
  const statusWindows = new Map<number, TermWindow>();
  const portWindows = new Set<number>();

  const win = (e: SenderEventLike) => e.sender as unknown as TermWindow;
  const send = (w: TermWindow, ch: TermEvent, p: unknown) => {
    if (!w.isDestroyed()) w.send(ch, p);
  };

  const detachWindow = (wcId: number) => {
    for (const [sid, sink] of attached.get(wcId) ?? []) engine.detach(sid, sink);
    attached.delete(wcId);
    statusWindows.delete(wcId);
    portWindows.delete(wcId);
    deps.ports?.setVisible(portWindows.size > 0);
  };

  const watch = (w: TermWindow) => {
    statusWindows.set(w.id, w);
    if (watched.has(w.id)) return;
    watched.add(w.id);
    w.on("destroyed", () => {
      detachWindow(w.id);
      watched.delete(w.id);
    });
    w.on("did-start-navigation", (...args: unknown[]) => {
      const d = args[0] as { isMainFrame?: boolean; isSameDocument?: boolean } | undefined;
      const isMainFrame = d && typeof d === "object" && "isMainFrame" in d ? d.isMainFrame : args[3];
      const isSameDocument = d && typeof d === "object" && "isSameDocument" in d ? d.isSameDocument : args[2];
      // The page is gone; its sessions run on (T-05).
      if (isMainFrame && !isSameDocument) detachWindow(w.id);
    });
  };

  engine.onStatus((e) => {
    for (const w of statusWindows.values()) send(w, "fos:term:status", { id: e.sessionId, status: e.status, at: e.at });
  });
  engine.onNotice((e) => {
    for (const w of statusWindows.values()) send(w, "fos:term:notice", { id: e.sessionId, notice: e.notice });
  });

  /** The operator check, on every call. */
  const operator = async (event: SenderEventLike, raw: unknown) => {
    if (!(await deps.isOperator(event, workspaceOf(raw)))) throw new Error(NOT_OPERATOR);
    watch(win(event));
  };
  const sessionId = (raw: unknown): string => {
    const id = raw && typeof raw === "object" ? (raw as { id?: unknown }).id : undefined;
    if (typeof id !== "string" || !ID.test(id)) throw new Error("That terminal isn't running.");
    return id;
  };

  const cwdFor = async (raw: unknown): Promise<string> => {
    const want = raw && typeof raw === "object" ? (raw as { cwd?: unknown }).cwd : undefined;
    const cwd = resolveCwd(want, deps.home(), await deps.defaultCwd());
    if (!cwd) throw new Error("A terminal opens only in a folder inside your home folder.");
    return cwd;
  };

  const workspaceVars = (cwd: string): WorkspaceVars => ({ rootPath: cwd, name: path.basename(cwd), path: cwd });

  ipc.handle("fos:term:available", async (event, raw) => {
    const a = engine.available();
    if (!a.ok) return { ok: false, reason: a.reason };
    if (!(await deps.isOperator(event, workspaceOf(raw)))) return { ok: false, reason: "Local terminals open in the FounderOS app on this Mac." };
    return { ok: true };
  });

  ipc.handle("fos:term:open", async (event, raw) => {
    await operator(event, raw);
    const o = (raw ?? {}) as { cols?: unknown; rows?: unknown; workspaceId?: unknown };
    // S's rule for a plain shell (S-H-03): inside home, never in
    // ~/FounderOS/run, ~/.ssh or ~/Library, by realpath.
    const shellCwd = checkShellCwd(await cwdFor(raw), { home: deps.home() });
    if (!shellCwd.ok) throw new Error(shellCwd.reason);
    const cwd = shellCwd.realpath;
    const { sessionId } = await engine.open(
      {
        cwd,
        cols: int(o.cols, 2, 500, 80),
        rows: int(o.rows, 1, 300, 24),
        workspaceId: typeof o.workspaceId === "string" && ID.test(o.workspaceId) ? o.workspaceId : null,
        workspace: workspaceVars(cwd),
        origin: "term",
        title: path.basename(cwd) || "Terminal",
      },
      async () => true,
    );
    const tw = typeof o.workspaceId === "string" && ID.test(o.workspaceId) ? o.workspaceId : null;
    deps.opened?.(sessionId, workspaceOf(raw), { title: path.basename(cwd) || "Terminal", termWorkspaceId: tw, harnessSessionId: null });
    return { sessionId };
  });

  ipc.handle("fos:term:attach", async (event, raw) => {
    await operator(event, raw);
    const id = sessionId(raw);
    const w = win(event);
    const mine = attached.get(w.id) ?? new Map<string, Sink>();
    attached.set(w.id, mine);
    const old = mine.get(id);
    if (old) engine.detach(id, old);
    const sink: Sink = {
      output: (data, seq) => send(w, "fos:term:output", { id, seq, data }),
      exit: (code, reason: EndReason) => {
        mine.delete(id);
        send(w, "fos:term:exit", { id, code, reason });
      },
    };
    mine.set(id, sink);
    try {
      return await engine.attach(id, sink);
    } catch (e) {
      mine.delete(id);
      throw e;
    }
  });

  ipc.handle("fos:term:detach", async (event, raw) => {
    await operator(event, raw);
    const id = sessionId(raw);
    const mine = attached.get(win(event).id);
    const sink = mine?.get(id);
    if (sink) {
      engine.detach(id, sink);
      mine!.delete(id);
    }
  });

  ipc.handle("fos:term:input", async (event, raw) => {
    await operator(event, raw);
    const id = sessionId(raw);
    const data = (raw as { data?: unknown }).data;
    if (typeof data !== "string" || data.length > MAX_INPUT) throw new Error("Terminal input must be text, at most 64 KB at a time.");
    engine.input(id, data);
  });

  ipc.handle("fos:term:resize", async (event, raw) => {
    await operator(event, raw);
    const p = raw as { cols?: unknown; rows?: unknown };
    engine.resize(sessionId(raw), int(p.cols, 2, 500, 80), int(p.rows, 1, 300, 24));
  });

  ipc.handle("fos:term:focus", async (event, raw) => {
    await operator(event, raw);
    engine.focus(sessionId(raw));
  });

  ipc.handle("fos:term:kill", async (event, raw) => {
    await operator(event, raw);
    await engine.kill(sessionId(raw));
  });

  ipc.handle("fos:term:list", async (event, raw) => {
    await operator(event, raw);
    return engine.list();
  });

  ipc.handle("fos:term:presets", async (event, raw) => {
    await operator(event, raw);
    return deps.presets().map((p) => ({
      id: p.id,
      label: p.label,
      command: p.command,
      promptTransport: p.prompt_transport,
      canResume: !!p.resume_args || !!p.resume_latest_args,
      canFork: !!p.fork_args,
      installed: deps.installed ? deps.installed(p.command) : null,
    }));
  });

  const launch = async (
    event: SenderEventLike,
    raw: unknown,
    preset: Preset,
    cwd: string,
    workspaceId: string | null,
    prompt: string | undefined,
    mode?: { args: string[]; harnessSessionId: string | null },
    confirmBinary?: string,
  ) => {
    const ws = workspaceOf(raw);
    const audit = ws ? (deps.audit?.() ?? null) : null;
    const record = (e: { refused: boolean; reason?: string; binaryRealpath?: string; binarySha256?: string }) => {
      if (!audit || !ws) return;
      try {
        audit.record(ws, { ...e, presetId: preset.id, initiator: "owner", ...(workspaceId ? { termWorkspaceId: workspaceId } : {}) });
      } catch {
        /* recording never blocks a launch */
      }
    };
    if (!harnessesEnabled(deps.env, true)) {
      record({ refused: true, reason: "off" });
      throw new Error(HARNESSES_OFF);
    }
    const plan = async () => {
      await deps.beforeLaunch?.(ws).catch(() => undefined);
      return planLaunch({ workspaceId: workspaceId ?? "", presetId: preset.id, prompt, initiator: { actor: { kind: "member" } } }, preset, {
        operator: true,
        env: deps.env,
        policy: deps.policy(),
        loginShell: deps.loginShell(),
        cwd,
        newUuid: deps.newUuid,
      }, mode);
    };
    let planned = await plan();
    // A binary that now resolves elsewhere launches only after the owner
    // confirms the exact new realpath the refusal named (S H5, Q-S-1).
    if (!planned.ok && planned.needsConfirm && audit && ws && confirmBinary === planned.needsConfirm) {
      await audit.confirmPin(ws, preset.id, planned.needsConfirm, null);
      planned = await plan();
    }
    if (!planned.ok) {
      record({ refused: true, reason: refusalReason(planned) });
      if (planned.needsConfirm) throw new NeedsConfirmError(planned.reason, planned.needsConfirm);
      throw new Error(planned.reason);
    }
    const p = planned.plan;
    const { sessionId: id } = await engine.open(
      {
        cwd: p.cwd,
        cols: int((raw as { cols?: unknown }).cols, 2, 500, 120),
        rows: int((raw as { rows?: unknown }).rows, 1, 300, 32),
        shell: p.shell,
        argv: p.argv,
        workspaceId,
        workspace: workspaceVars(p.cwd),
        presetId: preset.id,
        harness: path.basename(p.binary),
        harnessSessionId: p.harnessSessionId,
        title: preset.label,
        origin: "term",
        typeWhenReady: p.typeAfterQuiet,
      },
      async () => true,
    );
    deps.opened?.(id, workspaceOf(raw), { title: preset.label, termWorkspaceId: workspaceId, harnessSessionId: p.harnessSessionId });
    record({ refused: false, binaryRealpath: p.binary, ...(p.binarySha256 ? { binarySha256: p.binarySha256 } : {}) });
    // The first launch of a harness on this Mac pins the realpath it ran
    // (trust on first use: the owner chose to launch it); a later change
    // asks again before anything runs.
    if (audit && ws && !audit.pinned(preset.command)) void audit.confirmPin(ws, preset.id, p.binary, p.binarySha256).catch(() => undefined);
    return { sessionId: id, display: p.display };
  };

  const presetById = (id: unknown): Preset => {
    const p = deps.presets().find((x) => x.id === id);
    if (!p) throw new Error("That preset doesn't exist.");
    return p;
  };

  ipc.handle("fos:term:launch", async (event, raw) => {
    await operator(event, raw);
    const o = (raw ?? {}) as { presetId?: unknown; prompt?: unknown; workspaceId?: unknown; confirmBinary?: unknown };
    if (o.prompt !== undefined && typeof o.prompt !== "string") throw new Error("The prompt must be text.");
    const wsId = typeof o.workspaceId === "string" && ID.test(o.workspaceId) ? o.workspaceId : null;
    const confirm = typeof o.confirmBinary === "string" && o.confirmBinary.startsWith("/") ? o.confirmBinary : undefined;
    try {
      return await launch(event, raw, presetById(o.presetId), await cwdFor(raw), wsId, o.prompt as string | undefined, undefined, confirm);
    } catch (e) {
      // The page shows the new realpath and launches again with
      // confirmBinary set to it once the owner confirms (S H5).
      if (e instanceof NeedsConfirmError) return { needsConfirm: e.realpath, reason: e.message };
      throw e;
    }
  });

  for (const which of ["resume", "fork"] as const) {
    ipc.handle(`fos:term:${which}`, async (event, raw) => {
      await operator(event, raw);
      const s = engine.get(sessionId(raw));
      if (!s?.presetId) throw new Error("That terminal wasn't started from a preset.");
      const preset = presetById(s.presetId);
      const plan = which === "resume" ? resumePlan(preset, s.harnessSessionId) : forkPlan(preset, s.harnessSessionId);
      if (!plan.ok) throw new Error(plan.reason);
      const cwd = engine.cwdOf(s.id) ?? (await deps.defaultCwd());
      return launch(event, raw, preset, cwd, s.workspaceId, undefined, { args: plan.args, harnessSessionId: plan.harnessSessionId });
    });
  }

  ipc.handle("fos:term:ports-list", async (event, raw) => {
    await operator(event, raw);
    const ws = (raw as { workspaceId?: unknown } | null)?.workspaceId;
    const all = deps.lastPorts?.() ?? [];
    return typeof ws === "string" ? all.filter((p) => p.workspaceId === ws) : all;
  });

  ipc.handle("fos:term:ports-visible", async (event, raw) => {
    await operator(event, raw);
    const w = win(event);
    if ((raw as { visible?: unknown }).visible === true) portWindows.add(w.id);
    else portWindows.delete(w.id);
    deps.ports?.setVisible(portWindows.size > 0);
  });

  ipc.handle("fos:term:ports-kill", async (event, raw) => {
    await operator(event, raw);
    const pid = (raw as { pid?: unknown }).pid;
    // Only a process the last scan found listening in a session's tree.
    const p = (deps.lastPorts?.() ?? []).find((x) => x.pid === pid);
    if (!p) throw new Error("That process isn't one of your terminals' listeners.");
    try {
      process.kill(p.pid, "SIGTERM");
    } catch {
      // Already gone.
    }
    return { killed: p.pid, command: p.processName };
  });

  ipc.handle("fos:term:quit-completely", async (event, raw) => {
    await operator(event, raw);
    await engine.quitCompletely();
  });

  return {
    windowsAttached: (id) => [...attached.values()].filter((m) => m.has(id)).length,
    broadcastPorts: (ports) => {
      for (const id of portWindows) {
        const w = statusWindows.get(id);
        if (w) send(w, "fos:term:ports", ports);
      }
    },
  };
}

/** A preset's command is installed when it resolves on the terminal PATH (display only; launches use S's resolver). */
export function commandOnPath(command: string, pathDirs: string[]): boolean {
  if (path.isAbsolute(command)) return fs.existsSync(command);
  return pathDirs.some((d) => {
    try {
      fs.accessSync(path.join(d, command), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

export { SEED_PRESETS };
