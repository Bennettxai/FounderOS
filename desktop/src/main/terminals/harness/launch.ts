// Harness launch (T-31, T-34, T-35, T §3.9, SPEC CR67, S §3 H4).
//
// A pane's program is S's H4 form, never a command typed into a shell:
//
//   <shell> -l -c '"$@"; exec "$SHELL" -l' fos-harness <abs-bin> <args…>
//
// The script is a constant. The login shell loads the owner's profile, the
// harness gets its arguments (the prompt included) as argv bytes, and when
// it exits the pane becomes a normal login shell. With the `stdin`
// transport the prompt is typed into the harness itself, after its own
// first quiet period, never into the shell.
//
// Who may launch: only a window in local operator mode with FOS_HARNESSES
// on. A request that carries a guest actor, or comes from a run whose root
// prompt came from a guest (K5 allow_prompting), is refused here whatever
// the caller asks (T-35, S H7).

import path from "node:path";
import { checkPromptArg } from "../../security/harness-policy";
import { launchArgs, validatePreset, type Preset } from "../presets";
import { POLICY_MISSING, type HarnessPolicy } from "./policy";
import { displayCommand, PromptError } from "./quote";

export const H4_SCRIPT = '"$@"; exec "$SHELL" -l';
export const H4_NAME = "fos-harness";
export const POSIX_SHELLS = ["zsh", "bash", "sh"] as const;

/** Who is asking. A plain click in the app is the owner. */
export interface Initiator {
  actor?: { kind: "member" | "guest" | "system" };
  /** The Conductor run that asked, when a dispatch asked (A's run record). */
  run?: { id?: string; root_actor_kind?: "member" | "guest" | "system"; carries_guest_text?: boolean };
}

export const GUEST_REFUSED = "A guest's request can never start an agent on this Mac.";
export const HARNESSES_OFF = "Agent launches are off here. They run only in the FounderOS app on this Mac, for its owner.";

export function guestRefusal(i: Initiator | undefined): string | null {
  if (!i) return null;
  if (i.actor?.kind === "guest") return GUEST_REFUSED;
  if (i.run && (i.run.root_actor_kind === "guest" || i.run.carries_guest_text === true)) return GUEST_REFUSED;
  return null;
}

/**
 * FOS_HARNESSES (T-34): on in local operator mode unless set to off. The
 * value can turn launches off; it can never turn them on where operator
 * mode fails (hosted, non-loopback, production all fail operator mode on
 * the server, which is where `operator` comes from).
 */
export function harnessesEnabled(env: Record<string, string | undefined>, operator: boolean): boolean {
  if (!operator) return false;
  const v = (env.FOS_HARNESSES ?? "on").trim().toLowerCase();
  return v !== "off" && v !== "0" && v !== "false";
}

/**
 * The shell that runs the H4 script: the owner's login shell when it is
 * zsh, bash or sh. fish has no "$@", so a fish owner's launch runs the
 * script in /bin/sh as a login shell and still drops into fish ($SHELL)
 * when the harness exits.
 */
export function h4Shell(loginShell: string): string {
  return (POSIX_SHELLS as readonly string[]).includes(path.basename(loginShell)) ? loginShell : "/bin/sh";
}

export function h4Argv(absBin: string, harnessArgs: readonly string[]): string[] {
  return ["-l", "-c", H4_SCRIPT, H4_NAME, absBin, ...harnessArgs];
}

export interface LaunchRequest {
  workspaceId: string;
  presetId: string;
  prompt?: string;
  initiator?: Initiator;
}

export interface LaunchPlan {
  /** The PTY's program and argv (S's H4 form). */
  shell: string;
  argv: string[];
  cwd: string;
  binary: string;
  /** The binary's sha256, for the launch event (S H5: recorded, never enforced). */
  binarySha256: string | null;
  /** The UUID passed with the preset's session-id args, stored on the session row. */
  harnessSessionId: string | null;
  /** stdin transport: typed into the harness after its first quiet period. */
  typeAfterQuiet: string | null;
  /** What the launch sheet shows. */
  display: string;
}

