// The window-less harness launcher (T-54's other half, CR68): what Go's
// HarnessBridge reaches through bridge-client.ts. A launch, a prompt and a
// stop run on the same engine and the same checks as a launch from the
// Terminals page (planLaunch: guest-rooted refusal, FOS_HARNESSES, S's
// policy, the preset validator, S's H4 form), with no window involved; the
// session runs in the daemon like any other and shows on the Terminals page.
//
// State for the bridge comes from the engine: started when the session
// opens; waiting when its status turns needs_attention or finished (PTY
// signals only, T-36); exited when the session ends.

import path from "node:path";
import type { TerminalEngine } from "../engine";
import type { WorkspaceVars } from "../env";
import type { Preset } from "../presets";
import type { BridgeLaunch, HarnessLauncher } from "./bridge-client";
import { planLaunch, refusalReason, type Initiator } from "./launch";
import type { HarnessAudit, HarnessPolicy } from "./policy";

export interface LauncherDeps {
  engine: TerminalEngine;
  policy: () => HarnessPolicy | null;
  env: Record<string, string | undefined>;
  loginShell: () => string;
  newUuid: () => string;
  /** The terminal workspace's folder on this Mac, and its variables (from Go, with this Mac's paths). */
  workspace: (workspace: string, termWorkspaceId: string) => Promise<{ cwd: string; vars: WorkspaceVars } | null>;
  /** A preset row by id (Go's fos_term_presets). */
  preset: (workspace: string, presetId: string) => Promise<Preset | null>;
  /** Refresh the registered places S's cwd rule reads (H2) before a launch. */
  refreshPlaces?: (workspace: string) => Promise<void>;
  /** Launch and refusal events and this Mac's binary pins in Go (S H5, H11). */
  audit?: () => HarnessAudit | null;
}

export const NEEDS_OWNER_PIN = "The owner hasn't launched this harness on this Mac yet. Launch it once from Terminals, then an agent can.";

/** The bridge's initiator, as T's boundary reads it (T-35). */
export function initiatorOf(i: BridgeLaunch["initiator"] | undefined): Initiator {
  if (!i || i.kind === "guest") return { actor: { kind: "guest" } };
  if (i.kind === "dispatch") return { actor: { kind: "system" }, run: { id: i.run_id, carries_guest_text: i.guest_text === true } };
  return { actor: { kind: "member" }, run: i.guest_text ? { carries_guest_text: true } : undefined };
}

export function createHarnessLauncher(d: LauncherDeps): HarnessLauncher {
  const mine = new Map<string, string>(); // session id -> the workspace that launched it
  const listeners = new Set<(e: { sessionId: string; state: "started" | "waiting" | "exited"; code?: number | null }) => void>();
  const emit = (e: { sessionId: string; state: "started" | "waiting" | "exited"; code?: number | null }) => {
    for (const l of listeners) l(e);
  };
  d.engine.onStatus((e) => {
    if (!mine.has(e.sessionId)) return;
    if (e.status === "needs_attention" || e.status === "finished") emit({ sessionId: e.sessionId, state: "waiting" });
  });
  d.engine.onExit((e) => {
    if (!mine.has(e.sessionId)) return;
    mine.delete(e.sessionId);
    emit({ sessionId: e.sessionId, state: "exited", code: e.code });
  });
  const owned = (workspace: string, sessionId: string) => {
    if (mine.get(sessionId) !== workspace) throw new Error("That session wasn't started through the bridge in this workspace.");
  };
  return {
    async launch(workspace, r) {
      const audit = d.audit?.() ?? null;
      const who: "owner" | "dispatch" = r.initiator?.kind === "owner" ? "owner" : "dispatch";
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const record = (presetId: string, e: { refused: boolean; reason?: string; binaryRealpath?: string; binarySha256?: string }) => {
        try {
          audit?.record(workspace, { ...e, presetId, initiator: who, ...(uuid.test(r.term_workspace_id) ? { termWorkspaceId: r.term_workspace_id } : {}) });
        } catch {
          /* recording never blocks a launch */
        }
      };
      const preset = await d.preset(workspace, r.preset_id);
      if (!preset) throw new Error("That preset doesn't exist in this workspace.");
      const where = await d.workspace(workspace, r.term_workspace_id);
      if (!where) throw new Error("That terminal workspace isn't on this Mac.");
      await d.refreshPlaces?.(workspace);
      const plan = await planLaunch(
        { workspaceId: workspace, presetId: preset.id, prompt: r.prompt, initiator: initiatorOf(r.initiator) },
        preset,
        { operator: true, env: d.env, policy: d.policy(), loginShell: d.loginShell(), cwd: where.cwd, newUuid: d.newUuid },
      );
      if (!plan.ok) {
        record(preset.id, { refused: true, reason: refusalReason(plan) });
        throw new Error(plan.reason);
      }
      // Pins are the owner's (S H5): a launch that didn't come from the
      // owner runs only a binary the owner already confirmed on this Mac.
      if (audit && who !== "owner" && !audit.pinned(preset.command)) {
        record(preset.id, { refused: true, reason: "needs_confirm" });
        throw new Error(NEEDS_OWNER_PIN);
      }
      const { sessionId } = await d.engine.open(
        {
          cwd: plan.plan.cwd,
          cols: 120,
          rows: 32,
          shell: plan.plan.shell,
          argv: plan.plan.argv,
          workspaceId: r.term_workspace_id,
          workspace: where.vars,
          presetId: preset.id,
          harness: path.basename(plan.plan.binary),
          harnessSessionId: plan.plan.harnessSessionId,
          title: preset.label,
          origin: "term",
          typeWhenReady: plan.plan.typeAfterQuiet,
        },
        // The bridge connects only in local operator mode (bridge-client.ts).
        async () => true,
      );
      mine.set(sessionId, workspace);
      record(preset.id, { refused: false, binaryRealpath: plan.plan.binary, ...(plan.plan.binarySha256 ? { binarySha256: plan.plan.binarySha256 } : {}) });
      emit({ sessionId, state: "started" });
      return { sessionId };
    },
    async prompt(workspace, sessionId, text) {
      owned(workspace, sessionId);
      if (text.includes("\0")) throw new Error("A prompt can't contain a NUL character.");
      // Typed into the harness (the foreground program), never into a shell.
      d.engine.input(sessionId, `${text}\r`);
    },
    async stop(workspace, sessionId) {
      owned(workspace, sessionId);
      await d.engine.kill(sessionId);
    },
    onState(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}
