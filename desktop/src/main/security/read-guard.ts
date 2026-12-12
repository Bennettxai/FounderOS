// The importer's one door (S-I-01, S-I-02, S §4 I1, I2, I4; T §3.12). T's
// importer reads only through this guard, as T's ReadGuard interface
// (terminals/importer/guard.ts); it never imports fs or a SQLite driver
// itself (semgrep fos-ts-importer-raw-fs).
//
// For every open it is asked for, before any open:
// 1. the path is absolute, and its realpath exists inside home;
// 2. never-read.json, checked on both the path as asked and its realpath,
//    refuses it (never_read): that list wins over everything;
// 3. import-allow.json must list the realpath for that source and that kind
//    of read (not_allowed otherwise);
// 4. a file must be a regular file within the byte cap (too_large).
// Then one read-only open of the realpath with O_NOFOLLOW, checked to be the
// same file the checks saw. SQLite files are opened with mode=ro and
// query_only on, for one of the importer's fixed statements only, and never
// checkpointed (a read-only connection can't). Listing a folder opens no
// file, and a never-read folder isn't listed at all.
//
// The guard keeps an audit in memory (what it opened, listed and refused,
// as machine paths) for the dry run and the canary tests. It never logs,
// and nothing in it leaves the process unless a caller prints it.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { GuardRefused, type GuardEntry, type GuardRefusal, type GuardSource, type ReadGuard } from "../terminals/importer/guard";
import { FIXED_STATEMENTS } from "../terminals/importer/sql";
import allowJson from "./import-allow.json";
import neverJson from "./never-read.json";

export interface NeverRead {
  files: string[];
  dirs: string[];
  anywhere: string[];
  fields: Record<string, string[]>;
  columns: Record<string, string[]>;
  settings: string[];
}
export type ImportAllow = Record<GuardSource, { read: string[]; sqlite: string[] }>;

/** The lists as shipped. T's tests import these too, never a copy (S-I-11). */
export const NEVER_READ: NeverRead = neverJson as NeverRead;
export const IMPORT_ALLOW: ImportAllow = (() => {
  const { $comment: _c, ...rest } = allowJson as unknown as ImportAllow & { $comment?: string };
  return rest as ImportAllow;
})();
export const GUARD_SOURCES: GuardSource[] = ["paradev", "orca", "detector", "disk", "repo"];

/** A path glob relative to home: `*` is one segment, `**` any depth. */
export function globRegExp(pattern: string): RegExp {
  let re = "";
  for (let i = 0; i < pattern.length; ) {
    if (pattern.startsWith("**/", i)) {
      re += "(?:.*/)?";
      i += 3;
    } else if (pattern.startsWith("**", i)) {
      re += ".*";
      i += 2;
    } else if (pattern[i] === "*") {
      re += "[^/]*";
      i++;
    } else {
      re += pattern[i].replace(/[.+^${}()|[\]\\?]/g, "\\$&");
      i++;
    }
  }
  return new RegExp(`^${re}$`);
}

/** Why a path relative to home is on the never-read list, or null. */
export function neverReadReason(rel: string, list: NeverRead = NEVER_READ): string | null {
  const r = rel.split(path.sep).join("/").replace(/^\.\/+/, "");
  for (const f of list.files) if (globRegExp(f).test(r)) return `file ${f}`;
  for (const d of list.dirs) if (r === d || r.startsWith(`${d}/`)) return `folder ${d}`;
  const segs = r.split("/");
  for (const a of list.anywhere) {
    const re = globRegExp(a);
    if (segs.some((s) => re.test(s))) return `name ${a}`;
  }
  return null;
}

export function allowedFor(rel: string, source: GuardSource, kind: "read" | "sqlite", allow: ImportAllow = IMPORT_ALLOW): boolean {
  const r = rel.split(path.sep).join("/");
  return (allow[source]?.[kind] ?? []).some((p) => globRegExp(p).test(r));
}

/** An importer statement the guard will run: fixed, one SELECT, explicit columns, no secret column. */
export function sqlProblem(sql: string, list: NeverRead = NEVER_READ): string | null {
  if (!FIXED_STATEMENTS.includes(sql)) return "not one of the importer's fixed statements";
  const s = sql.trim();
  if (!/^SELECT\s/i.test(s)) return "not a SELECT";
  if (s.includes(";")) return "more than one statement";
  if (/\*/.test(s)) return "selects *";
  const cols = Object.values(list.columns).flat();
  for (const c of [...cols, ...list.settings]) if (new RegExp(`\\b${c}\\b`, "i").test(s)) return `names ${c}`;
  if (/\b(PRAGMA|ATTACH|INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|VACUUM)\b/i.test(s)) return "not read-only";
  return null;
}

export interface GuardAudit {
  opens: { path: string; how: "read" | "sqlite"; flags: string; source: GuardSource }[];
  listed: string[];
  refused: { path: string; source: GuardSource; reason: GuardRefusal; why?: string }[];
}

export interface GuardOptions {
  home: string;
  allow?: ImportAllow;
  never?: NeverRead;
}

export type S22ReadGuard = ReadGuard & { opens: GuardAudit["opens"]; audit(): GuardAudit };

