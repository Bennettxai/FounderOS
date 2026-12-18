/**
 * Every request the renderer can make, as plain functions over injected deps
 * (main.ts binds them to ipcMain). Each one checks the sender is the app's own
 * top-level page, then validates its payload with zod before touching
 * anything. The renderer picks from fixed choices (a preset, HOME or REPO) and
 * main maps those to real commands and paths.
 *
 * The workspace calls (workspaces, git, files, and a terminal's `{ root }`)
 * name a folder main itself listed, and a path inside it. Those are checked
 * against the real filesystem in src/main/workspaces (known roots, realpath
 * containment), not here; here the payload's shape is checked on the way in
 * and the answer's shape on the way out.
 */
import { z } from 'zod';
import type { LocalHistory, UsageRange, UsageReport } from '../shared/usage';
import type { HardwareResult, HardwareSources } from '../shared/hardware';
import { SSH_TARGET } from '../shared/hardware';
import { SandboxActivitySchema } from '../shared/sandbox-activity';
import { MacHostResultSchema, MacHostSchema, MacSaveSchema } from '../shared/mac-vms';
import { CH, PARADEV_SETTINGS, type AppConfig, type ChatSendResult, type ChatStatus, type OrgResult, type PtyCreateResult } from '../shared/channels';
import {
  ChatCancelSchema,
  ChatSendSchema,
  FilesListRequestSchema,
  FilesReadRequestSchema,
  GitChangesRequestSchema,
  GitDiffRequestSchema,
  OpenExternalSchema,
  PtyCreateSchema,
  PtyKillSchema,
  PtyMediaSchema,
  PtyResizeSchema,
  PtyWriteSchema,
  RootRequestSchema,
  WorkspaceOpenSchema,
  type CwdChoice,
} from '../shared/ipc-schemas';
import {
  MachineCreatedSchema, MachineCreateSchema, MachineInventorySchema, MachineKeySchema,
  MachinePreviewSchema, MachineRequestSchema, MiosaUsageResultSchema,
} from '../shared/machines';
import { OptimalMapResultSchema, type OptimalMapResult } from '../shared/optimal-map';
import type { Machines } from './machines/service';
import { BuildPluginListSchema, type BuildPluginList } from '../shared/build-plugins';
import {
  ActionResultSchema,
  type ActionResult,
  FileReadResultSchema,
  FilesListResultSchema,
  GitChangesResultSchema,
  GitDiffResultSchema,
  GitSummaryResultSchema,
  HostIdSchema,
  HostsResultSchema,
  LocalTerminalRefSchema,
  LocalTerminalsResultSchema,
  ProjectAvatarsResultSchema,
  RemoteCreateResultSchema,
  RemoteCreateSchema,
  RemoteResultSchema,
  WorkspacesResultSchema,
} from '../shared/workspace-data';
import type { CreateRequest, SessionInfo } from './pty/manager';
import type { StartRequest } from './chat/runner';
import type { WorkspaceData } from './workspaces/service';

export type TerminalContext = { cwd: string; cwdLabel: string; shell: string; env: Record<string, string> };

/** Who sent an IPC message: the window (webContents id) and the frame's URL. */
export type Sender = { owner: number; url: string; topLevel: boolean; current?(): boolean };

