// The harness policy T's launcher calls (S §3 H2, H3, H5; S-H-03, S-H-05,
// S-H-07; T §3.9). It implements T's HarnessPolicy
// (terminals/harness/policy.ts): isBypassFlag is the one list, resolveBinary
// is binary-resolve.ts, and checkCwd is the cwd rule below. T keeps no copy
// of any of it (CR65).
//
// H2, the cwd rule for every launch: the realpath of the folder must be
// inside a registered place on this Mac, FOS_WORKTREES_DIR or an imported or
// added project's checkout, and never $HOME itself, /, ~/FounderOS/run,
// ~/.ssh, ~/Library, the worktrees root itself, or a link that resolves
// outside a registered place. An agent's own guard approves reads below its
// cwd, so the cwd is where FounderOS draws the line.
//
// A plain shell (the daemon's open without a harness) gets the looser
// checkShellCwd: inside home, never in ~/FounderOS/run, ~/.ssh or ~/Library.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HarnessPolicy } from "../terminals/harness/policy";
import { isBypassFlag } from "./bypass-flags";
import { resolveHarnessBinary, type ResolveFs, type Resolved } from "./binary-resolve";

/** Folders under home no terminal starts in (relative to home; "" is home itself, harness only). */
export const NEVER_CWD = ["FounderOS/run", ".ssh", "Library"] as const;

export type CwdCheck = { ok: true; realpath: string } | { ok: false; reason: string; code: CwdRefusal };
export type CwdRefusal = "missing" | "outside_home" | "home_itself" | "root" | "forbidden" | "not_registered" | "worktrees_root";

export const CWD_MESSAGES: Record<CwdRefusal, string> = {
  missing: "That folder doesn't exist.",
  outside_home: "Agents start only in folders inside your home folder.",
  home_itself: "Agents start in a project or a workspace, never in your home folder itself.",
  root: "Agents never start at the top of the disk.",
  forbidden: "Agents and terminals never start in FounderOS's run folder, ~/.ssh or ~/Library.",
  not_registered: "Agents start only in a FounderOS workspace or a project you've added or imported on this Mac.",
  worktrees_root: "Pick one workspace inside the worktrees folder, not the folder that holds them all.",
};

