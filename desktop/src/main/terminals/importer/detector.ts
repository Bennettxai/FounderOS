// Ported from ParadevAI/Paradev at 0d1dedac,
// packages/host-service/src/projects/external-worktrees/sources.ts (MIT,
// Copyright (c) 2025-2026 Superset Inc.; full text in THIRD_PARTY_NOTICES.md).
// FounderOS changes: the table only. The walk that uses it
// (external-worktrees.ts) is ported into preview.ts's detect(), reading
// folders through S's guard and asking git for the main repository instead
// of opening the gitdir pointer files.

export const EXTERNAL_WORKTREE_SOURCE_IDS = ["conductor", "t3code", "orca", "emdash", "claude-squad", "cursor", "herdr", "paseo"] as const;

export type ExternalWorktreeSourceId = (typeof EXTERNAL_WORKTREE_SOURCE_IDS)[number];

export interface ExternalWorktreeSource {
  id: ExternalWorktreeSourceId;
  /** Relative to the home directory. Repositories inside them are the tool's own clones, not the user's. */
  toolOwnedDirs: string[];
  /** Relative to the home directory. */
  roots: { path: string; maxDepth: number }[];
}

// Default locations only.
export const EXTERNAL_WORKTREE_SOURCES: readonly ExternalWorktreeSource[] = [
  { id: "conductor", toolOwnedDirs: ["conductor/cloud-workspaces", "conductor/remote-workspace-sync"], roots: [{ path: "conductor/workspaces", maxDepth: 2 }] },
  { id: "t3code", toolOwnedDirs: [], roots: [{ path: ".t3/worktrees", maxDepth: 2 }] },
  { id: "orca", toolOwnedDirs: [], roots: [{ path: "orca/workspaces", maxDepth: 2 }] },
  { id: "emdash", toolOwnedDirs: [], roots: [{ path: "emdash/worktrees", maxDepth: 2 }] },
  { id: "claude-squad", toolOwnedDirs: [], roots: [{ path: ".claude-squad/worktrees", maxDepth: 1 }] },
  { id: "cursor", toolOwnedDirs: [], roots: [{ path: ".cursor/worktrees", maxDepth: 2 }] },
  { id: "herdr", toolOwnedDirs: [], roots: [{ path: ".herdr/worktrees", maxDepth: 2 }] },
  { id: "paseo", toolOwnedDirs: [], roots: [{ path: ".paseo/worktrees", maxDepth: 2 }] },
];