export type IpcDeps = {
  isTrusted(url: string): boolean;
  smoke: boolean;
  config(): AppConfig;
  org(): Promise<OrgResult>;
  optimalMap(): Promise<OptimalMapResult>;
  revealMemory(id: string): Promise<ActionResult>;
  usage(): Promise<UsageReport>;
  usageHistory(days: UsageRange): Promise<LocalHistory | null>;
  hardware(target: string | null): Promise<HardwareResult>;
  hardwareSources(): Promise<HardwareSources>;
  buildPlugins(): Promise<BuildPluginList>;
  machines: Machines;
  saveMedia(bytes: Uint8Array): Promise<string>;
  pty: {
    create(req: CreateRequest): SessionInfo;
    write(owner: number, id: string, data: string): boolean;
    resize(owner: number, id: string, cols: number, rows: number): boolean;
    kill(owner: number, id: string): boolean;
  };
  terminalContext(choice: CwdChoice): TerminalContext;
  /** The same for a folder main has already checked is a known workspace root. */
  terminalContextIn(cwd: string): TerminalContext;
  /** Workspaces, git and files (src/main/workspaces/service.ts). It refuses unknown roots itself. */
  workspaces: Omit<WorkspaceData, 'knownRoots'>;
  chatCwd(choice: CwdChoice): string;
  chat: {
    status(owner: number): Promise<ChatStatus>;
    start(owner: number, req: StartRequest): Promise<ChatSendResult>;
    cancel(owner: number, runId: string): boolean;
  };
  openExternal(url: string): Promise<void>;
};

