// The one door (S I1, I2; T §3.12). Every importer read goes through S's
// read guard (desktop/src/main/security/read-guard.ts, S-I-01), with S's
// import-allow.json (the allowlist per source) and never-read.json (which
// wins over it). The importer keeps no copy of either list (S-I-11) and
// never imports fs or a SQLite driver (semgrep fos-ts-importer-raw-fs): it
// receives the guard as this interface, and without one it refuses to run.
//
// This file is the interface T builds to. S's read-guard.ts implements it;
// until S-I-01 lands the importer answers GUARD_MISSING.

export type GuardSource = "paradev" | "orca" | "detector" | "disk" | "repo";

export interface GuardEntry {
  name: string;
  kind: "file" | "dir" | "symlink" | "other";
}

export type GuardRefusal = "never_read" | "not_allowed" | "locked" | "unreadable" | "too_large";

export class GuardRefused extends Error {
  constructor(readonly reason: GuardRefusal) {
    super(reason);
  }
}

export interface ReadGuard {
  // Realpath without opening; null when absent.
  realpath(source: GuardSource, p: string): string | null;
  // File, folder or absent, by stat; nothing is opened.
  kind(source: GuardSource, p: string): "file" | "dir" | null;
  // A folder's entries by name and type; no entry is opened.
  list(source: GuardSource, dir: string): GuardEntry[] | null;
  // The allowlist and never-read checks on the realpath, then one read-only
  // open of at most maxBytes. Throws GuardRefused before any open it refuses.
  read(source: GuardSource, p: string, maxBytes: number): Uint8Array;
  // A SQLite file opened read-only (mode=ro, query_only, never a
  // checkpoint), one statement from importer/sql.ts, rows as objects. A
  // locked or unreadable file throws GuardRefused("locked" | "unreadable").
  sqlite(source: GuardSource, p: string, sql: string): Record<string, unknown>[];
}

export const GUARD_MISSING = "Importing needs FounderOS's import read guard, which isn't in this build yet.";
