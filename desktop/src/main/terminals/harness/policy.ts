// What T's harness launcher needs from S's modules (T §3.9, S §3). T calls
// them and keeps no copy (CR65):
// - isBypassFlag: desktop/src/main/security/bypass-flags.ts (S-H-04)
// - resolveBinary: desktop/src/main/security/binary-resolve.ts (H5, S-H-07)
// - checkCwd: desktop/src/main/security/harness-policy.ts (H2, S-H-03)
// The wiring (terminals/setup.ts) passes S's functions in. Until S's modules
// are in the build, there is no policy and every launch is refused with
// POLICY_MISSING; nothing falls back to a weaker check.

export type BinaryResolution =
  | { ok: true; realpath: string; sha256?: string }
  | { ok: false; reason: string; needsConfirm?: boolean; realpath?: string };

export interface HarnessPolicy {
  isBypassFlag(arg: string): boolean;
  resolveBinary(command: string, ctx: { cwd: string }): BinaryResolution | Promise<BinaryResolution>;
  checkCwd(cwd: string): { ok: true; realpath: string } | { ok: false; reason: string } | Promise<{ ok: true; realpath: string } | { ok: false; reason: string }>;
}

export const POLICY_MISSING = "Agent launches need FounderOS's harness security checks, which aren't in this build yet.";

/**
 * One harness launch or refusal, as Go's security.HarnessEvent takes it
 * (S H11): named fields only. Never the prompt, the env or the argv.
 */
export interface HarnessAuditEvent {
  refused: boolean;
  /** A Go security.HarnessRefusals key; refusals only. */
  reason?: string;
  presetId: string;
  binaryRealpath?: string;
  binarySha256?: string;
  termWorkspaceId?: string;
  initiator: "owner" | "dispatch";
  approvalId?: string;
}

/**
 * Where launches are recorded and binaries pinned (Go's local harness
 * routes, setup.ts). Recording never blocks or fails a launch.
 */
export interface HarnessAudit {
  record(workspace: string, e: HarnessAuditEvent): void;
  /** Confirm `realpath` as this Mac's binary for the preset (Go: DecidePin, then ConfirmHarnessPin). */
  confirmPin(workspace: string, presetId: string, realpath: string, sha256: string | null): Promise<void>;
  /** Whether this Mac has a confirmed pin for the command (from the last refresh). */
  pinned(command: string): boolean;
}
