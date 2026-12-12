// Wires Terminals into Electron main (T §2.2: one call from index.ts): the
// supervisor on the pinned runtime, the engine, the daemon-backed PTY core
// for fos:local-pty:* (T-12), fos:term:* (T-13), the port poll, and the
// reattach after a relaunch (T-06).

import { app, ipcMain, safeStorage, session } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTrustedIpc, type SenderEventLike } from "../ipc/sender";
import { askOperator, cachedOperatorCheck, with429Retry } from "../operator/operator";
import { operatorSecretSource } from "../operator/setup";
import { installPtyCore } from "../terminal/pty-manager";
import { systemLoginShell } from "../terminal/local-pty";
import { terminalPath } from "../terminal/env";
import { currentWebOrigin } from "../window";
import { resolveFounderOSHomeDir } from "../ipc";
import { TerminalEngine } from "./engine";
import { buildSessionEnv, readServerEnvKeys } from "./env";
import { commandOnPath, registerTermIpc } from "./ipc";
import { daemonPtyCore } from "./local-core";
import { PortPoller, type DetectedPort } from "./ports/scanner";
import { SEED_PRESETS } from "./presets";
import { daemonPaths, Supervisor } from "./supervisor";
import type { HarnessAudit, HarnessPolicy } from "./harness/policy";
import { createHarnessPolicy, type Places } from "../security/harness-policy";
import { BridgeClient, type SocketLike } from "./harness/bridge-client";
import { createHarnessLauncher } from "./harness/launcher";
import type { Preset } from "./presets";
import { worktreesRoot } from "./worktrees";
import { runGit } from "./git";
import { MACHINE_HEADER } from "./projects";
import { fileMachineStore, MachineRegistry, setMachineRegistry } from "./machine";
import { registerWorkspacesIpc } from "./workspaces-ipc";
import { execMinimal } from "./importer/exec";
import type { ReadGuard } from "./importer/guard";
import { importSources, registerImportIpc } from "./importer/ipc";

declare const __FOS_PTY_DAEMON_SHA256__: string | null | undefined;

const target = `${process.platform}-${process.arch}`;

/**
 * Dev builds only (never packaged): FOS_PTY_DAEMON_BUNDLE, _SHA256 and
 * _EXPECT_VERSION point main at another daemon bundle, its hash and the
 * version main treats as its own. T-07's survival test uses them to stand in
 * for an app update with two bundles that differ only in version.
 */
function devOverride(name: string): string | null {
  if (app.isPackaged) return null;
  const v = process.env[name]?.trim();
  return v ? v : null;
}

/** The daemon bundle: packaged in Resources/pty-daemon/<target>/, dev in .vite/pty-daemon/. */
function bundlePath(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, "pty-daemon", target, "pty-daemon.cjs");
  const o = devOverride("FOS_PTY_DAEMON_BUNDLE");
  return o && path.isAbsolute(o) ? o : path.join(app.getAppPath(), ".vite", "pty-daemon", "pty-daemon.cjs");
}

/**
 * The pinned Node runtime (CR51). Packaged: the one staged with the app,
 * only. Dev: the staged one when stage-pty-daemon.sh has run, else
 * FOS_PTY_DAEMON_NODE, else node on the terminal PATH. Never Electron as
 * node: the RunAsNode fuse stays off.
 */
function nodePath(): string | null {
  const staged = app.isPackaged
    ? path.join(process.resourcesPath, "pty-daemon", target, "node")
    : path.join(app.getAppPath(), "resources", "pty-daemon", target, "node");
  if (fs.existsSync(staged) || app.isPackaged) return staged;
  const env = process.env.FOS_PTY_DAEMON_NODE?.trim();
  if (env && path.isAbsolute(env)) return env;
  for (const d of terminalPath().split(path.delimiter)) {
    const c = path.join(d, "node");
    try {
      fs.accessSync(c, fs.constants.X_OK);
      return c;
    } catch {
      /* next */
    }
  }
  return null;
}

const serverEnvKeys = () => readServerEnvKeys(path.join(app.getPath("userData"), "server", ".env"));

export interface TerminalsHandle {
  engine: TerminalEngine;
  /** App quit: end This Mac's PTYs (their windows are gone); Terminals keep running. */
  onQuit(): Promise<void>;
}

let handle: TerminalsHandle | null = null;

