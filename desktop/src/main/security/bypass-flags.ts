// The one bypass-flag list (S-H-04, S §3 H3, SPEC CR65). This is the only
// file in the tree that spells these flags out; its row in
// x30_policy_test.go's flagMentions says why. Everything else imports it:
// T's preset validator, launcher and importer (through setupTerminals'
// isBypassFlag and the harness policy), and Go's mirror
// (bgo/internal/founderos/security/bypassflags.go, which builds the same
// strings from parts and is held equal to this file by
// TestBypassFlagListsAgree).
//
// A flag here loosens a harness's own guard. FounderOS never passes one: it
// is refused at spawn, at preset save and at import, in any argv position,
// as `--flag=value`, inside a `-c key=value` or a JSON settings string, in
// any case and with `-` or `_` spelled either way. What the owner types by
// hand in a shell is the owner's own act and is never checked.

/**
 * The flags and values `bypassFlag` in x30_policy_test.go scans every
 * tracked file for, one entry per alternative of that regex. Claude Code's
 * skip-permissions flag and its settings keys and permission mode; Codex's
 * approval-and-sandbox bypass, its full-access sandbox value and its alias.
 */
export const BYPASS_LIST = [
  "--dangerously-skip-permissions",
  "--dangerously-bypass-approvals-and-sandbox",
  "danger-full-access",
  "bypassPermissions",
  "dangerouslySkipPermissions",
  "allowDangerouslySkipPermissions",
  "--yolo",
] as const;

/**
 * Other harnesses' allow-everything switches (the "yolo-style aliases" of
 * H3). x30's regex doesn't scan for these, so they aren't in BYPASS_LIST;
 * each is matched the same way. Taken from each harness's own help text as
 * of 2026-12 (Amp, Factory's droid, GitHub Copilot CLI, Kiro CLI).
 */
export const BYPASS_ALIASES = [
  "--dangerously-allow-all",
  "--skip-permissions-unsafe",
  "--allow-all-tools",
  "--allow-all-paths",
  "--trust-all-tools",
] as const;

/**
 * Short or generic switches that mean "allow everything" only for one
 * harness (Cursor's agent: --force and -f; Gemini CLI: -y; Copilot CLI:
 * --allow-all; Mistral's vibe: --auto-approve, whose substring is
 * FounderOS's own approvals word). They are refused only as a whole
 * argument or `--x=value`, never as a substring, so other text isn't caught
 * by them.
 */
export const BYPASS_EXACT = ["--force", "-f", "-y", "--allow-all", "--auto-approve"] as const;

/** Lower case with every `-` and `_` removed: the form entries are compared in. */
export function normalizeArg(s: string): string {
  return s.toLowerCase().replace(/[-_]/g, "");
}

const SUBSTRINGS: readonly string[] = [...BYPASS_LIST, ...BYPASS_ALIASES].map(normalizeArg);

/**
 * True when FounderOS must refuse this argument (any position in a preset's
 * command, args, prompt args, session-id, resume or fork args, imported or
 * typed). Non-strings are refused too: nothing that isn't text is an
 * argument FounderOS passes.
 */
export function isBypassFlag(arg: unknown): boolean {
  if (typeof arg !== "string") return true;
  const n = normalizeArg(arg);
  if (SUBSTRINGS.some((e) => n.includes(e))) return true;
  const t = arg.trim().toLowerCase();
  return BYPASS_EXACT.some((e) => t === e || t.startsWith(`${e}=`));
}

/** The first refused argument in a list, or null. */
export function firstBypassFlag(args: readonly unknown[]): string | null {
  for (const a of args) if (isBypassFlag(a)) return typeof a === "string" ? a : String(a);
  return null;
}
