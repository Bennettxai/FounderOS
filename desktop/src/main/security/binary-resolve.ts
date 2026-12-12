// Harness binary resolution (S-H-07, S §3 H5, THREAT-MODEL.md §5 H5). T's
// launcher asks this for the program its H4 argv runs; it never searches
// PATH itself.
//
// The rule:
// - Only directories from a fixed list: terminalPath() with every relative
//   entry dropped. A preset whose command is an absolute path is accepted
//   only when its folder is on that list.
// - Never inside a worktree, a project, the launch cwd or FOS_WORKTREES_DIR,
//   whether the PATH entry is there or a symlink resolves there. So a
//   `node_modules/.bin/claude`, a relative or direnv-added PATH entry, or a
//   link into a checkout never runs.
// - The binary (its realpath) is a regular executable file owned by the
//   owner or root and not group- or world-writable; the folder it is found in
//   and the folder it resolves into are owned by the owner or root and not
//   world-writable.
// - Pinned by place (Q-S-1): when the preset's pinned realpath differs from
//   today's, the answer is needs_confirm and nothing launches until the
//   owner confirms the new realpath. The sha256 is recorded for forensics
//   (the launch event, migration 351), never enforced.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type BinaryRefusal = "not_installed" | "bad_command" | "needs_confirm";

export type Resolved =
  | { ok: true; realpath: string; sha256?: string; dir: string }
  | { ok: false; reason: string; code: BinaryRefusal; needsConfirm?: boolean; realpath?: string; skipped?: Skip[] };

/** A candidate passed over, and why (for the launch sheet and the tests). */
export interface Skip {
  path: string;
  why: "relative_dir" | "inside_workspace" | "not_owner" | "writable_by_others" | "dir_writable_by_others" | "not_executable" | "not_file";
}

/** What the resolver can see of the file system (a seam for tests). */
export interface ResolveFs {
  realpath(p: string): string | null;
  stat(p: string): { uid: number; mode: number; isFile: boolean; isDir: boolean; size: number } | null;
  executable(p: string): boolean;
  sha256(p: string): string | null;
}

export const nodeFs: ResolveFs = {
  realpath: (p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return null;
    }
  },
  stat: (p) => {
    try {
      const s = fs.statSync(p);
      return { uid: s.uid, mode: s.mode, isFile: s.isFile(), isDir: s.isDirectory(), size: s.size };
    } catch {
      return null;
    }
  },
  executable: (p) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
  sha256: (p) => {
    // Harness binaries are large; stream in chunks and stop past 1 GB.
    let fd: number | null = null;
    try {
      fd = fs.openSync(p, fs.constants.O_RDONLY);
      const h = crypto.createHash("sha256");
      const buf = Buffer.alloc(1 << 20);
      let total = 0;
      for (;;) {
        const n = fs.readSync(fd, buf, 0, buf.length, null);
        if (n <= 0) break;
        total += n;
        if (total > 1 << 30) return null;
        h.update(buf.subarray(0, n));
      }
      return h.digest("hex");
    } catch {
      return null;
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
  },
};

export interface ResolverDeps {
  /** The fixed search list: terminalPath() split on ':'. Relative entries are dropped here. */
  pathDirs: () => string[];
  /** Folders no binary may come from: FOS_WORKTREES_DIR, every registered project, and so on. */
  workspaceRoots: () => string[];
  /** The owner's uid (process.getuid()). */
  uid: number;
  /** The realpath confirmed for this preset on this machine, or null when none is pinned yet. */
  pinned?: (command: string) => string | null;
  /** Hash the binary (forensics only). Default true. */
  hash?: boolean;
  fs?: ResolveFs;
}

export const NOT_INSTALLED = (cmd: string) => `${cmd} isn't installed in a folder FounderOS launches harnesses from.`;
export const CHANGED = (cmd: string) => `${cmd} now resolves to a different file. Confirm it before FounderOS launches it.`;

