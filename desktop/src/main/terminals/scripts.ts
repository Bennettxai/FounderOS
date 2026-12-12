// A project's scripts, shown before they first run (T-27, T §3.7, S-I-09).
// The Set up sheet lists every command exactly, with its phase and the file
// it came from. Nothing runs until the operator approves, and the approval
// is stored (Go, fos_term_config_approvals) against the SHA-256 of the
// resolved commands, so any change to them asks again. Scripts run in a
// visible pane in the workspace with the terminal environment; the importer
// never runs one.

import crypto from "node:crypto";
import path from "node:path";
import { resolveConfig, type ConfigReader, type Phase, type ResolvedConfig, type ScriptCommand } from "./config/resolve";

export interface ScriptPreview {
  sha256: string;
  family: ResolvedConfig["family"];
  sources: string[]; // file names only
  commands: ScriptCommand[];
  orcaEnv: boolean;
  problems: ResolvedConfig["problems"];
}

// The digest covers what would run: each command with its phase, file and
// cwd, in order. Ports and labels don't run, so they don't count.
export function commandsDigest(commands: readonly ScriptCommand[]): string {
  const canon = commands.map((c) => [c.phase, c.file, c.cwd ?? "", c.command]);
  return crypto.createHash("sha256").update(JSON.stringify(canon)).digest("hex");
}

export function previewScripts(reader: ConfigReader): ScriptPreview {
  const r = resolveConfig(reader);
  return { sha256: commandsDigest(r.commands), family: r.family, sources: r.sources, commands: r.commands, orcaEnv: r.orcaEnv, problems: r.problems };
}

// The program a script pane runs: the login shell runs the phase's commands
// joined with && (as Paradev runs them), then stays as a normal login shell
// so the output stays visible. The commands are the repo's own, approved by
// hash; nothing from a prompt or a page is in them.
export function scriptProgram(shell: string, commands: readonly ScriptCommand[]): string[] {
  const parts = commands.map((c) => (c.cwd ? `(cd ${posix(c.cwd)} && ${c.command})` : `(${c.command})`));
  return [shell, "-l", "-c", `${parts.join(" && ")}; exec "$SHELL" -l`];
}

function posix(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

// A command's cwd must stay inside the workspace.
export function cwdInside(workspace: string, cwd: string | undefined): boolean {
  if (!cwd) return true;
  const abs = path.resolve(workspace, cwd);
  const rel = path.relative(workspace, abs);
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

export interface ScriptRunDeps {
  // Go's answer for this project and digest (GET config-approval).
  approved(projectId: string, sha256: string): Promise<boolean>;
  // Opens a visible pane running argv in cwd with the terminal environment
  // for this workspace (T-10's env, with ORCA_* when orcaEnv).
  openPane(o: { argv: string[]; cwd: string; orcaEnv: boolean }): Promise<{ sessionId: string }>;
  shell(): string;
}

export type ScriptRun =
  | { ok: true; sessionId: string }
  | { ok: false; reason: "not_approved" | "no_commands" | "cwd_outside"; sha256: string };

// Runs one phase: re-reads the config now, and runs only when this exact
// command set was approved.
export async function runScripts(
  o: { projectId: string; workspacePath: string; phase: Phase; reader: ConfigReader },
  deps: ScriptRunDeps,
): Promise<ScriptRun> {
  const p = previewScripts(o.reader);
  const commands = p.commands.filter((c) => c.phase === o.phase);
  if (commands.length === 0) return { ok: false, reason: "no_commands", sha256: p.sha256 };
  if (!commands.every((c) => cwdInside(o.workspacePath, c.cwd))) return { ok: false, reason: "cwd_outside", sha256: p.sha256 };
  if (!(await deps.approved(o.projectId, p.sha256))) return { ok: false, reason: "not_approved", sha256: p.sha256 };
  const pane = await deps.openPane({ argv: scriptProgram(deps.shell(), commands), cwd: o.workspacePath, orcaEnv: p.orcaEnv });
  return { ok: true, sessionId: pane.sessionId };
}