function inside(p: string, root: string): boolean {
  const rel = path.relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

const real = (p: string): string | null => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

/** Both spellings of each folder: as given under home, and its realpath when it exists. */
function neverRoots(home: string): string[] {
  const out: string[] = [];
  for (const rel of NEVER_CWD) {
    const p = path.join(home, rel);
    out.push(p);
    const r = real(p);
    if (r) out.push(r);
  }
  return out;
}

function homeOf(home?: string): string {
  const h = home ?? os.homedir();
  return real(h) ?? path.resolve(h);
}

/** Realpath, home and the never-list: what both cwd checks share. */
function baseCheck(cwd: unknown, home: string): CwdCheck {
  if (typeof cwd !== "string" || !path.isAbsolute(cwd) || cwd.includes("\0")) return { ok: false, code: "missing", reason: CWD_MESSAGES.missing };
  const r = real(cwd);
  if (!r) return { ok: false, code: "missing", reason: CWD_MESSAGES.missing };
  try {
    if (!fs.statSync(r).isDirectory()) return { ok: false, code: "missing", reason: CWD_MESSAGES.missing };
  } catch {
    return { ok: false, code: "missing", reason: CWD_MESSAGES.missing };
  }
  if (r === "/") return { ok: false, code: "root", reason: CWD_MESSAGES.root };
  if (!inside(r, home)) return { ok: false, code: "outside_home", reason: CWD_MESSAGES.outside_home };
  if (neverRoots(home).some((n) => inside(r, n))) return { ok: false, code: "forbidden", reason: CWD_MESSAGES.forbidden };
  return { ok: true, realpath: r };
}

/** The daemon's plain open (no harness): inside home, never in the forbidden folders. */
export function checkShellCwd(cwd: unknown, opts: { home?: string } = {}): CwdCheck {
  return baseCheck(cwd, homeOf(opts.home));
}

export interface Places {
  /** FOS_WORKTREES_DIR, realpathed (worktreesRoot in terminals/worktrees.ts), or null. */
  worktreesRoot: string | null;
  /** Every project checkout registered on this Mac (added or imported). */
  projects: readonly string[];
}

/** H2: the cwd of every harness launch. */
export function checkHarnessCwd(cwd: unknown, places: Places, opts: { home?: string } = {}): CwdCheck {
  const home = homeOf(opts.home);
  const b = baseCheck(cwd, home);
  if (!b.ok) return b;
  const r = b.realpath;
  if (r === home) return { ok: false, code: "home_itself", reason: CWD_MESSAGES.home_itself };
  const usable = (p: string | null | undefined): string | null => {
    if (!p || !path.isAbsolute(p)) return null;
    const rp = real(p);
    // A registered place must itself be a folder under home, not home, and not forbidden.
    if (!rp || rp === home || !inside(rp, home) || neverRoots(home).some((n) => inside(rp, n))) return null;
    return rp;
  };
  const wt = usable(places.worktreesRoot);
  if (wt && r === wt) return { ok: false, code: "worktrees_root", reason: CWD_MESSAGES.worktrees_root };
  const roots = [wt, ...places.projects.map(usable)].filter((x): x is string => !!x);
  if (!roots.some((root) => inside(r, root))) return { ok: false, code: "not_registered", reason: CWD_MESSAGES.not_registered };
  return { ok: true, realpath: r };
}

/**
 * The project checkouts registered on this Mac, machine-wide. T's projects
 * and import code report what Go holds for this machine (add, list, import);
 * the policy reads it on every launch. Paths only, never sent anywhere.
 */
export class PlaceRegistry {
  private byWorkspace = new Map<string, Set<string>>();
  set(workspace: string, projects: readonly string[]): void {
    this.byWorkspace.set(workspace, new Set(projects.filter((p) => typeof p === "string" && path.isAbsolute(p))));
  }
  add(workspace: string, project: string): void {
    if (typeof project !== "string" || !path.isAbsolute(project)) return;
    const s = this.byWorkspace.get(workspace) ?? new Set<string>();
    s.add(project);
    this.byWorkspace.set(workspace, s);
  }
  projects(): string[] {
    return [...new Set([...this.byWorkspace.values()].flatMap((s) => [...s]))];
  }
}

export type PromptCheck = { ok: true } | { ok: false; reason: string };

/**
 * A prompt passed as an argument is argv bytes (H4), but the harness's own
 * option parser still reads it. A prompt starting with "-" after a preset
 * that has no "--" before it would be parsed as an option, a bypass flag
 * included. Refused unless the preset ends its prompt args with "--".
 */
export function checkPromptArg(preset: { prompt_transport: string; prompt_args?: readonly string[] | null }, prompt: string | undefined): PromptCheck {
  if (prompt === undefined || prompt === "" || preset.prompt_transport !== "argument") return { ok: true };
  if (!prompt.startsWith("-")) return { ok: true };
  const pa = preset.prompt_args ?? [];
  if (pa.length > 0 && pa[pa.length - 1] === "--") return { ok: true };
  return { ok: false, reason: "This harness would read a prompt that starts with a dash as an option. Start the prompt with a word." };
}

/**
 * S-H-05: each FounderOS-seeded preset's guarded default. `args` is the
 * exact launch args; the seed may add nothing else that changes a guard.
 * Codex runs with its workspace-write sandbox and on-request approvals;
 * every other harness with no permission, sandbox or approval flag at all,
 * so it starts in its own default mode.
 */
export const GUARDED_DEFAULTS: Record<string, { args: string[] }> = {
  claude: { args: [] },
  amp: { args: [] },
  codex: { args: ["--sandbox", "workspace-write", "--ask-for-approval", "on-request"] },
  gemini: { args: [] },
  mastracode: { args: [] },
  opencode: { args: [] },
  omp: { args: [] },
  pi: { args: [] },
  copilot: { args: [] },
  vibe: { args: [] },
  kimi: { args: [] },
  grok: { args: [] },
  "cursor-agent": { args: [] },
  droid: { args: [] },
  polygraph: { args: ["session", "start"] },
  kiro: { args: ["chat"] },
  agy: { args: [] },
  fx: { args: [] },
  hermes: { args: ["chat"] },
};

/** Options that set a harness's permission, sandbox or approval mode (any value). */
export const GUARD_OPTIONS = /^(--?(permission-mode|sandbox|s|ask-for-approval|a|approval-mode|approval-policy|dangerously[\w-]*|trust[\w-]*|allow[\w-]*|skip[\w-]*|auto[\w-]*|full-auto|config|c|settings))(=.*)?$/i;

export interface SeedProblem {
  id: string;
  problem: string;
}

/** Every way a seeded preset departs from its guarded default. */
export function seededPresetProblems(p: { id: string; args: readonly string[]; prompt_args?: readonly string[] | null; session_id_args?: readonly string[] | null; resume_args?: readonly string[] | null; fork_args?: readonly string[] | null; resume_latest_args?: readonly string[] | null }): SeedProblem[] {
  const out: SeedProblem[] = [];
  const want = GUARDED_DEFAULTS[p.id];
  if (!want) return [{ id: p.id, problem: "no guarded default is written down for this seed" }];
  if (JSON.stringify([...p.args]) !== JSON.stringify(want.args)) out.push({ id: p.id, problem: `args differ from the guarded default` });
  const lists = { args: p.args, prompt_args: p.prompt_args, session_id_args: p.session_id_args, resume_args: p.resume_args, fork_args: p.fork_args, resume_latest_args: p.resume_latest_args };
  for (const [field, list] of Object.entries(lists)) {
    for (const a of list ?? []) {
      if (isBypassFlag(a)) out.push({ id: p.id, problem: `${field} carries a bypass flag` });
      else if (field !== "args" && GUARD_OPTIONS.test(a)) out.push({ id: p.id, problem: `${field} sets a guard option (${a})` });
    }
  }
  return out;
}

export interface PolicyDeps {
  home?: string;
  /** terminalPath() split on ':' (binary-resolve drops relative entries). */
  pathDirs: () => string[];
  places: () => Places;
  uid?: number;
  pinned?: (command: string) => string | null;
  fs?: ResolveFs;
}

/** T's HarnessPolicy, built from S's modules. */
export function createHarnessPolicy(deps: PolicyDeps): HarnessPolicy & { resolveBinary(command: string, ctx: { cwd: string }): Resolved } {
  return {
    isBypassFlag: (arg: string) => isBypassFlag(arg),
    checkCwd: (cwd: string) => {
      const c = checkHarnessCwd(cwd, deps.places(), { home: deps.home });
      return c.ok ? c : { ok: false, reason: c.reason };
    },
    resolveBinary: (command: string, ctx: { cwd: string }) => {
      const p = deps.places();
      return resolveHarnessBinary(command, ctx, {
        pathDirs: deps.pathDirs,
        workspaceRoots: () => [p.worktreesRoot, ...p.projects].filter((x): x is string => !!x),
        uid: deps.uid ?? process.getuid?.() ?? -1,
        pinned: deps.pinned,
        fs: deps.fs,
      });
    },
  };
}
