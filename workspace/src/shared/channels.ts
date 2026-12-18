/**
 * The IPC contract between the renderer and the main process: channel names
 * and the typed API the preload exposes as `window.founderos`. Type-only imports
 * keep zod out of the preload bundle.
 */
import type { ActivityEvent } from './activity';
import type { HardwareResult, HardwareSources } from './hardware';
import type { MachineCreate, MachineCreated, MachineInventory, MachinePreview, MachineRequest, MiosaUsageResult } from './machines';
import type { SandboxActivity } from './sandbox-activity';
import type { MacHost, MacHostResult, MacSave } from './mac-vms';
import type { OptimalMapResult } from './optimal-map';
import type {
  ChatSend,
  CwdChoice,
  FilesListRequest,
  FilesReadRequest,
  GitChangesRequest,
  GitDiffRequest,
  PtyCreate,
} from './ipc-schemas';
import type { Agent, Department } from './org';
import type { BuildPluginList } from './build-plugins';
import type { PresetId } from './presets';
import type { ChatEvent } from './stream-json';
import type { LocalHistory, UsageRange, UsageReport } from './usage';
import type {
  ActionResult,
  FileReadResult,
  FilesListResult,
  GitChangesResult,
  GitDiffResult,
  GitSummaryResult,
  HostsResult,
  LocalTerminalRef,
  LocalTerminalsResult,
  ProjectAvatarsResult,
  RemoteCreate,
  RemoteCreateResult,
  RemoteResult,
  WorkspacesResult,
} from './workspace-data';

export const CH = {
  config: 'bos:config',
  org: 'bos:org',
  optimalMap: 'bos:optimal-map',
  revealMemory: 'bos:memory:reveal',
  usage: 'bos:usage',
  usageHistory: 'bos:usage:history',
  hardware: 'bos:hardware:sample',
  hardwareSources: 'bos:hardware:sources',
  buildPlugins: 'bos:build:plugins',
  machineList: 'bos:machines:list',
  machineUsage: 'bos:machines:usage',
  machineCreate: 'bos:machines:create',
  machineAct: 'bos:machines:act',
  machinePreview: 'bos:machines:preview',
  machineActivity: 'bos:machines:activity',
  macHost: 'bos:machines:mac-host',
  macSave: 'bos:machines:mac-save',
  macInstall: 'bos:machines:mac-install',
  openParadevSettings: 'bos:settings:paradev',
  ptyCreate: 'bos:pty:create',
  ptyMedia: 'bos:pty:media',
  ptyWrite: 'bos:pty:write',
  ptyResize: 'bos:pty:resize',
  ptyKill: 'bos:pty:kill',
  ptyData: 'bos:pty:data',
  ptyExit: 'bos:pty:exit',
  chatStatus: 'bos:chat:status',
  chatSend: 'bos:chat:send',
  chatCancel: 'bos:chat:cancel',
  chatEvent: 'bos:chat:event',
  workspacesList: 'bos:workspaces:list',
  workspacesAvatars: 'bos:workspaces:avatars',
  workspacesHosts: 'bos:workspaces:hosts',
  workspacesRemote: 'bos:workspaces:remote',
  workspacesCreateRemote: 'bos:workspaces:create-remote',
  workspacesTerminals: 'bos:workspaces:terminals',
  workspacesCloseTerminal: 'bos:workspaces:close-terminal',
  workspacesReveal: 'bos:workspaces:reveal',
  workspacesOpenInParadev: 'bos:workspaces:open-in-paradev',
  gitSummary: 'bos:git:summary',
  gitChanges: 'bos:git:changes',
  gitDiff: 'bos:git:diff',
  filesList: 'bos:files:list',
  filesRead: 'bos:files:read',
  openExternal: 'bos:open-external',
  menu: 'bos:menu',
} as const;

export const TAB_IDS = ['build', 'terminal', 'apps', 'agents', 'memory', 'computers'] as const;
export type TabId = typeof TAB_IDS[number];
export const PARADEV_SETTINGS = [
  'account', 'appearance', 'ringtones', 'usage', 'mobile', 'behavior', 'keyboard', 'git', 'agents',
  'terminal', 'files', 'browser', 'organization', 'teams', 'projects', 'hosts', 'integrations',
  'plugins', 'billing', 'cloud-usage', 'api-keys', 'security', 'permissions', 'experimental',
] as const;
export type ParadevSettingsSection = typeof PARADEV_SETTINGS[number];

export type AppConfig = {
  baseUrl: string;
  baseUrlSource: 'env' | 'default';
  baseUrlWarning: string | null;
  home: string;
  repoPath: string | null;
  chatCwd: string;
  platform: string;
  smoke: boolean;
  versions: { app: string; electron: string; chrome: string; node: string };
};

export type OrgResult =
  | {
      ok: true;
      departments: Department[];
      agents: Agent[];
      /** Recent agent activity, or null when that read failed (`activityError` says why). */
      activity: ActivityEvent[] | null;
      activityError: string | null;
      url: string;
      fetchedAt: string;
      ms: number;
    }
  | { ok: false; reason: 'unreachable' | 'http' | 'invalid'; message: string; url: string; fetchedAt: string };