export interface PlanDeps {
  operator: boolean;
  env: Record<string, string | undefined>;
  policy: HarnessPolicy | null;
  loginShell: string;
  cwd: string;
  newUuid: () => string;
}

export type PlanResult =
  | { ok: true; plan: LaunchPlan }
  | {
      ok: false;
      reason: string;
      code: "guest" | "off" | "policy" | "preset" | "prompt" | "cwd" | "binary";
      /** The preset carries a flag on S's bypass list (code preset). */
      bypass?: boolean;
      /** The binary now resolves to a file this Mac hasn't confirmed (code binary): its realpath. */
      needsConfirm?: string;
    };

/** The security event's refusal reason for a failed plan (S H11, Go's security.HarnessRefusals). */
export function refusalReason(r: Extract<PlanResult, { ok: false }>): string {
  if (r.code === "preset" && r.bypass) return "bypass_flag";
  if (r.code === "binary" && r.needsConfirm) return "needs_confirm";
  return r.code;
}

/** Checks everything, then builds the H4 argv. Nothing runs here. */
export async function planLaunch(req: LaunchRequest, preset: Preset, deps: PlanDeps, mode: { args?: string[]; harnessSessionId?: string | null } = {}): Promise<PlanResult> {
  const guest = guestRefusal(req.initiator);
  if (guest) return { ok: false, reason: guest, code: "guest" };
  if (!harnessesEnabled(deps.env, deps.operator)) return { ok: false, reason: HARNESSES_OFF, code: "off" };
  if (!deps.policy) return { ok: false, reason: POLICY_MISSING, code: "policy" };
  const problems = validatePreset(preset, (a) => deps.policy!.isBypassFlag(a));
  if (problems.length > 0) {
    const bypass = problems.some((p) => p.reason === "bypass_flag");
    return { ok: false, reason: bypass ? "This preset loosens the harness's own permission checks, so FounderOS won't launch it." : "This preset isn't valid.", code: "preset", bypass };
  }
  const prompt = req.prompt;
  if (prompt !== undefined) {
    if (typeof prompt !== "string") return { ok: false, reason: "The prompt must be text.", code: "prompt" };
    if (prompt.includes("\0")) return { ok: false, reason: new PromptError("A prompt can't contain a NUL character.").message, code: "prompt" };
    if (prompt.length > 64 * 1024) return { ok: false, reason: "A prompt is limited to 64 KB.", code: "prompt" };
    // S's dash rule: a prompt passed as an argument that starts with "-"
    // would be read as an option (a bypass flag included) unless the
    // preset's prompt args end with "--". Such a preset takes it; any
    // other refuses it.
    const dash = checkPromptArg(preset, prompt);
    if (!dash.ok) return { ok: false, reason: dash.reason, code: "prompt" };
  }
  const cwd = await deps.policy.checkCwd(deps.cwd);
  if (!cwd.ok) return { ok: false, reason: cwd.reason, code: "cwd" };
  const bin = await deps.policy.resolveBinary(preset.command, { cwd: cwd.realpath });
  if (!bin.ok) {
    return { ok: false, reason: bin.reason, code: "binary", ...(bin.needsConfirm && bin.realpath ? { needsConfirm: bin.realpath } : {}) };
  }
  // A fresh launch passes a new id when the preset can take one; resume and
  // fork pass their own args.
  let harnessSessionId: string | null = mode.harnessSessionId ?? null;
  let args: string[];
  if (mode.args) args = mode.args;
  else {
    harnessSessionId = preset.session_id_args ? deps.newUuid() : null;
    args = launchArgs(preset, { prompt, sessionId: harnessSessionId });
  }
  const shell = h4Shell(deps.loginShell);
  const argv = h4Argv(bin.realpath, args);
  const typeAfterQuiet = !mode.args && preset.prompt_transport === "stdin" && prompt ? `${prompt}\r` : null;
  return {
    ok: true,
    plan: { shell, argv, cwd: cwd.realpath, binary: bin.realpath, binarySha256: bin.sha256 ?? null, harnessSessionId, typeAfterQuiet, display: displayCommand(shell, [bin.realpath, ...args]) },
  };
}
