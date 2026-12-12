// "This Mac" as a FounderOS worker (spec/modules/M06-compute.md 6.4 step 2,
// item M06-U05; spec/modules/M02-studio.md 6.17 Mac setup).
//
// The Add a Mac dialog registers the Mac (POST /api/v1/fos/compute/machines,
// role studio_worker) and shows its token once. It then hands the token to
// window.fos.worker.installLocal, which lands here in the main process:
//   - worker.json (mode 0600) at ~/Library/Application Support/FounderOS
//   - the watcher program next to it (bin/fos-watcher)
//   - ~/Library/LaunchAgents/com.founderos.watcher.plist
//   - launchctl bootstrap gui/<uid>
// The token is written to worker.json only. It is never returned, logged or
// kept in memory after the write; status() reports its last 4 characters.
//
// registerLocal does the whole "This Mac" flow from the main process with the
// app's own session: it registers the Mac in M06 with role studio_worker,
// makes its Studio profile, installs, and hands the token back once so the
// dialog can show it once (M06 3.4).
//
// This module has no Electron import, so node:test covers it directly.

import { constants as fsc, promises as fs } from "node:fs";
import path from "node:path";

export const LABEL = "com.founderos.watcher";
const TOKEN_RE = /^fosw_[0-9a-f]{32}_[A-Za-z0-9_-]{20,}$/;
const TOKEN_ANYWHERE = /fosw_[A-Za-z0-9_-]+/g;

export interface WorkerPaths {
  supportDir: string;
  configPath: string;
  binDir: string;
  watcherPath: string;
  logPath: string;
  stateDir: string;
  agentsDir: string;
  plistPath: string;
}

export interface Exec {
  (cmd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
}

export interface Deps {
  paths: WorkerPaths;
  uid: number;
  launchctl: string;
  // Where to copy the watcher program from (null: none in this build).
  watcherSource: string | null;
  exec: Exec;
  // PATH for the LaunchAgent: launchd starts it with /usr/bin:/bin:/usr/sbin:/sbin.
  agentPath: string;
}

export interface InstallInput {
  token: string;
  apiUrl: string;
}

export interface InstallResult {
  installed: true;
  label: string;
  configPath: string;
  plistPath: string;
  tokenHint: string;
}

export interface WorkerStatus {
  supported: boolean;
  installed: boolean;
  loaded: boolean;
  running: boolean;
  pid: number | null;
  apiUrl: string | null;
  tokenHint: string | null;
  watcherPresent: boolean;
  lastLog: string | null;
}

export function pathsFor(home: string, env: NodeJS.ProcessEnv = process.env): WorkerPaths {
  const supportDir = env.FOS_WORKER_HOME || path.join(home, "Library", "Application Support", "FounderOS");
  const agentsDir = env.FOS_LAUNCH_AGENTS_DIR || path.join(home, "Library", "LaunchAgents");
  const binDir = path.join(supportDir, "bin");
  return {
    supportDir,
    configPath: path.join(supportDir, "worker.json"),
    binDir,
    watcherPath: path.join(binDir, "fos-watcher"),
    logPath: path.join(supportDir, "watcher.log"),
    stateDir: env.FOS_WORKER_STATE || path.join(home, ".fos-worker"),
    agentsDir,
    plistPath: path.join(agentsDir, `${LABEL}.plist`),
  };
}

export function tokenHint(token: string): string {
  return `ending ${token.slice(-4)}`;
}

/** Remove anything that looks like a machine token. */
export function scrub(text: string): string {
  return text.replace(TOKEN_ANYWHERE, "fosw_…");
}

export function validateInstall(input: unknown): InstallInput {
  const i = (input ?? {}) as Record<string, unknown>;
  const token = typeof i.token === "string" ? i.token.trim() : "";
  if (!TOKEN_RE.test(token)) {
    throw new Error("That isn't a FounderOS machine token (they start with fosw_).");
  }
  const raw = typeof i.apiUrl === "string" ? i.apiUrl.trim() : "";
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("The FounderOS API address isn't a URL.");
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || u.search || u.hash) {
    throw new Error("The FounderOS API address must be a plain http(s) URL.");
  }
  return { token, apiUrl: `${u.origin}${u.pathname.replace(/\/+$/, "")}` };
}

