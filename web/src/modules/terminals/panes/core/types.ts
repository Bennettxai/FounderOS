// SPDX-License-Identifier: MIT
// Ported from https://github.com/ParadevAI/Paradev at 0d1dedac,
//   packages/panes/src/types.ts
// Copyright (c) 2025-2026 Superset Inc. MIT License (see THIRD_PARTY_NOTICES.md).
// FounderOS changes: formatting; pane kinds are FounderOS's (`terminal` only in 2.2,
// T §3.4), so `kind` stays a string here and layout.ts checks it.

export type SplitDirection = "horizontal" | "vertical";

export type SplitPosition = "top" | "right" | "bottom" | "left";

export type SplitBranch = "first" | "second";

export type SplitPath = SplitBranch[];

export type LayoutNode =
  | { type: "pane"; paneId: string }
  | {
      type: "split";
      direction: SplitDirection;
      first: LayoutNode;
      second: LayoutNode;
      splitPercentage?: number;
    };

export interface Pane<TData> {
  id: string;
  kind: string;
  titleOverride?: string;
  pinned?: boolean;
  data: TData;
}

export interface Tab<TData> {
  id: string;
  titleOverride?: string;
  createdAt: number;
  activePaneId: string | null;
  layout: LayoutNode;
  panes: Record<string, Pane<TData>>;
}

export interface WorkspaceState<TData> {
  version: 1;
  tabs: Tab<TData>[];
  activeTabId: string | null;
}
