// Terminal projects on this Mac (T-24, T §3.7). A project is a folder that
// realpaths inside home, exists and is a git repo's top level. Go stores it
// against this Mac's own_machine row and serves its path only to the
// operator on this machine (X-FOS-Machine-ID); this file is the Mac's half:
// the folder checks Go can't make, and the header that names the machine.

import path from "node:path";
import type { GitRunner } from "./git";

export const MACHINE_HEADER = "X-FOS-Machine-ID";

export type FolderProblem = "outside_home" | "missing" | "not_git" | "home_itself";

export type FolderCheck = { ok: true; path: string } | { ok: false; reason: FolderProblem };

// True when real is home itself or a folder under it (both already realpaths).
export function insideHome(real: string, home: string): boolean {
  const rel = path.relative(home, real);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export interface FolderDeps {
  home: string; // realpath of the user's home
  realpath(p: string): string | null;
  git: GitRunner;
}

// Checks a folder the operator picked. The answer's path is the repo's top
// level, realpathed, so a symlink can't carry a project out of home.
export async function checkProjectFolder(requested: string, deps: FolderDeps): Promise<FolderCheck> {
  if (typeof requested !== "string" || !path.isAbsolute(requested) || requested.includes("\0")) {
    return { ok: false, reason: "missing" };
  }
  const real = deps.realpath(requested);
  if (!real) return { ok: false, reason: "missing" };
  if (!insideHome(real, deps.home)) return { ok: false, reason: "outside_home" };
  if (real === deps.home) return { ok: false, reason: "home_itself" };
  const top = await deps.git(["rev-parse", "--show-toplevel"], { cwd: real, home: deps.home, timeoutMs: 5000 });
  if (top.code !== 0) return { ok: false, reason: "not_git" };
  const root = deps.realpath(top.stdout.trim());
  if (!root || !insideHome(root, deps.home) || root === deps.home) return { ok: false, reason: "outside_home" };
  return { ok: true, path: root };
}

export const FOLDER_MESSAGES: Record<FolderProblem, string> = {
  outside_home: "Projects live in your home folder. That folder is outside it.",
  missing: "That folder doesn't exist.",
  not_git: "That folder isn't a git repository.",
  home_itself: "Pick a project folder inside your home folder, not your home folder itself.",
};

// The headers Electron main adds to its own requests to the terminals
// routes: the machine, beside the operator header the session injector
// already adds (W01-SEC-07a). The renderer never sets either.
export function machineHeaders(machineId: string | null): Record<string, string> {
  return machineId && /^[0-9a-f-]{36}$/i.test(machineId) ? { [MACHINE_HEADER]: machineId } : {};
}
