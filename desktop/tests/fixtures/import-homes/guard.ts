// A recording ReadGuard for T's importer tests, until S's read-guard.ts
// (S-I-01) lands. It is the interface's reference behaviour on the read
// side: realpath, stat and readdir open nothing; read() opens one file
// read-only and only when its realpath, relative to home, matches the
// source's file pattern below (the allowlist T proposes for S's
// import-allow.json); sqlite() opens read-only with query_only on and runs
// only the importer's fixed statements. It records every open, with its
// flags, so the canary test can prove what was and wasn't opened. It holds
// no never-read list: the canary test proves the importer never asks.

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { GuardRefused, type GuardEntry, type GuardSource, type ReadGuard } from "../../../src/main/terminals/importer/guard";
import { FIXED_STATEMENTS } from "../../../src/main/terminals/importer/sql";
import { CONFIG_FILES } from "../../../src/main/terminals/config/resolve";

// Relative to home. `*` is one path segment.
export const PROPOSED_IMPORT_ALLOW: Record<GuardSource, { read: string[]; sqlite: string[] }> = {
  paradev: { read: [".paradev/app-state.json"], sqlite: [".paradev/host/*/host.db", ".paradev/local.db"] },
  orca: { read: ["Library/Application Support/Orca/orca-profile-index.json", "Library/Application Support/Orca/profiles/*/orca-data.json"], sqlite: [] },
  detector: { read: [], sqlite: [] },
  disk: { read: [], sqlite: [] },
  // Repo configs: CONFIG_FILES at a project's root (any depth above it).
  repo: { read: CONFIG_FILES.map((f) => `**/${f}`), sqlite: [] },
};

function matches(rel: string, pattern: string): boolean {
  let re = "";
  for (let i = 0; i < pattern.length; ) {
    if (pattern.startsWith("**/", i)) {
      re += "(?:.*/)?";
      i += 3;
    } else if (pattern[i] === "*") {
      re += "[^/]+";
      i++;
    } else {
      re += pattern[i].replace(/[.+^${}()|[\]\\?]/g, "\\$&");
      i++;
    }
  }
  return new RegExp(`^${re}$`).test(rel);
}

export interface OpenRecord {
  path: string;
  how: "read" | "sqlite";
  flags: string;
}

export function recordingGuard(home: string): ReadGuard & { opens: OpenRecord[]; touched: string[] } {
  const opens: OpenRecord[] = [];
  const touched: string[] = [];
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return null;
    }
  };
  const allowed = (source: GuardSource, p: string, kind: "read" | "sqlite") => {
    const r = real(p);
    if (!r) throw new GuardRefused("unreadable");
    const rel = path.relative(home, r).split(path.sep).join("/");
    if (rel.startsWith("..") || !PROPOSED_IMPORT_ALLOW[source][kind].some((pat) => matches(rel, pat))) throw new GuardRefused("not_allowed");
    return r;
  };
  return {
    opens,
    touched,
    realpath: (_s, p) => {
      touched.push(p);
      return real(p);
    },
    kind: (_s, p) => {
      touched.push(p);
      try {
        const st = fs.statSync(p);
        return st.isFile() ? "file" : st.isDirectory() ? "dir" : null;
      } catch {
        return null;
      }
    },
    list: (_s, dir): GuardEntry[] | null => {
      touched.push(dir);
      try {
        return fs.readdirSync(dir, { withFileTypes: true }).map((e) => ({
          name: e.name,
          kind: e.isSymbolicLink() ? "symlink" : e.isDirectory() ? "dir" : e.isFile() ? "file" : "other",
        }));
      } catch {
        return null;
      }
    },
    read: (source, p, maxBytes) => {
      touched.push(p);
      const r = allowed(source, p, "read");
      const st = fs.statSync(r);
      if (st.size > maxBytes) throw new GuardRefused("too_large");
      opens.push({ path: r, how: "read", flags: "r" });
      const fd = fs.openSync(r, fs.constants.O_RDONLY);
      try {
        const buf = Buffer.alloc(st.size);
        fs.readSync(fd, buf, 0, st.size, 0);
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.length);
      } finally {
        fs.closeSync(fd);
      }
    },
    sqlite: (source, p, sql) => {
      touched.push(p);
      if (!FIXED_STATEMENTS.includes(sql)) throw new GuardRefused("not_allowed");
      const r = allowed(source, p, "sqlite");
      opens.push({ path: r, how: "sqlite", flags: "ro" });
      let db: DatabaseSync;
      try {
        db = new DatabaseSync(r, { readOnly: true });
      } catch {
        throw new GuardRefused("locked");
      }
      try {
        db.exec("PRAGMA query_only = 1");
        return db.prepare(sql).all() as Record<string, unknown>[];
      } catch {
        throw new GuardRefused("unreadable");
      } finally {
        db.close();
      }
    },
  };
}
