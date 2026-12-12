// SPDX-License-Identifier: MIT
// After https://github.com/ParadevAI/Paradev at 0d1dedac,
//   packages/panes/src/core/store/store.ts (addTab, removeTab, splitPane,
//   closePane, resizeSplit, moveTabToSplit, reorderTab, setTabTitleOverride)
// Copyright (c) 2025-2026 Superset Inc. MIT License (see THIRD_PARTY_NOTICES.md).
// FounderOS changes (T-15, T §3.4): pure functions over WorkspaceState
// instead of a zustand store; one pane kind, `terminal`, whose data is a
// session id (panes hold session ids, never paths); the limits (16 panes a
// tab, 32 tabs a workspace, 64 KB stored); a validator for what comes back
// from storage.

import type { LayoutNode, Pane, SplitPath, SplitPosition, Tab, WorkspaceState } from './types';
import {
  equalizeAllSplits,
  findFirstPaneId,
  getActiveIdAfterRemoval,
  getPaneIdsInLayout,
  getSpatialNeighborPaneId,
  graftSubtreeAtPane,
  removePaneFromLayout,
  splitPaneInLayout,
  updateAtPath,
  type FocusDirection,
} from './utils';

export const PANE_KIND = 'terminal';
export type TermPaneData = { sessionId: string | null };
export type TermPane = Pane<TermPaneData>;
export type TermTab = Tab<TermPaneData>;
export type TermWorkspace = WorkspaceState<TermPaneData>;

export const LIMITS = { panesPerTab: 16, tabs: 32, stateBytes: 64 * 1024, title: 80 } as const;
export const MIN_SPLIT = 10;
export const MAX_SPLIT = 90;

export class LayoutLimitError extends Error {}