export type InvokeHandler = (sender: Sender, payload: unknown) => Promise<unknown>;
export type SendHandler = (sender: Sender, payload: unknown) => void;

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function createIpcHandlers(deps: IpcDeps): {
  invoke: Record<string, InvokeHandler>;
  send: Record<string, SendHandler>;
} {
  const trusted = (s: Sender) => s.topLevel && deps.isTrusted(s.url);

  const invoke = (fn: (s: Sender, payload: unknown) => Promise<unknown> | unknown): InvokeHandler => {
    return async (sender, payload) => {
      if (!trusted(sender)) throw new Error('untrusted sender');
      return fn(sender, payload);
    };
  };
  const send = (fn: (s: Sender, payload: unknown) => void): SendHandler => {
    return (sender, payload) => {
      if (trusted(sender)) fn(sender, payload);
    };
  };

  const INVALID = { ok: false as const, error: 'invalid request' };
  const NOT_IN_SMOKE = { ok: false as const, error: 'A smoke test opens nothing outside the app.' };

  /**
   * A workspace call: the payload is validated, main answers, and the answer
   * is validated too, so the page only ever gets the documented shape or an
   * error. A smoke run may read; `outside` marks the calls that would open
   * Finder or change a session in Paradev, which it refuses.
   */
  const call = <In, Out>(
    request: z.ZodType<In> | null,
    result: z.ZodType<Out>,
    run: (input: In) => Promise<unknown>,
    opts: { outside?: boolean } = {},
  ): InvokeHandler =>
    invoke(async (_s, payload) => {
      let input = undefined as In;
      if (request) {
        const p = request.safeParse(payload);
        if (!p.success) return INVALID;
        input = p.data;
      }
      if (opts.outside && deps.smoke) return NOT_IN_SMOKE;
      try {
        const out = result.safeParse(await run(input));
        return out.success ? out.data : { ok: false, error: 'main answered in a shape this app does not know' };
      } catch (err) {
        return { ok: false, error: message(err) };
      }
    });

  const ws = deps.workspaces;

  return {
    invoke: {
      [CH.config]: invoke(() => deps.config()),
      [CH.org]: invoke(() => deps.org()),
      [CH.optimalMap]: call(z.undefined(), OptimalMapResultSchema, deps.optimalMap),
      [CH.revealMemory]: call(z.string().regex(/^[a-f0-9]{64}$/), ActionResultSchema, deps.revealMemory, { outside: true }),
      [CH.usage]: invoke(() => deps.usage()),
      [CH.buildPlugins]: invoke(async () => {
        const list = BuildPluginListSchema.safeParse(await deps.buildPlugins());
        if (!list.success) throw new Error('Invalid plugin list');
        return list.data;
      }),
      [CH.machineList]: call(null, MachineInventorySchema, deps.machines.list),
      [CH.machineUsage]: call(z.undefined(), MiosaUsageResultSchema, deps.machines.usage),
      [CH.machineAct]: call(MachineRequestSchema, ActionResultSchema, deps.machines.act),
      [CH.machineCreate]: call(MachineCreateSchema, MachineCreatedSchema, deps.machines.create),
      [CH.machinePreview]: call(MachineKeySchema, MachinePreviewSchema, deps.machines.preview),
      [CH.machineActivity]: call(MachineKeySchema, SandboxActivitySchema, deps.machines.activity),
      [CH.macHost]: call(MacHostSchema, MacHostResultSchema, deps.machines.macHost),
      [CH.macSave]: call(MacSaveSchema, MachineCreatedSchema, deps.machines.macSave),
      [CH.macInstall]: call(MacHostSchema, ActionResultSchema, deps.machines.macInstall),
      [CH.hardwareSources]: invoke(() => deps.smoke ? { aliases: [], suggested: null } : deps.hardwareSources()),
      [CH.hardware]: invoke((_s, payload) => {
        const target = z.string().max(317).regex(SSH_TARGET).nullable().safeParse(payload);
        if (!target.success || (deps.smoke && target.data !== null)) return { ok: false, error: 'Unavailable hardware target.' };
        return deps.hardware(target.data);
      }),
      [CH.openParadevSettings]: invoke(async (_s, payload) => {
        const section = z.enum(PARADEV_SETTINGS).safeParse(payload);
        if (!section.success || deps.smoke) return false;
        try {
          await deps.openExternal('paradev://settings/' + section.data);
          return true;
        } catch { return false; }
      }),
      [CH.usageHistory]: invoke((_s, payload) => {
        const days = z.literal([7, 30, 90]).safeParse(payload);
        return days.success && !deps.smoke ? deps.usageHistory(days.data) : null;
      }),

      [CH.ptyCreate]: invoke(async (s, payload): Promise<PtyCreateResult> => {
        const p = PtyCreateSchema.safeParse(payload);
        if (!p.success) return { ok: false, error: 'invalid terminal request' };
        if (deps.smoke && (p.data.attach || p.data.machineKey)) return NOT_IN_SMOKE;
        if (deps.smoke && p.data.preset !== 'shell') {
          return { ok: false, error: 'only the Shell preset runs in a smoke test' };
        }
        let ctx: TerminalContext;
        let attach: CreateRequest['attach'];
        if (p.data.machineKey) {
          const command = await deps.machines.console(p.data.machineKey);
          if (!command) return { ok: false, error: 'Machine console unavailable. Refresh Devices.' };
          attach = { file: command.file, args: command.args, machineKey: p.data.machineKey };
          ctx = deps.terminalContext('home');
          ctx.env = { ...command.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', SHELL: ctx.shell };
        } else if (typeof p.data.cwd === 'string') {
          ctx = deps.terminalContext(p.data.cwd);
        } else {
          // Only the local bridge process needs a cwd for a remote terminal.
          let where: Awaited<ReturnType<typeof ws.terminalRoot>>;
          try {
            where = 'root' in p.data.cwd
              ? await ws.terminalRoot(p.data.cwd.root, p.data.attach)
              : await ws.remoteTerminalRoot(p.data.attach!);
          } catch (err) {
            return { ok: false, error: message(err) };
          }
          if (!where.ok) return { ok: false, error: where.error };
          if (p.data.attach && !where.attach) return { ok: false, error: 'Unable to attach to that terminal.' };
          attach = where.attach;
          ctx = deps.terminalContextIn(where.cwd);
        }
        try {
          if (s.current && !s.current()) return { ok: false, error: 'The requesting page closed.' };
          const info = deps.pty.create({
            owner: s.owner,
            preset: p.data.preset,
            cwd: ctx.cwd,
            cwdLabel: ctx.cwdLabel,
            cols: p.data.cols,
            rows: p.data.rows,
            shell: ctx.shell,
            env: ctx.env,
            attach,
          });
          return {
            ok: true,
            session: { id: info.id, preset: info.preset, title: info.title, cwd: info.cwd, pid: info.pid },
          };
        } catch (err) {
          return { ok: false, error: message(err) };
        }
      }),

      [CH.ptyMedia]: invoke((_s, payload) => deps.saveMedia(PtyMediaSchema.parse(payload))),
      [CH.ptyKill]: invoke((s, payload) => {
        const p = PtyKillSchema.safeParse(payload);
        return p.success ? deps.pty.kill(s.owner, p.data.id) : false;
      }),

      [CH.chatStatus]: invoke((s) => deps.chat.status(s.owner)),

      // Not refused in a smoke run: there main.ts hands the chat a recording to
      // play back instead of claude (src/main/chat/wiring.ts).
      [CH.chatSend]: invoke(async (s, payload): Promise<ChatSendResult> => {
        const p = ChatSendSchema.safeParse(payload);
        if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? 'invalid message' };
        return deps.chat.start(s.owner, {
          current: s.current,
          message: p.data.message,
          cwd: deps.chatCwd(p.data.cwd),
          sessionId: p.data.sessionId,
        });
      }),

      [CH.chatCancel]: invoke((s, payload) => {
        const p = ChatCancelSchema.safeParse(payload);
        return p.success ? deps.chat.cancel(s.owner, p.data.runId) : false;
      }),

      [CH.workspacesList]: call(null, WorkspacesResultSchema, () => ws.list()),
      [CH.workspacesAvatars]: call(HostIdSchema.optional(), ProjectAvatarsResultSchema, id => ws.avatars(id), { outside: true }),
      [CH.workspacesHosts]: call(null, HostsResultSchema, () => ws.hosts()),
      [CH.workspacesRemote]: call(HostIdSchema, RemoteResultSchema, (id) => ws.remote(id)),
      [CH.workspacesCreateRemote]: call(RemoteCreateSchema, RemoteCreateResultSchema, (input) => ws.createRemote(input), { outside: true }),
      [CH.workspacesTerminals]: call(null, LocalTerminalsResultSchema, () => ws.terminals()),
      [CH.workspacesCloseTerminal]: call(LocalTerminalRefSchema, ActionResultSchema, (ref) => ws.closeTerminal(ref), { outside: true }),
      [CH.workspacesReveal]: call(RootRequestSchema, ActionResultSchema, (p) => ws.reveal(p.root), { outside: true }),
      [CH.workspacesOpenInParadev]: call(WorkspaceOpenSchema, ActionResultSchema, (p) => ws.openInParadev(p.id), { outside: true }),
      [CH.gitSummary]: call(RootRequestSchema, GitSummaryResultSchema, (p) => ws.gitSummary(p.root)),
      [CH.gitChanges]: call(GitChangesRequestSchema, GitChangesResultSchema, (p) => ws.gitChanges(p.root, p.scope)),
      [CH.gitDiff]: call(GitDiffRequestSchema, GitDiffResultSchema, (p) => ws.gitDiff(p.root, p.path, p.scope)),
      [CH.filesList]: call(FilesListRequestSchema, FilesListResultSchema, (p) => ws.filesList(p.root, p.dir)),
      [CH.filesRead]: call(FilesReadRequestSchema, FileReadResultSchema, (p) => ws.filesRead(p.root, p.path)),

      [CH.openExternal]: invoke(async (_s, payload) => {
        const p = OpenExternalSchema.safeParse(payload);
        if (!p.success) return false;
        await deps.openExternal(p.data.url);
        return true;
      }),
    },
    send: {
      [CH.ptyWrite]: send((s, payload) => {
        const p = PtyWriteSchema.safeParse(payload);
        if (p.success) deps.pty.write(s.owner, p.data.id, p.data.data);
      }),
      [CH.ptyResize]: send((s, payload) => {
        const p = PtyResizeSchema.safeParse(payload);
        if (p.success) deps.pty.resize(s.owner, p.data.id, p.data.cols, p.data.rows);
      }),
    },
  };
}
