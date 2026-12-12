import { canvasApi, canvasReady, type OpenSpec, type Point } from './canvas-bridge';
import type { AppRow, WindowTarget } from './drawer-model';
import { windowSpec } from './drawer-model';

/**
 * Opening a module from the drawer (P-apps.md §3, §6): as a page (the
 * module's first route, leaving Work), or as a window on the canvas. On a
 * page other than Work, "Open as window" goes to Work first. The same ref
 * and path focuses the existing window instead of opening a second (Q-P-9).
 */

export const WORK_PATH = '/work';

export type OpenResult = 'opened' | 'focused' | 'no_canvas' | 'failed';

export type Navigate = (href: string) => Promise<unknown> | void;

/** The spec C opens for a target, with the manifest page's default size. */
export function specFor(row: Pick<AppRow, 'id'>, target: WindowTarget, workspaceId: string | null): OpenSpec | null {
  const s = windowSpec(row, target, workspaceId);
  if (!s) return null;
  return { ...s, size: { w: target.default.w, h: target.default.h } };
}

/** Open spec on the space on screen, or focus the window that already shows it (same ref and path). */
export async function openOrFocus(spec: OpenSpec, at?: Point, onFail?: (message: string) => void): Promise<OpenResult> {
  const api = canvasApi();
  if (!canvasReady() || !api.findWindow || !api.focusWindow || !api.openWindow) return 'no_canvas';
  if (spec.ref) {
    const path = spec.props.path;
    const existing = api.findWindow(spec.ref, (w) => w.kind === spec.kind && (path === undefined || (w.props as { path?: unknown }).path === path));
    if (existing && api.focusWindow(existing.id)) return 'focused';
  }
  try {
    await api.openWindow(spec, at);
    return 'opened';
  } catch (err) {
    if ((err as { code?: string }).code === 'unavailable') return 'no_canvas';
    onFail?.((err as Error).message);
    return 'failed';
  }
}

function frame(): Promise<void> {
  return new Promise((resolve) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => resolve()) : setTimeout(resolve, 16)));
}

/**
 * Open as a window from anywhere: on Work it opens now; elsewhere it goes to
 * Work and opens once the canvas has mounted (up to 3 s).
 */
export async function openAsWindow(spec: OpenSpec, opts: { pathname: string; navigate: Navigate; timeoutMs?: number; onFail?: (message: string) => void }): Promise<OpenResult> {
  if (opts.pathname !== WORK_PATH && !opts.pathname.startsWith(`${WORK_PATH}/`)) {
    await opts.navigate(WORK_PATH);
  }
  const until = Date.now() + (opts.timeoutMs ?? 3000);
  for (;;) {
    const r = await openOrFocus(spec, undefined, opts.onFail);
    if (r !== 'no_canvas' || Date.now() > until) return r;
    await frame();
  }
}