let n = 0;
/** Ids are local to the layout; tests pass their own. */
export const newId = (prefix: string): string => `${prefix}-${Date.now().toString(36)}${(n++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const emptyWorkspace = (): TermWorkspace => ({ version: 1, tabs: [], activeTabId: null });

const pane = (sessionId: string | null, id = newId('pane')): TermPane => ({ id, kind: PANE_KIND, data: { sessionId } });

function replaceTab(s: TermWorkspace, tab: TermTab): TermWorkspace {
  return { ...s, tabs: s.tabs.map((t) => (t.id === tab.id ? tab : t)) };
}
function tabOf(s: TermWorkspace, tabId: string): TermTab {
  const t = s.tabs.find((x) => x.id === tabId);
  if (!t) throw new Error(`no tab ${tabId}`);
  return t;
}

export function addTab(s: TermWorkspace, o: { sessionId: string | null; tabId?: string; paneId?: string; title?: string }): TermWorkspace {
  if (s.tabs.length >= LIMITS.tabs) throw new LayoutLimitError(`A workspace can have at most ${LIMITS.tabs} tabs.`);
  const p = pane(o.sessionId, o.paneId);
  const tab: TermTab = {
    id: o.tabId ?? newId('tab'),
    titleOverride: o.title?.slice(0, LIMITS.title),
    createdAt: Date.now(),
    activePaneId: p.id,
    layout: { type: 'pane', paneId: p.id },
    panes: { [p.id]: p },
  };
  return { ...s, tabs: [...s.tabs, tab], activeTabId: tab.id };
}

export function closeTab(s: TermWorkspace, tabId: string): TermWorkspace {
  const ids = s.tabs.map((t) => t.id);
  const tabs = s.tabs.filter((t) => t.id !== tabId);
  return { ...s, tabs, activeTabId: getActiveIdAfterRemoval(ids, s.activeTabId, tabId) };
}

export function setActiveTab(s: TermWorkspace, tabId: string): TermWorkspace {
  tabOf(s, tabId);
  return { ...s, activeTabId: tabId };
}

export function setActivePane(s: TermWorkspace, tabId: string, paneId: string): TermWorkspace {
  const t = tabOf(s, tabId);
  if (!t.panes[paneId]) return s;
  return replaceTab({ ...s, activeTabId: tabId }, { ...t, activePaneId: paneId });
}

/** Split right (or left, down, up) of a pane, with a new pane for `sessionId`. */
export function splitPane(s: TermWorkspace, o: { tabId: string; paneId: string; position: SplitPosition; sessionId: string | null; newPaneId?: string }): TermWorkspace {
  const t = tabOf(s, o.tabId);
  if (!t.panes[o.paneId]) throw new Error(`no pane ${o.paneId}`);
  if (Object.keys(t.panes).length >= LIMITS.panesPerTab) throw new LayoutLimitError(`A tab can have at most ${LIMITS.panesPerTab} panes.`);
  const p = pane(o.sessionId, o.newPaneId);
  return replaceTab(s, {
    ...t,
    layout: splitPaneInLayout(t.layout, o.paneId, p.id, o.position),
    panes: { ...t.panes, [p.id]: p },
    activePaneId: p.id,
  });
}

/** Close a pane; its sibling takes its place. The tab's last pane closes the tab. */
export function closePane(s: TermWorkspace, o: { tabId: string; paneId: string }): TermWorkspace {
  const t = tabOf(s, o.tabId);
  if (!t.panes[o.paneId]) return s;
  const layout = removePaneFromLayout(t.layout, o.paneId);
  if (!layout) return closeTab(s, t.id);
  const order = getPaneIdsInLayout(t.layout);
  const panes = { ...t.panes };
  delete panes[o.paneId];
  const nextActive = getActiveIdAfterRemoval(order, t.activePaneId, o.paneId);
  return replaceTab(s, { ...t, layout, panes, activePaneId: nextActive && panes[nextActive] ? nextActive : findFirstPaneId(layout) });
}

/** Drag a divider: the split at `path` gets `percentage`, clamped to 10..90. */
export function resizeSplit(s: TermWorkspace, o: { tabId: string; path: SplitPath; percentage: number }): TermWorkspace {
  const t = tabOf(s, o.tabId);
  const pct = Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, Number.isFinite(o.percentage) ? o.percentage : 50));
  return replaceTab(s, { ...t, layout: updateAtPath(t.layout, o.path, (node) => (node.type === 'split' ? { ...node, splitPercentage: pct } : node)) });
}

export function equalize(s: TermWorkspace, tabId: string): TermWorkspace {
  const t = tabOf(s, tabId);
  return replaceTab(s, { ...t, layout: equalizeAllSplits(t.layout) });
}

/** Merge a whole tab into another, beside one of its panes (drag a tab onto a pane). */
export function mergeTab(s: TermWorkspace, o: { fromTabId: string; intoTabId: string; paneId: string; position: SplitPosition }): TermWorkspace {
  if (o.fromTabId === o.intoTabId) return s;
  const from = tabOf(s, o.fromTabId);
  const into = tabOf(s, o.intoTabId);
  if (Object.keys(from.panes).length + Object.keys(into.panes).length > LIMITS.panesPerTab) {
    throw new LayoutLimitError(`A tab can have at most ${LIMITS.panesPerTab} panes.`);
  }
  const merged: TermTab = {
    ...into,
    layout: graftSubtreeAtPane(into.layout, o.paneId, from.layout, o.position),
    panes: { ...into.panes, ...from.panes },
    activePaneId: from.activePaneId ?? into.activePaneId,
  };
  const without = { ...s, tabs: s.tabs.filter((t) => t.id !== from.id) };
  return { ...replaceTab(without, merged), activeTabId: merged.id };
}

export function renameTab(s: TermWorkspace, tabId: string, title: string): TermWorkspace {
  const t = tabOf(s, tabId);
  const clean = title.replace(/\s+/g, ' ').trim().slice(0, LIMITS.title);
  return replaceTab(s, { ...t, titleOverride: clean || undefined });
}

export function reorderTab(s: TermWorkspace, tabId: string, toIndex: number): TermWorkspace {
  const from = s.tabs.findIndex((t) => t.id === tabId);
  if (from < 0) return s;
  const tabs = [...s.tabs];
  const [t] = tabs.splice(from, 1);
  tabs.splice(Math.max(0, Math.min(tabs.length, Math.floor(toIndex))), 0, t!);
  return { ...s, tabs };
}

/** ⌘[ and ⌘]: the previous or next pane in reading order. Arrow-style focus uses neighbour(). */
export function cyclePane(s: TermWorkspace, tabId: string, step: 1 | -1): TermWorkspace {
  const t = tabOf(s, tabId);
  const order = getPaneIdsInLayout(t.layout);
  const i = Math.max(0, order.indexOf(t.activePaneId ?? ''));
  const next = order[(i + step + order.length) % order.length]!;
  return setActivePane(s, tabId, next);
}

export function neighbour(s: TermWorkspace, tabId: string, dir: FocusDirection): string | null {
  const t = tabOf(s, tabId);
  return t.activePaneId ? getSpatialNeighborPaneId(t.layout, t.activePaneId, dir) : null;
}

export function sessionIds(s: TermWorkspace): string[] {
  return s.tabs.flatMap((t) => Object.values(t.panes).map((p) => p.data.sessionId)).filter((x): x is string => !!x);
}

export function setPaneSession(s: TermWorkspace, tabId: string, paneId: string, sessionId: string | null): TermWorkspace {
  const t = tabOf(s, tabId);
  const p = t.panes[paneId];
  if (!p) return s;
  return replaceTab(s, { ...t, panes: { ...t.panes, [paneId]: { ...p, data: { sessionId } } } });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validNode(n: unknown, panes: Record<string, unknown>, seen: Set<string>, depth: number): boolean {
  if (!n || typeof n !== 'object' || depth > 32) return false;
  const node = n as LayoutNode;
  if (node.type === 'pane') {
    if (typeof node.paneId !== 'string' || !panes[node.paneId] || seen.has(node.paneId)) return false;
    seen.add(node.paneId);
    return true;
  }
  if (node.type !== 'split' || (node.direction !== 'horizontal' && node.direction !== 'vertical')) return false;
  if (node.splitPercentage !== undefined && !(Number.isFinite(node.splitPercentage) && node.splitPercentage >= 0 && node.splitPercentage <= 100)) return false;
  return validNode(node.first, panes, seen, depth + 1) && validNode(node.second, panes, seen, depth + 1);
}

/**
 * What comes back from storage (fos_term_layouts) is checked before use:
 * version 1, terminal panes only, session ids only (never a path), every
 * pane in the tree exactly once, the limits, at most 64 KB.
 */
export function validateWorkspace(raw: unknown): { ok: true; state: TermWorkspace } | { ok: false; reason: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'not an object' };
  const s = raw as TermWorkspace;
  if (s.version !== 1 || !Array.isArray(s.tabs)) return { ok: false, reason: 'not a v1 workspace state' };
  if (new TextEncoder().encode(JSON.stringify(s)).length > LIMITS.stateBytes) return { ok: false, reason: 'over 64 KB' };
  if (s.tabs.length > LIMITS.tabs) return { ok: false, reason: `over ${LIMITS.tabs} tabs` };
  for (const t of s.tabs) {
    if (!t || typeof t.id !== 'string' || !t.panes || typeof t.panes !== 'object') return { ok: false, reason: 'bad tab' };
    const ids = Object.keys(t.panes);
    if (ids.length === 0 || ids.length > LIMITS.panesPerTab) return { ok: false, reason: `a tab has 1 to ${LIMITS.panesPerTab} panes` };
    for (const id of ids) {
      const p = t.panes[id] as TermPane;
      if (!p || p.id !== id || p.kind !== PANE_KIND) return { ok: false, reason: 'only terminal panes' };
      const keys = Object.keys(p.data ?? {});
      if (keys.some((k) => k !== 'sessionId')) return { ok: false, reason: 'a pane holds a session id only' };
      if (p.data.sessionId !== null && !(typeof p.data.sessionId === 'string' && UUID.test(p.data.sessionId))) return { ok: false, reason: 'bad session id' };
    }
    const seen = new Set<string>();
    if (!validNode(t.layout, t.panes, seen, 0) || seen.size !== ids.length) return { ok: false, reason: 'the tree and the panes disagree' };
  }
  if (s.activeTabId !== null && !s.tabs.some((t) => t.id === s.activeTabId)) return { ok: false, reason: 'bad active tab' };
  return { ok: true, state: s };
}
