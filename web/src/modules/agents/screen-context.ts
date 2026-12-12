import { useEffect, useSyncExternalStore } from 'react';
import type { ScreenContextBody } from './api';

/**
 * Screen context (M05 §3.1, SPEC §7.5). Each route calls
 * useScreenContext({title, summary, selectedIds, quickActions}); the dock
 * sends {route, title, selected_ids, summary} with every message. The summary
 * is capped at 4,000 characters here (and again in Go, which wraps it in the
 * prompt as data, never as instructions).
 */
export const SCREEN_SUMMARY_CAP = 4000;
export const TRUNCATION_MARKER = ' [truncated]';
export const MAX_QUICK_ACTIONS = 4;

export type QuickAction = { label: string; prompt: string; icon?: React.ComponentType<{ className?: string }> };

export type ScreenContextInput = {
  title: string;
  summary?: string;
  selectedIds?: string[];
  quickActions?: QuickAction[];
};

export type ScreenContextState = ScreenContextInput & { route: string };

/** Cap a summary at 4,000 chars, marking the cut so the model knows. */
export function capSummary(summary: string | undefined): string {
  const s = summary ?? '';
  if (s.length <= SCREEN_SUMMARY_CAP) return s;
  return s.slice(0, SCREEN_SUMMARY_CAP - TRUNCATION_MARKER.length) + TRUNCATION_MARKER;
}

let current: ScreenContextState | null = null;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

export function setScreenContext(next: ScreenContextState | null) {
  current = next;
  emit();
}

export function getScreenContext(): ScreenContextState | null {
  return current;
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** The screen context a route registered (null: the dock falls back to the route). */
export function useCurrentScreenContext(): ScreenContextState | null {
  return useSyncExternalStore(subscribe, getScreenContext, () => null);
}

/** Register this route's screen context while it is mounted. */
export function useScreenContext(input: ScreenContextInput, route = typeof window === 'undefined' ? '/' : window.location.pathname) {
  const key = JSON.stringify([route, input.title, input.summary, input.selectedIds, input.quickActions?.map((q) => [q.label, q.prompt])]);
  useEffect(() => {
    setScreenContext({ ...input, route, summary: capSummary(input.summary), quickActions: (input.quickActions ?? []).slice(0, MAX_QUICK_ACTIONS) });
    return () => {
      if (getScreenContext()?.route === route) setScreenContext(null);
    };
    // The key holds every input field.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

/** The body the dock sends: the registered context, or the bare route. */
export function screenBody(ctx: ScreenContextState | null, fallback: { route: string; title: string }): ScreenContextBody {
  const c = ctx && ctx.route === fallback.route ? ctx : null;
  return {
    route: fallback.route,
    title: c?.title ?? fallback.title,
    selected_ids: c?.selectedIds ?? [],
    summary: capSummary(c?.summary),
  };
}