export function setupTerminals(opts: {
  apiUrl: string;
  ownServer: boolean;
  policy?: () => HarnessPolicy | null;
  // S's read guard and bypass list (S-I-01, S-H-04) for the importer; until
  // they are passed, the import answers that the guard isn't in this build.
  importGuard?: () => ReadGuard | null;
  isBypassFlag?: () => ((arg: string) => boolean) | null;
  // This Mac's own_machine row for a workspace (Q-T-8); null until registered.
  machineId?: (workspace: string) => Promise<string | null>;
}): TerminalsHandle {
  if (handle) return handle;
  const secrets = operatorSecretSource(opts.ownServer);
  const compiled = typeof __FOS_PTY_DAEMON_SHA256__ === "string" ? __FOS_PTY_DAEMON_SHA256__ : null;
  const expected = devOverride("FOS_PTY_DAEMON_SHA256") ?? compiled;
  const idle = Number(process.env.FOS_PTY_DAEMON_IDLE_MS);
  const supervisor = new Supervisor({
    paths: daemonPaths(),
    bundle: bundlePath,
    node: nodePath,
    expectedSha256: expected,
    packaged: app.isPackaged,
    parentEnv: process.env,
    serverEnvKeys,
    shell: systemLoginShell,
    idleMs: Number.isInteger(idle) && idle > 0 ? idle : undefined,
    version: devOverride("FOS_PTY_DAEMON_EXPECT_VERSION") ?? undefined,
    log: (l) => console.log(l),
  });
  const engine = new TerminalEngine({
    supervisor,
    env: ({ shell, workspace }) => buildSessionEnv({ parent: process.env, shell, serverEnvKeys: serverEnvKeys(), workspace }),
    loginShell: systemLoginShell,
  });
  installPtyCore(daemonPtyCore(engine));

  // The operator check, per call; settled answers are kept 2 s per window
  // and workspace, so typing doesn't ask the server on every key. A 429 is
  // retried, and never kept as "not the operator" (cachedOperatorCheck).
  const checkCached = cachedOperatorCheck((workspace) =>
    askOperator(
      opts.apiUrl,
      secrets.current(),
      (url, init) => session.defaultSession.fetch(url, { ...init, credentials: "include" }) as never,
      workspace,
    ),
  );
  const isOperator = (event: SenderEventLike, workspace: string | null): Promise<boolean> =>
    checkCached(`${(event.sender as unknown as { id?: number }).id ?? "?"}:${workspace ?? ""}`, workspace);

  let lastPorts: DetectedPort[] = [];
  const ipc = createTrustedIpc(ipcMain, currentWebOrigin);
  const poller = new PortPoller(
    () => engine.liveSessions().map((s) => ({ sessionId: s.id, pid: s.pid, workspaceId: s.workspaceId })),
    (ports) => {
      lastPorts = ports;
      term.broadcastPorts(ports);
    },
  );
  const pathDirs = terminalPath().split(path.delimiter);
  // S's harness policy (S §3 H2, H3, H5): the one bypass list, the binary
  // resolver and the cwd rule. Its registered places are this Mac's
  // worktrees root and every project checkout Go returns to this Mac,
  // refreshed before each launch.
  const places: Places = { worktreesRoot: null, projects: [] };
  const fsLike = {
    realpath: (p: string) => {
      try {
        return fs.realpathSync(p);
      } catch {
        return null;
      }
    },
    exists: (p: string) => fs.existsSync(p),
    mkdirp: (p: string) => void fs.mkdirSync(p, { recursive: true }),
    list: (d: string) => fs.readdirSync(d),
  };
  // This Mac's confirmed harness binaries (S H5) for the workspace being
  // launched in, by command, from Go's pins (refreshed with the places).
  const pins = new Map<string, string>();
  const policy: () => HarnessPolicy | null =
    opts.policy ?? (() => createHarnessPolicy({ pathDirs: () => pathDirs, places: () => places, pinned: (command) => pins.get(command) ?? null }));
  let audit: HarnessAudit | null = null;
  let reportOpened: (sessionId: string, workspace: string | null, o: { title: string; termWorkspaceId: string | null; harnessSessionId: string | null }) => void = () => {};
  let refreshPlaces: (workspace: string | null) => Promise<void> = async () => {
    places.worktreesRoot = worktreesRoot(process.env, fs.realpathSync(os.homedir()), fsLike);
  };
  const term = registerTermIpc(ipc, {
    engine,
    isOperator,
    home: () => os.homedir(),
    defaultCwd: async () => {
      const home = path.resolve(await resolveFounderOSHomeDir());
      const h = os.homedir();
      return home === h || home.startsWith(h + path.sep) ? home : h;
    },
    loginShell: systemLoginShell,
    env: process.env,
    policy,
    audit: () => audit,
    beforeLaunch: (ws) => refreshPlaces(ws),
    opened: (id, ws, o) => reportOpened(id, ws, o),
    presets: () => [...SEED_PRESETS],
    ports: poller,
    lastPorts: () => lastPorts,
    installed: (cmd) => commandOnPath(cmd, pathDirs),
    newUuid: () => crypto.randomUUID(),
  });
  poller.start();

  // Upstream's CSRF double submit (middleware/csrf.go) on main's own
  // POST, PUT, PATCH and DELETE to the API: the csrf_token cookie's value in
  // X-CSRF-Token, the cookie fetched first when the jar has none. Pages do
  // the same through web/src/api/csrf.ts.
  const csrfToken = async (): Promise<string | null> => {
    const have = await session.defaultSession.cookies.get({ url: opts.apiUrl, name: "csrf_token" });
    if (have[0]?.value) return have[0].value;
    const r = await with429Retry(() => session.defaultSession.fetch(`${opts.apiUrl.replace(/\/+$/, "")}/api/v1/auth/csrf`, { credentials: "include" }));
    if (!r.ok) return null;
    const b = (await r.json().catch(() => null)) as { csrf_token?: unknown } | null;
    return typeof b?.csrf_token === "string" && b.csrf_token ? b.csrf_token : null;
  };

  // Q-T-8: this Mac's own_machine row per workspace, registered on the
  // first Terminals open or import, kept in main only.
  const machines = new MachineRegistry({
    csrf: csrfToken,
    apiUrl: opts.apiUrl,
    store: fileMachineStore(path.join(app.getPath("userData"), "terminals")),
    sessionCookie: async () => {
      const cookies = await session.defaultSession.cookies.get({ url: opts.apiUrl });
      return cookies.length ? cookies.map((c) => `${c.name}=${c.value}`).join("; ") : null;
    },
    fetch: (url, init) => globalThis.fetch(url, init),
    // Go skips the per-IP count for the registration only with this
    // launch's secret from loopback (security.RateLimitExempt).
    operatorSecret: () => secrets.current(),
    hostname: () => os.hostname(),
    encrypt: (token) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(token).toString("base64") : null),
  });
  setMachineRegistry(machines);
  ipc.handle("fos:machine:ensure", async (event, raw) => {
    const ws = (raw as { workspace?: unknown } | null)?.workspace;
    if (typeof ws !== "string" || !(await isOperator(event, ws))) throw new Error("Terminals on this Mac open only for the install operator, in the FounderOS app on this Mac.");
    await machines.ensure(ws);
    return { ok: true };
  });

  // Electron main's own request to a terminals route: the session cookie,
  // the operator secret and this Mac's id for the workspace.
  const termApi = async (workspace: string, method: "GET" | "POST" | "PATCH", route: string, body?: unknown) => {
    const machine = machines.idFor(workspace);
    const csrf = method === "GET" ? null : await csrfToken().catch(() => null);
    const res = await with429Retry(() => session.defaultSession.fetch(`${opts.apiUrl.replace(/\/+$/, "")}${route}`, {
      method,
      credentials: "include",
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        "X-Workspace-ID": workspace,
        "X-FOS-Operator": secrets.current() ?? "",
        ...(machine ? { [MACHINE_HEADER]: machine } : {}),
        ...(csrf ? { "X-CSRF-Token": csrf } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    return { status: res.status, json: await res.json().catch(() => null) };
  };

  // T-24, T-25, T-27: projects, worktrees and scripts.
  registerWorkspacesIpc(ipc, {
    isOperator,
    ensureMachine: (ws) => machines.ensure(ws),
    api: termApi,
    git: runGit,
    fs: {
      realpath: (p) => {
        try {
          return fs.realpathSync(p);
        } catch {
          return null;
        }
      },
      exists: (p) => fs.existsSync(p),
      mkdirp: (p) => fs.mkdirSync(p, { recursive: true }),
      list: (d) => fs.readdirSync(d),
    },
    home: () => fs.realpathSync(os.homedir()),
    env: process.env,
    // scriptProgram's argv starts with the shell itself (S-I-09 found it ran
    // as the login shell's script file, so an approved script never ran).
    openPane: async (o) =>
      engine.open({ cwd: o.cwd, cols: 100, rows: 30, shell: o.argv[0], argv: o.argv.slice(1), workspace: o.workspace, workspaceId: o.workspaceId, title: o.title, origin: "term" }, async () => true),
    loginShell: systemLoginShell,
  });

  // T-41: "Import from other tools". Main reads through S's guard; Go gets
  // the K10 records with the operator and machine headers.
  const machineId = opts.machineId ?? (async (workspace: string) => machines.ensure(workspace));
  registerImportIpc(ipc, {
    isOperator,
    guard: opts.importGuard ?? (() => null),
    isBypassFlag: opts.isBypassFlag ?? (() => null),
    machineId,
    home: () => fs.realpathSync(os.homedir()),
    git: runGit,
    exec: execMinimal(os.homedir()),
    sources: () => importSources(process.env.FOS_IMPORT_SOURCES),
    post: async (workspace, route, body) => {
      await machineId(workspace);
      return termApi(workspace, "POST", route, body);
    },
    // Counts only (T §3.12): one line per run, no path or name.
    telemetry: (event, counts) => console.log(`[terminals] ${event} ${JSON.stringify(counts)}`),
  });

  // Registered places for S's cwd rule: the worktrees root and this Mac's
  // project checkouts (Go returns their paths to this Mac's operator only).
  refreshPlaces = async (workspace) => {
    places.worktreesRoot = worktreesRoot(process.env, fs.realpathSync(os.homedir()), fsLike);
    if (!workspace) return;
    const r = await termApi(workspace, "GET", "/api/v1/fos/terminals/projects").catch(() => null);
    const rows = Array.isArray(r?.json) ? (r!.json as { repo_path?: unknown }[]) : [];
    places.projects = rows.map((p) => p.repo_path).filter((x): x is string => typeof x === "string" && path.isAbsolute(x));
    // Go's pins for this Mac (security.LookupHarnessPin), newest wins per command.
    pins.clear();
    const pr = await termApi(workspace, "GET", "/api/v1/fos/local/harness/pins").catch(() => null);
    for (const p of Array.isArray(pr?.json) ? (pr!.json as { command?: unknown; realpath?: unknown }[]) : []) {
      if (typeof p.command === "string" && typeof p.realpath === "string" && path.isAbsolute(p.realpath)) pins.set(p.command, p.realpath);
    }
  };

  // Launch and refusal events (security.HarnessEvent through Go's local
  // route, S H11) and pin confirmations (security.DecidePin, then
  // ConfirmHarnessPin, S H5). Named fields only: never a prompt, env or argv.
  audit = {
    record: (workspace, e) => {
      const body = {
        refused: e.refused,
        preset_id: e.presetId,
        initiator: e.initiator,
        ...(e.reason ? { reason: e.reason } : {}),
        ...(e.binaryRealpath ? { binary_realpath: e.binaryRealpath } : {}),
        ...(e.binarySha256 ? { binary_sha256: e.binarySha256 } : {}),
        ...(e.termWorkspaceId ? { term_workspace_id: e.termWorkspaceId } : {}),
        ...(e.approvalId ? { approval_id: e.approvalId } : {}),
      };
      void (async () => {
        await machines.ensure(workspace);
        const r = await termApi(workspace, "POST", "/api/v1/fos/local/harness/events", body);
        if (r.status >= 300) console.log(`[terminals] harness event not recorded (HTTP ${r.status})`);
      })().catch(() => undefined);
    },
    confirmPin: async (workspace, presetId, realpath, sha256) => {
      await machines.ensure(workspace);
      const r = await termApi(workspace, "POST", "/api/v1/fos/local/harness/pins", { preset_id: presetId, realpath, ...(sha256 ? { sha256 } : {}) });
      if (r.status >= 300) throw new Error("FounderOS couldn't confirm that binary. Try again.");
      // Every preset with this command resolves the same file on this Mac.
      const p = SEED_PRESETS.find((x) => x.id === presetId);
      if (p) pins.set(p.command, realpath);
    },
    pinned: (command) => pins.has(command),
  };

  // T-54 (CR68): the HarnessBridge's Electron end, on the window-less
  // launcher. It dials Go only with the operator secret, and every launch
  // goes through the same checks as one from the Terminals page.
  const presetFromRow = (r: Record<string, unknown>): Preset | null => {
    const arr = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : undefined);
    if (typeof r.id !== "string" || typeof r.label !== "string" || typeof r.command !== "string" || r.enabled === false) return null;
    return {
      id: r.id,
      label: r.label,
      command: r.command,
      args: arr(r.args) ?? [],
      prompt_transport: r.prompt_transport === "stdin" ? "stdin" : "argument",
      prompt_args: arr(r.prompt_args),
      session_id_args: arr(r.session_id_args),
      resume_args: arr(r.resume_args),
      fork_args: arr(r.fork_args),
    };
  };
  const launcher = createHarnessLauncher({
    engine,
    policy,
    env: process.env,
    loginShell: systemLoginShell,
    newUuid: () => crypto.randomUUID(),
    refreshPlaces: (ws) => refreshPlaces(ws),
    audit: () => audit,
    preset: async (workspace, id) => {
      const r = await termApi(workspace, "GET", "/api/v1/fos/terminals/presets");
      const rows = Array.isArray(r.json) ? (r.json as Record<string, unknown>[]) : [];
      const row = rows.find((x) => x.id === id);
      return row ? presetFromRow(row) : null;
    },
    workspace: async (workspace, termWorkspaceId) => {
      await machines.ensure(workspace);
      const ws = await termApi(workspace, "GET", "/api/v1/fos/terminals/workspaces");
      const row = (Array.isArray(ws.json) ? (ws.json as Record<string, unknown>[]) : []).find((x) => x.id === termWorkspaceId);
      if (!row || typeof row.path !== "string" || !path.isAbsolute(row.path)) return null;
      const pr = await termApi(workspace, "GET", "/api/v1/fos/terminals/projects");
      const project = (Array.isArray(pr.json) ? (pr.json as Record<string, unknown>[]) : []).find((x) => x.id === row.project_id);
      const root = typeof project?.repo_path === "string" ? project.repo_path : row.path;
      return { cwd: row.path, vars: { rootPath: root, name: typeof row.name === "string" ? row.name : path.basename(row.path), path: row.path } };
    },
  });
  const bridge = new BridgeClient({
    apiUrl: opts.apiUrl,
    secret: () => secrets.current(),
    cookie: async () => {
      const cookies = await session.defaultSession.cookies.get({ url: opts.apiUrl });
      return cookies.length ? cookies.map((c) => `${c.name}=${c.value}`).join("; ") : null;
    },
    // Node's WebSocket (undici) takes request headers; a page's can't.
    connect: (url, headers) => new (WebSocket as unknown as new (u: string, o: { headers: Record<string, string> }) => SocketLike)(url, { headers }),
    launcher,
    log: (l) => console.log(l),
  });
  void bridge.start().catch(() => undefined);

  // T-36 (K7 terminal.status): every session a window opens gets its row in
  // Go, and main reports its status and its end there; Go publishes
  // terminal.status (with the session id) to the workspace's members.
  const goSessions = new Map<string, { workspace: string; id: string }>();
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  reportOpened = (sessionId, workspace, o) => {
    if (!workspace) return;
    void (async () => {
      await machines.ensure(workspace);
      const r = await termApi(workspace, "POST", "/api/v1/fos/terminals/sessions", {
        transport: "local",
        daemon_session_id: sessionId,
        title: o.title.slice(0, 120),
        ...(o.termWorkspaceId ? { term_workspace_id: o.termWorkspaceId } : {}),
        ...(o.harnessSessionId && uuidRe.test(o.harnessSessionId) ? { harness_session_id: o.harnessSessionId } : {}),
      });
      const id = (r.json as { id?: unknown } | null)?.id;
      if (r.status < 300 && typeof id === "string") goSessions.set(sessionId, { workspace, id });
    })().catch(() => undefined);
  };
  engine.onStatus((e) => {
    const g = goSessions.get(e.sessionId);
    if (g && e.status !== "exited") void termApi(g.workspace, "PATCH", `/api/v1/fos/terminals/sessions/${g.id}`, { status: e.status }).catch(() => undefined);
  });
  engine.onExit((e) => {
    const g = goSessions.get(e.sessionId);
    if (!g) return;
    goSessions.delete(e.sessionId);
    void termApi(g.workspace, "PATCH", `/api/v1/fos/terminals/sessions/${g.id}`, {
      status: "exited",
      ...(e.code !== null ? { exit_code: e.code } : {}),
      ended_reason: e.reason === "daemon_stopped" ? "daemon_stopped" : e.reason === "killed" ? "killed" : "exit",
    }).catch(() => undefined);
  });

  // T-06: a daemon that kept running across a quit is picked up now; one
  // that isn't there stays unstarted until a terminal is needed.
  void engine.restore().then(
    (n) => n > 0 && console.log(`[terminals] reattached ${n} running terminal(s)`),
    () => undefined,
  );

  handle = {
    engine,
    onQuit: async () => {
      bridge.stop();
      poller.stop();
      await engine.endLocalPtys();
      engine.detachAll();
    },
  };
  return handle;
}

export function terminalsHandle(): TerminalsHandle | null {
  return handle;
}