function xml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

export function plistXml(p: WorkerPaths, agentPath: string): string {
  const args = [p.watcherPath, "--config", p.configPath, "--state", p.stateDir];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>${args.map((a) => `<string>${xml(a)}</string>`).join("")}</array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml(agentPath)}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>${xml(p.logPath)}</string>
  <key>StandardErrorPath</key><string>${xml(p.logPath)}</string>
</dict>
</plist>
`;
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p, fsc.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function writeAtomic(file: string, data: string, mode: number): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, data, { mode });
  await fs.chmod(tmp, mode);
  await fs.rename(tmp, file);
}

export async function installLocal(input: unknown, d: Deps): Promise<InstallResult> {
  const { token, apiUrl } = validateInstall(input);
  const p = d.paths;
  const source = d.watcherSource;
  if (!source || !(await exists(source))) {
    if (!(await exists(p.watcherPath))) {
      throw new Error(
        "The watcher program isn't in this build of FounderOS. Build it with workers/studio/scripts/install-mac.sh --build-only, then try again.",
      );
    }
  }
  await fs.mkdir(p.supportDir, { recursive: true, mode: 0o700 });
  await fs.chmod(p.supportDir, 0o700);
  await fs.mkdir(p.binDir, { recursive: true, mode: 0o755 });
  await fs.mkdir(p.stateDir, { recursive: true, mode: 0o700 });
  if (source && (await exists(source)) && path.resolve(source) !== path.resolve(p.watcherPath)) {
    const tmp = `${p.watcherPath}.${process.pid}.tmp`;
    await fs.copyFile(source, tmp);
    await fs.chmod(tmp, 0o755);
    await fs.rename(tmp, p.watcherPath);
  }
  await writeAtomic(p.configPath, `${JSON.stringify({ api_url: apiUrl, token })}\n`, 0o600);
  await fs.mkdir(p.agentsDir, { recursive: true });
  await writeAtomic(p.plistPath, plistXml(p, d.agentPath), 0o644);
  const domain = `gui/${d.uid}`;
  await d.exec(d.launchctl, ["bootout", `${domain}/${LABEL}`]); // not loaded yet is fine
  const r = await d.exec(d.launchctl, ["bootstrap", domain, p.plistPath]);
  if (r.code !== 0) {
    throw new Error(`launchctl couldn't start the watcher: ${scrub((r.stderr || r.stdout).trim()).slice(0, 300) || `exit ${r.code}`}`);
  }
  return { installed: true, label: LABEL, configPath: p.configPath, plistPath: p.plistPath, tokenHint: tokenHint(token) };
}