function inside(p: string, root: string): boolean {
  const rel = path.relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** S's read guard for one home (the realpath of the owner's home, or a fixture's). */
export function createReadGuard(opts: GuardOptions): S22ReadGuard {
  const home = fs.realpathSync(opts.home);
  const allow = opts.allow ?? IMPORT_ALLOW;
  const never = opts.never ?? NEVER_READ;
  const audit: GuardAudit = { opens: [], listed: [], refused: [] };

  const real = (p: string): string | null => {
    if (typeof p !== "string" || !path.isAbsolute(p) || p.includes("\0")) return null;
    try {
      return fs.realpathSync(p);
    } catch {
      return null;
    }
  };
  const relOf = (p: string) => path.relative(home, p).split(path.sep).join("/");
  const refuse = (p: string, source: GuardSource, reason: GuardRefusal, why?: string): never => {
    audit.refused.push({ path: p, source, reason, why });
    throw new GuardRefused(reason);
  };
  const isNever = (asked: string, r: string | null): string | null => {
    const askedAbs = path.resolve(asked);
    if (inside(askedAbs, home)) {
      const why = neverReadReason(relOf(askedAbs), never);
      if (why) return why;
    }
    if (r && inside(r, home)) return neverReadReason(relOf(r), never);
    return null;
  };

  /** Every check before an open; returns the realpath and its stat. */
  const check = (source: GuardSource, p: string, kind: "read" | "sqlite"): { r: string; st: fs.Stats } => {
    if (!GUARD_SOURCES.includes(source)) refuse(String(p), source, "not_allowed", "unknown source");
    const r = real(p);
    const nr = typeof p === "string" ? isNever(p, r) : null;
    if (nr) refuse(p, source, "never_read", nr);
    if (!r) return refuse(String(p), source, "unreadable", "missing");
    if (!inside(r, home) || r === home) refuse(p, source, "not_allowed", "outside home");
    if (!allowedFor(relOf(r), source, kind, allow)) refuse(p, source, "not_allowed", `not on ${source}'s ${kind} list`);
    let st: fs.Stats;
    try {
      st = fs.statSync(r);
    } catch {
      return refuse(p, source, "unreadable");
    }
    if (!st.isFile()) refuse(p, source, "unreadable", "not a file");
    return { r, st };
  };

  const guard: S22ReadGuard = {
    opens: audit.opens,
    audit: () => audit,

    realpath: (_source, p) => real(p),

    kind: (_source, p) => {
      if (typeof p !== "string" || !path.isAbsolute(p)) return null;
      try {
        const st = fs.statSync(p);
        return st.isFile() ? "file" : st.isDirectory() ? "dir" : null;
      } catch {
        return null;
      }
    },

    list: (source, dir): GuardEntry[] | null => {
      const r = real(dir);
      if (!r || !inside(r, home)) return null;
      if (isNever(dir, r)) {
        audit.refused.push({ path: dir, source, reason: "never_read" });
        return null;
      }
      try {
        const out = fs.readdirSync(r, { withFileTypes: true }).map((e) => ({
          name: e.name,
          kind: (e.isSymbolicLink() ? "symlink" : e.isDirectory() ? "dir" : e.isFile() ? "file" : "other") as GuardEntry["kind"],
        }));
        audit.listed.push(r);
        return out;
      } catch {
        return null;
      }
    },

    read: (source, p, maxBytes) => {
      const { r, st } = check(source, p, "read");
      if (!(maxBytes > 0) || st.size > maxBytes) refuse(p, source, "too_large");
      let fd: number;
      try {
        fd = fs.openSync(r, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      } catch {
        return refuse(p, source, "unreadable");
      }
      audit.opens.push({ path: r, how: "read", flags: "r", source });
      try {
        const now = fs.fstatSync(fd);
        // The file the checks saw, not one swapped in since.
        if (now.ino !== st.ino || now.dev !== st.dev || !now.isFile()) refuse(p, source, "unreadable", "changed during the read");
        const size = Math.min(now.size, maxBytes);
        const buf = Buffer.alloc(size);
        let off = 0;
        while (off < size) {
          const n = fs.readSync(fd, buf, off, size - off, off);
          if (n <= 0) break;
          off += n;
        }
        return new Uint8Array(buf.buffer, buf.byteOffset, off);
      } finally {
        fs.closeSync(fd);
      }
    },

    sqlite: (source, p, sql) => {
      const bad = sqlProblem(sql, never);
      if (bad) refuse(String(p), source, "not_allowed", bad);
      const { r } = check(source, p, "sqlite");
      // Loaded here so an app without the importer never loads SQLite.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
      let db: InstanceType<typeof DatabaseSync>;
      try {
        db = new DatabaseSync(new URL(`${pathToFileURL(r).href}?mode=ro`), { readOnly: true });
      } catch (e) {
        return refuse(p, source, /busy|locked/i.test(String((e as Error)?.message)) ? "locked" : "unreadable");
      }
      audit.opens.push({ path: r, how: "sqlite", flags: "ro", source });
      try {
        db.exec("PRAGMA query_only = 1");
        return db.prepare(sql).all() as Record<string, unknown>[];
      } catch (e) {
        return refuse(p, source, /busy|locked/i.test(String((e as Error)?.message)) ? "locked" : "unreadable");
      } finally {
        db.close();
      }
    },
  };
  return guard;
}