export type SessionDTO = { id: string; preset: PresetId; title: string; cwd: string; pid: number };
export type PtyCreateResult = { ok: true; session: SessionDTO } | { ok: false; error: string };
export type PtyExitInfo = { exitCode: number | null; signal: number | null };

export type ChatStatus = {
  claudePath: string | null;
  searched: string[];
  cwds: Record<CwdChoice, string>;
  busy: boolean;
};
export type ChatSendResult = { ok: true; runId: string } | { ok: false; error: string };

export type MenuCommand =
  | { type: 'terminal-settings' }
  | { type: 'select-tab'; tab: TabId }
  | { type: 'new-terminal' }
  /** Close the focused terminal pane; closing a tab's last pane closes the tab. */
  | { type: 'close-terminal' }
  /** Split the focused terminal pane: the new pane goes to its right, or below it. */
  | { type: 'split-terminal'; direction: 'right' | 'down' }
  /** Move the keyboard to the next or previous pane of the current terminal tab. */
  | { type: 'focus-pane'; step: 'next' | 'previous' }
  /** Reload what the current tab shows from FounderOS (the APPS page, or BUILD's agents). */
  | { type: 'reload-app' }
  /** Show one FounderOS page in APPS; the route must be one of the rail's. */
  | { type: 'open-app'; route: string };

export interface FounderosApi {
  config(): Promise<AppConfig>;
  org(): Promise<OrgResult>;
  optimalMap(): Promise<OptimalMapResult>;
  revealMemory(id: string): Promise<ActionResult>;
  usage(): Promise<UsageReport>;
  usageHistory(days: UsageRange): Promise<LocalHistory | null>;
  hardware(target: string | null): Promise<HardwareResult>;
  hardwareSources(): Promise<HardwareSources>;
  buildPlugins(): Promise<BuildPluginList>;
  machines: {
    usage(): Promise<MiosaUsageResult>;
    list(): Promise<MachineInventory>;
    create(request: MachineCreate): Promise<MachineCreated>;
    act(request: MachineRequest): Promise<ActionResult>;
    preview(key: string): Promise<MachinePreview>;
    activity(key: string): Promise<SandboxActivity>;
    macHost(host: MacHost): Promise<MacHostResult>;
    macSave(request: MacSave): Promise<MachineCreated>;
    macInstall(host: MacHost): Promise<ActionResult>;
  };
  openParadevSettings(section: ParadevSettingsSection): Promise<boolean>;
  pty: {
    create(req: PtyCreate): Promise<PtyCreateResult>;
    mediaPath(file: File): Promise<string>;
    write(id: string, data: string): void;
    resize(id: string, cols: number, rows: number): void;
    kill(id: string): Promise<boolean>;
    onData(cb: (id: string, data: string) => void): () => void;
    onExit(cb: (id: string, info: PtyExitInfo) => void): () => void;
  };
  chat: {
    status(): Promise<ChatStatus>;
    send(req: ChatSend): Promise<ChatSendResult>;
    cancel(runId: string): Promise<boolean>;
    onEvent(cb: (runId: string, event: ChatEvent) => void): () => void;
  };
  /**
   * Workspace folders, local terminals and read-only git and file access.
   * A `root` is a workspace `path` exactly as `workspaces.list()` returned it;
   * main refuses any other. A `path` or `dir` is relative to its root.
   */
  workspaces: {
    /** your Paradev workspaces by project, plus Home and the repo. Call it before the others. */
    list(): Promise<WorkspacesResult>;
    avatars(hostId?: string): Promise<ProjectAvatarsResult>;
    hosts(): Promise<HostsResult>;
    remote(hostId: string): Promise<RemoteResult>;
    createRemote(input: RemoteCreate): Promise<RemoteCreateResult>;
    /** Local session metadata only. Reading it does not open any terminal. */
    terminals(): Promise<LocalTerminalsResult>;
    /** Permanently end the session in Paradev. Closing a view never calls this. */
    closeTerminal(ref: LocalTerminalRef): Promise<ActionResult>;
    /** Show a root in Finder. */
    reveal(root: string): Promise<ActionResult>;
    /** Open a workspace in Paradev, by the id `list()` gave it. */
    openInParadev(id: string): Promise<ActionResult>;
  };
  git: {
    summary(root: string): Promise<GitSummaryResult>;
    changes(req: GitChangesRequest): Promise<GitChangesResult>;
    diff(req: GitDiffRequest): Promise<GitDiffResult>;
  };
  files: {
    /** One level of a folder; `dir` is "" for the root itself. */
    list(req: FilesListRequest): Promise<FilesListResult>;
    read(req: FilesReadRequest): Promise<FileReadResult>;
  };
  openExternal(url: string): Promise<boolean>;
  onMenu(cb: (cmd: MenuCommand) => void): () => void;
}
