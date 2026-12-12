/**
 * The view-only mutation guard (W14-03; W14 §4.2 "View-only, enforced
 * twice"). On a view-only route at phone width, write controls carry
 * `data-fos-write` and aren't drawn; this guard is the second line, so a
 * control that was missed still can't write. The API client's middleware and
 * the query client's mutation cache both call it.
 *
 * Writes that stay allowed everywhere on the phone:
 * - marking notifications read (the bell and /notifications);
 * - W05-13's avatar picker (a 390 px drawer, owner only);
 * - idea capture (the Capture sheet opens over any screen);
 * - signing out and the push opt-in.
 */

export const VIEW_ONLY_MESSAGE = 'Editing is on a larger screen.';

export class ViewOnlyError extends Error {
  readonly code = 'view_only';
  constructor(readonly method: string, readonly path: string) {
    super(VIEW_ONLY_MESSAGE);
    this.name = 'ViewOnlyError';
  }
}

const ALLOWED: RegExp[] = [
  /^\/api\/v1\/notifications\/[^/]+\/read$/,
  /^\/api\/v1\/notifications\/read(-all)?$/,
  /^\/api\/v1\/notifications\/push\/(subscribe|unsubscribe)$/,
  /^\/api\/v1\/fos\/agents\/[^/]+\/avatar$/,
  /^\/api\/v1\/fos\/studio\/ideas$/,
  /^\/api\/v1\/auth\/sign-out$/,
];

const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

let viewOnly = false;
const listeners = new Set<(blocked: ViewOnlyError) => void>();

/** Set by the phone frame: true while a view-only route shows at phone width. */
export function setViewOnly(on: boolean): void {
  viewOnly = on;
}

export function isViewOnly(): boolean {
  return viewOnly;
}

/** Hear refused writes (the frame says why once). */
export function onWriteRefused(fn: (e: ViewOnlyError) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function writeAllowed(method: string, path: string): boolean {
  if (!viewOnly || !WRITE.has(method.toUpperCase())) return true;
  return ALLOWED.some((re) => re.test(path));
}

/** Throws ViewOnlyError for a refused write. */
export function guardWrite(method: string, url: string): void {
  let path = url;
  try {
    path = new URL(url, 'http://x').pathname;
  } catch {
    /* already a path */
  }
  if (writeAllowed(method, path)) return;
  const e = new ViewOnlyError(method.toUpperCase(), path);
  for (const l of listeners) l(e);
  throw e;
}