function inside(p: string, root: string): boolean {
  const rel = path.relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

const ownerOk = (uid: number, owner: number) => uid === owner || uid === 0;

/** The fixed search list: absolute entries only, in order, each once. */
export function searchDirs(dirs: readonly string[]): { use: string[]; relative: string[] } {
  const use: string[] = [];
  const relative: string[] = [];
  for (const d of dirs) {
    if (!d) continue;
    if (!path.isAbsolute(d)) relative.push(d);
    else if (!use.includes(path.resolve(d))) use.push(path.resolve(d));
  }
  return { use, relative };
}

/**
 * The harness binary for `command`, from `cwd`. `command` is a preset's
 * program: a bare name, or an absolute path whose folder is on the list.
 */
export function resolveHarnessBinary(command: string, ctx: { cwd: string }, deps: ResolverDeps): Resolved {
  const f = deps.fs ?? nodeFs;
  if (typeof command !== "string" || command.length === 0 || command.includes("\0") || /\s/.test(command)) {
    return { ok: false, code: "bad_command", reason: "A harness's command is a program name or an absolute path, nothing else." };
  }
  const { use, relative } = searchDirs(deps.pathDirs());
  const skipped: Skip[] = relative.map((d) => ({ path: d, why: "relative_dir" as const }));
  const roots = [ctx.cwd, ...deps.workspaceRoots()]
    .filter((r) => typeof r === "string" && path.isAbsolute(r))
    .flatMap((r) => [path.normalize(r), f.realpath(r)])
    .filter((r): r is string => !!r && r !== "/");
  const inWorkspace = (p: string) => roots.some((r) => inside(p, r));

  let candidates: { dir: string; file: string }[];
  if (path.isAbsolute(command)) {
    const dir = path.dirname(path.normalize(command));
    if (!use.includes(dir)) {
      return { ok: false, code: "bad_command", reason: `${command} isn't in a folder FounderOS launches harnesses from.`, skipped };
    }
    candidates = [{ dir, file: path.normalize(command) }];
  } else if (command.includes("/")) {
    return { ok: false, code: "bad_command", reason: "A harness's command is a program name or an absolute path, nothing else." };
  } else {
    candidates = use.map((dir) => ({ dir, file: path.join(dir, command) }));
  }

  for (const { dir, file } of candidates) {
    if (inWorkspace(dir)) {
      if (f.stat(file)) skipped.push({ path: file, why: "inside_workspace" });
      continue;
    }
    const real = f.realpath(file);
    if (!real) continue;
    if (inWorkspace(real)) {
      skipped.push({ path: file, why: "inside_workspace" });
      continue;
    }
    const st = f.stat(real);
    if (!st || !st.isFile) {
      skipped.push({ path: file, why: "not_file" });
      continue;
    }
    if (!ownerOk(st.uid, deps.uid)) {
      skipped.push({ path: file, why: "not_owner" });
      continue;
    }
    if ((st.mode & 0o022) !== 0) {
      skipped.push({ path: file, why: "writable_by_others" });
      continue;
    }
    const dirs = [...new Set([dir, f.realpath(dir) ?? dir, path.dirname(real)])];
    if (
      dirs.some((d) => {
        const ds = f.stat(d);
        return !ds || !ds.isDir || !ownerOk(ds.uid, deps.uid) || (ds.mode & 0o002) !== 0;
      })
    ) {
      skipped.push({ path: file, why: "dir_writable_by_others" });
      continue;
    }
    if (!f.executable(real)) {
      skipped.push({ path: file, why: "not_executable" });
      continue;
    }
    const pin = deps.pinned?.(command) ?? null;
    if (pin && pin !== real) {
      return { ok: false, code: "needs_confirm", needsConfirm: true, realpath: real, reason: CHANGED(command), skipped };
    }
    const sha256 = deps.hash === false ? undefined : (f.sha256(real) ?? undefined);
    return { ok: true, realpath: real, sha256, dir };
  }
  return { ok: false, code: "not_installed", reason: NOT_INSTALLED(command), skipped };
}
