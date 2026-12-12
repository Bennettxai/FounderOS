// The PTY environment for every daemon session, This Mac included (T-10,
// SPEC CR41: one module, not two; S-H-01's pty-env.test.ts is its
// adversarial test). It replaces 2.1's buildPtyEnv, which copied all of
// process.env and removed five names.
//
// 1. Base: an allowlist of the parent's names (HOME, USER, LOGNAME, SHELL,
//    PATH through terminalPath, LANG, LC_*, TERM, COLORTERM, TMPDIR,
//    SSH_AUTH_SOCK, __CF_USER_TEXT_ENCODING). The login shell (-l) then
//    loads the owner's own profile, so their own variables come back from
//    their own files.
// 2. Strip list, applied last, even to allowlisted names: the prefixes FOS_,
//    CANOPY_, OPTIMAL_, ELECTRON_, VITE_, GLADOS_, npm_ and Paradev's
//    env-strip.ts denylist; NODE_OPTIONS, DATABASE_URL, SESSION_SECRET; and
//    every key name main loaded from the local server's .env.
// 3. Workspace variables, set after stripping: FOUNDEROS_ROOT_PATH,
//    FOUNDEROS_WORKSPACE_NAME, FOUNDEROS_WORKSPACE_PATH and the same three as
//    SUPERSET_* and PARADEV_*, so existing scripts run unchanged; scripts
//    from orca.yaml also get ORCA_ROOT_PATH and ORCA_WORKTREE_PATH.
//
// No FounderOS-held key (Connections, model providers, the operator secret,
// the daemon token) ever reaches a shell or a harness (S §3 H1). This module
// reads key names from the server .env, never values.
//
// Partly ported (the denylist in STRIP_KEYS and STRIP_PREFIXES) from
// https://github.com/ParadevAI/Paradev at 0d1dedac,
//   packages/host-service/src/terminal/env-strip.ts
// Copyright (c) 2025-2026 Superset Inc. MIT License (see THIRD_PARTY_NOTICES.md).
// FounderOS changes: an allowlist base replaces Paradev's pass-through, and
// FounderOS's own prefixes and keys are added.

import fs from "node:fs";
import os from "node:os";
import { terminalPath } from "../terminal/env";

/** Names copied from the parent environment (LC_* by prefix). */
export const BASE_ALLOWLIST = [
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "PATH",
  "LANG",
  "TERM",
  "COLORTERM",
  "TMPDIR",
  "SSH_AUTH_SOCK",
  "__CF_USER_TEXT_ENCODING",
] as const;
export const BASE_ALLOW_PREFIXES = ["LC_"] as const;

/** Prefixes removed last, whatever the base let through. */
export const STRIP_PREFIXES = [
  "FOS_",
  "CANOPY_",
  "OPTIMAL_",
  "ELECTRON_",
  "VITE_",
  "GLADOS_",
  "npm_",
  // Paradev env-strip.ts:
  "npm_config_",
  "NEXT_PUBLIC_",
  "TURBO_",
  "HOST_",
  "SUPERSET_",
  "PARADEV_",
] as const;

/** Exact names removed last. */
export const STRIP_KEYS = [
  "NODE_OPTIONS",
  "DATABASE_URL",
  "SESSION_SECRET",
  // Paradev env-strip.ts:
  "AUTH_TOKEN",
  "DESKTOP_VITE_PORT",
  "KEEP_ALIVE_AFTER_PARENT",
  "ORGANIZATION_ID",
  "NODE_ENV",
  "NODE_PATH",
  "OAUTH_REFRESH_TOKEN",
] as const;

export interface WorkspaceVars {
  /** The project's main checkout. */
  rootPath: string;
  name: string;
  /** The workspace's own folder (a worktree, a session folder or the checkout). */
  path: string;
  /** The scripts came from orca.yaml: also set ORCA_ROOT_PATH and ORCA_WORKTREE_PATH. */
  orca?: boolean;
}

export interface SessionEnvInput {
  /** The parent environment (main's process.env). Only allowlisted names are read. */
  parent: Record<string, string | undefined>;
  /** The login shell the session runs. */
  shell: string;
  /** Key names main loaded from the local server's .env (readServerEnvKeys). */
  serverEnvKeys?: Iterable<string>;
  workspace?: WorkspaceVars;
}

function allowed(name: string): boolean {
  return (BASE_ALLOWLIST as readonly string[]).includes(name) || BASE_ALLOW_PREFIXES.some((p) => name.startsWith(p));
}

export function isStripped(name: string, serverKeys: ReadonlySet<string> = new Set()): boolean {
  return (
    STRIP_PREFIXES.some((p) => name.startsWith(p)) || (STRIP_KEYS as readonly string[]).includes(name) || serverKeys.has(name)
  );
}

const usable = (v: unknown): v is string => typeof v === "string" && !v.includes("\0");

export function buildSessionEnv(input: SessionEnvInput): Record<string, string> {
  const serverKeys = new Set(input.serverEnvKeys ?? []);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.parent)) {
    if (allowed(k) && usable(v)) env[k] = v;
  }
  let user = env.USER;
  if (!user) {
    try {
      user = os.userInfo().username;
    } catch {
      user = "";
    }
  }
  env.HOME = env.HOME || os.homedir();
  if (user) env.USER = user;
  env.LOGNAME = env.LOGNAME || env.USER || "";
  if (!env.LOGNAME) delete env.LOGNAME;
  env.SHELL = input.shell;
  // Absolute entries only (S-H-01): a relative entry ("." or node_modules/.bin)
  // would run whatever a checkout plants under that name.
  env.PATH = terminalPath(env.PATH ?? "").split(":").filter((d) => d.startsWith("/")).join(":");
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  // The strip list wins over the allowlist.
  for (const k of Object.keys(env)) if (isStripped(k, serverKeys)) delete env[k];
  // Workspace variables come after stripping.
  const w = input.workspace;
  if (w && usable(w.rootPath) && usable(w.name) && usable(w.path)) {
    for (const p of ["FOUNDEROS", "SUPERSET", "PARADEV"]) {
      env[`${p}_ROOT_PATH`] = w.rootPath;
      env[`${p}_WORKSPACE_NAME`] = w.name;
      env[`${p}_WORKSPACE_PATH`] = w.path;
    }
    if (w.orca) {
      env.ORCA_ROOT_PATH = w.rootPath;
      env.ORCA_WORKTREE_PATH = w.path;
    }
  }
  return env;
}

/**
 * The key names in a dotenv file (the local server's .env). Values are
 * never returned, kept or logged. A missing file has no names.
 */
export function readServerEnvKeys(file: string): string[] {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const keys: string[] = [];
  for (const raw of text.split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(raw);
    if (m?.[1]) keys.push(m[1]);
  }
  text = "";
  return keys;
}
