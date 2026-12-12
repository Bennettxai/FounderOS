// K10 import records as the importer builds them (CONTRACTS K10,
// contracts/import/records.json): closed shapes, ids as UUID v7, and every
// free string checked against K10's safe_string before it leaves this
// process, so one odd name is skipped (parse_error) rather than refused by
// the server for the whole import. The server checks again (S I9).

import crypto from "node:crypto";

export type K10Source = "paradev-v2" | "paradev-v1" | "orca" | "detector" | "disk";
export const K10_SOURCES: readonly K10Source[] = ["paradev-v2", "paradev-v1", "orca", "detector", "disk"];

export type SkipReason =
  | "deleted"
  | "archived"
  | "detached"
  | "outside_home"
  | "not_git"
  | "bypass_flag"
  | "never_read"
  | "parse_error"
  | "cli_unavailable"
  | "locked"
  | "unreadable";

export interface ProjectRecord {
  id: string;
  machine_id: string;
  source: K10Source;
  source_id: string;
  tool?: string;
  name: string;
  color?: string;
  repo_path: string;
  remote_url?: string;
  default_branch?: string;
}

export interface WorkspaceRecord {
  id: string;
  project_id: string;
  source: K10Source;
  source_id: string;
  kind: "worktree" | "session" | "local";
  path: string;
  branch?: string;
  archived: boolean;
}

export interface PresetRecord {
  id: string;
  source: K10Source;
  label: string;
  command: string;
  args: string[];
  prompt_transport: "argument" | "stdin";
  prompt_args?: string[];
  session_id_args?: string[];
  resume_args?: string[];
  fork_args?: string[];
}

export interface PreviewSource {
  source: K10Source;
  found: { projects: number; workspaces: number; presets: number };
  skipped: { reason: SkipReason }[];
}

export interface Preview {
  sources: PreviewSource[];
}

// UUID v7: 48 bits of milliseconds, then random bits, version 7, variant 10.
export function uuidv7(now = Date.now()): string {
  const b = crypto.randomBytes(16);
  b.writeUIntBE(now, 0, 6);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// K10 safe_string: no email, no NAME=value, no URL, no token shape.
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const URLISH = /[A-Za-z][A-Za-z0-9+.-]*:\/\//;
const TOKEN = /(sk-[A-Za-z0-9_-]{8,}|sk_(live|test)_|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_|xox[abprs]-|AKIA[0-9A-Z]{12}|fos_sh_|[Bb]earer\s|eyJ[A-Za-z0-9_-]{10,}\.)/;

export function safe(v: unknown, max: number): v is string {
  return (
    typeof v === "string" && v.length > 0 && [...v].length <= max && !v.includes("\0") && !EMAIL.test(v) && !ASSIGN.test(v) && !URLISH.test(v) && !TOKEN.test(v)
  );
}

export const REMOTE = /^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?\/[^\s@?#]*$/;

// An https remote without credentials, or nothing (an SSH remote is left out).
export function remoteOrUndefined(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim().replace(/\.git$/, "");
  return t.length <= 1024 && REMOTE.test(t) ? t : undefined;
}

export function colorOrUndefined(v: unknown): string | undefined {
  return typeof v === "string" && /^#?[A-Za-z0-9]{1,31}$/.test(v) ? v : undefined;
}

export function checkProject(p: ProjectRecord): boolean {
  return (
    safe(p.source_id, 256) &&
    safe(p.name, 200) &&
    safe(p.repo_path, 1024) &&
    p.repo_path.startsWith("/") &&
    (p.default_branch === undefined || safe(p.default_branch, 255)) &&
    (p.tool === undefined || /^[a-z0-9][a-z0-9_.-]{0,63}$/.test(p.tool))
  );
}

export function checkWorkspace(w: WorkspaceRecord): boolean {
  return safe(w.source_id, 256) && safe(w.path, 1024) && w.path.startsWith("/") && (w.branch === undefined || safe(w.branch, 255));
}

export function checkPreset(p: PresetRecord): boolean {
  const lists = [p.args, p.prompt_args ?? [], p.session_id_args ?? [], p.resume_args ?? [], p.fork_args ?? []];
  return (
    safe(p.label, 80) &&
    safe(p.command, 512) &&
    p.args.length <= 64 &&
    lists.every((l, k) => (k === 0 || l.length <= 16) && l.every((a) => safe(a, 1024)))
  );
}
