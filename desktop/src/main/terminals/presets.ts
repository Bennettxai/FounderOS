// Agent presets as data (T-30, T §3.9, K10 Preset). A preset is a label, a
// command, args, a prompt transport (argument or stdin), prompt args, and
// optional session-id, resume and fork args, where `{sessionId}` is filled
// in. There is no env field anywhere: a preset that carries one is refused.
//
// The 19 built-in seeds are presets.seed.json (ids, commands and
// non-loosening args from Paradev at 0d1dedac). Every argument, in seeds,
// imports and edits, goes through S's one bypass-flag list
// (desktop/src/main/security/bypass-flags.ts, S-H-04, CR65), passed in as
// `isBypassFlag`; this file names no flag.

import seed from "./presets.seed.json";

export type PromptTransport = "argument" | "stdin";

export interface Preset {
  id: string;
  label: string;
  command: string;
  args: string[];
  prompt_transport: PromptTransport;
  prompt_args?: string[];
  session_id_args?: string[];
  resume_args?: string[];
  fork_args?: string[];
  /** "Latest in this folder": used by Resume when no session id is known. */
  resume_latest_args?: string[];
  builtin?: boolean;
  source?: string;
}

export const SESSION_ID = "{sessionId}";
export const LIMITS = { label: 80, command: 256, arg: 512, args: 32 } as const;
const ARG_FIELDS = ["args", "prompt_args", "session_id_args", "resume_args", "fork_args", "resume_latest_args"] as const;

export const SEED_PRESETS: readonly Preset[] = (seed.presets as Preset[]).map((p) => ({ ...p, builtin: true, source: "builtin" }));

export type PresetProblem =
  | { field: string; reason: "bypass_flag" }
  | { field: string; reason: "env_not_allowed" }
  | { field: string; reason: "invalid"; detail: string };

/**
 * Every problem with a preset; empty when it may be saved or launched.
 * `isBypassFlag` is S's list (it handles any argv position and the
 * `--flag=value` form).
 */
export function validatePreset(raw: unknown, isBypassFlag: (arg: string) => boolean): PresetProblem[] {
  const out: PresetProblem[] = [];
  if (!raw || typeof raw !== "object") return [{ field: "", reason: "invalid", detail: "not an object" }];
  const p = raw as Record<string, unknown>;
  for (const k of Object.keys(p)) if (/^env/i.test(k)) out.push({ field: k, reason: "env_not_allowed" });
  const str = (f: string, max: number) => {
    const v = p[f];
    if (typeof v !== "string" || v.length === 0 || v.length > max || v.includes("\0")) out.push({ field: f, reason: "invalid", detail: `1 to ${max} characters` });
  };
  str("label", LIMITS.label);
  str("command", LIMITS.command);
  if (typeof p.command === "string" && (/\s/.test(p.command) || /[;&|`$<>(){}*?!"'\\]/.test(p.command))) {
    out.push({ field: "command", reason: "invalid", detail: "a program name or absolute path, nothing else" });
  }
  if (typeof p.command === "string" && isBypassFlag(p.command)) out.push({ field: "command", reason: "bypass_flag" });
  if (p.prompt_transport !== "argument" && p.prompt_transport !== "stdin") out.push({ field: "prompt_transport", reason: "invalid", detail: "argument or stdin" });
  for (const f of ARG_FIELDS) {
    const v = p[f];
    if (v === undefined || v === null) {
      if (f === "args") out.push({ field: f, reason: "invalid", detail: "an array of strings" });
      continue;
    }
    if (!Array.isArray(v) || v.length > LIMITS.args) {
      out.push({ field: f, reason: "invalid", detail: `at most ${LIMITS.args} strings` });
      continue;
    }
    v.forEach((a, i) => {
      if (typeof a !== "string" || a.length > LIMITS.arg || a.includes("\0")) out.push({ field: `${f}[${i}]`, reason: "invalid", detail: `a string of at most ${LIMITS.arg}` });
      else if (isBypassFlag(a)) out.push({ field: `${f}[${i}]`, reason: "bypass_flag" });
    });
  }
  return out;
}

export function fill(args: readonly string[] | undefined, sessionId: string | null): string[] | null {
  if (!args) return null;
  if (args.includes(SESSION_ID) && !sessionId) return null;
  return args.map((a) => (sessionId ? a.split(SESSION_ID).join(sessionId) : a));
}

/** The harness's argv (after the binary) for a fresh launch. */
export function launchArgs(p: Preset, opts: { prompt?: string; sessionId?: string | null }): string[] {
  const out = [...p.args];
  if (p.session_id_args && opts.sessionId) out.push(...(fill(p.session_id_args, opts.sessionId) ?? []));
  if (opts.prompt !== undefined && opts.prompt !== "" && p.prompt_transport === "argument") out.push(...(p.prompt_args ?? []), opts.prompt);
  return out;
}

export const hasSessionIds = (p: Preset): boolean => !!p.session_id_args?.includes(SESSION_ID);