async function lastLine(file: string): Promise<string | null> {
  try {
    const fh = await fs.open(file, "r");
    try {
      const { size } = await fh.stat();
      const len = Math.min(size, 8192);
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, size - len);
      const lines = buf.toString("utf8").split("\n").map((l) => l.trim()).filter(Boolean);
      return lines.length ? scrub(lines[lines.length - 1]).slice(0, 300) : null;
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
}

export async function status(d: Deps): Promise<WorkerStatus> {
  const p = d.paths;
  let apiUrl: string | null = null;
  let hint: string | null = null;
  try {
    const cfg = JSON.parse(await fs.readFile(p.configPath, "utf8")) as { api_url?: string; token?: string };
    apiUrl = typeof cfg.api_url === "string" ? cfg.api_url : null;
    hint = typeof cfg.token === "string" && cfg.token ? tokenHint(cfg.token) : null;
  } catch {
    /* not installed */
  }
  const installed = apiUrl !== null && (await exists(p.plistPath));
  const r = await d.exec(d.launchctl, ["print", `gui/${d.uid}/${LABEL}`]);
  const loaded = r.code === 0;
  const state = /^\s*state = (\S+)/m.exec(r.stdout)?.[1] ?? null;
  const pid = /^\s*pid = (\d+)/m.exec(r.stdout)?.[1];
  return {
    supported: true,
    installed,
    loaded,
    running: loaded && state === "running",
    pid: pid ? Number(pid) : null,
    apiUrl,
    tokenHint: hint,
    watcherPresent: await exists(p.watcherPath),
    lastLog: await lastLine(p.logPath),
  };
}

export async function uninstall(d: Deps): Promise<{ removed: string[] }> {
  const p = d.paths;
  await d.exec(d.launchctl, ["bootout", `gui/${d.uid}/${LABEL}`]);
  const removed: string[] = [];
  // worker.json holds the token: it goes. The log and the program stay, so a
  // later install is quick and the history is readable.
  for (const f of [p.plistPath, p.configPath]) {
    if (await exists(f)) {
      await fs.rm(f, { force: true });
      removed.push(f);
    }
  }
  return { removed };
}

// ---------- register and install in one step ----------

export interface RegisterInput {
  name: string;
  workspaceId: string;
  canGrade?: boolean;
}

export interface RegisterDeps extends Deps {
  apiUrl: string;
  // The app's FounderOS session cookie for apiUrl ("name=value"), or null when signed out.
  sessionCookie: () => Promise<string | null>;
  fetch: typeof fetch;
}

export interface RegisterResult extends InstallResult {
  computerId: string;
  // Shown once by the dialog, then dropped; never stored by the main process.
  token: string;
  studioProfile: "created" | "exists" | "needs_admin";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function apiError(r: Response): Promise<string> {
  try {
    const b = (await r.json()) as { error?: { message?: string; code?: string } };
    return scrub(b.error?.message || b.error?.code || `HTTP ${r.status}`);
  } catch {
    return `HTTP ${r.status}`;
  }
}

export async function registerLocal(input: unknown, d: RegisterDeps): Promise<RegisterResult> {
  const i = (input ?? {}) as Record<string, unknown>;
  const name = typeof i.name === "string" ? i.name.trim() : "";
  const ws = typeof i.workspaceId === "string" ? i.workspaceId.trim().toLowerCase() : "";
  if (!name || name.length > 60) throw new Error("A name is 1 to 60 characters.");
  if (!UUID_RE.test(ws)) throw new Error("No workspace is selected.");
  const cookie = await d.sessionCookie();
  if (!cookie) throw new Error("Sign in to FounderOS first.");
  const headers = { "content-type": "application/json", cookie, "x-workspace-id": ws };
  const base = d.apiUrl.replace(/\/+$/, "");
  const made = await d.fetch(`${base}/api/v1/fos/compute/machines`, {
    method: "POST",
    headers,
    body: JSON.stringify({ name, platform: "macos", role: "studio_worker" }),
  });
  if (made.status !== 201) throw new Error(`FounderOS didn't add this Mac: ${await apiError(made)}`);
  const m = (await made.json()) as { computer?: { id?: string }; token?: string };
  const token = m.token ?? "";
  const computerId = m.computer?.id ?? "";
  if (!token || !computerId) throw new Error("FounderOS answered without a machine token.");
  let studioProfile: RegisterResult["studioProfile"] = "created";
  const prof = await d.fetch(`${base}/api/v1/fos/studio/workers`, {
    method: "POST",
    headers,
    body: JSON.stringify({ computer_id: computerId, can_grade: i.canGrade === true }),
  });
  if (prof.status === 409) studioProfile = "exists";
  else if (prof.status === 403) studioProfile = "needs_admin";
  else if (prof.status !== 201) throw new Error(`FounderOS added this Mac but not its Studio profile: ${await apiError(prof)}`);
  // This Mac reaches FounderOS where the app already does.
  const installed = await installLocal({ token, apiUrl: base }, d);
  return { ...installed, computerId, token, studioProfile };
}
