import { readFileSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { expect, waitForScreen } from '../fixtures';
import { API_URL } from '../mock-api';
import { E2E_SPACE } from '../mocks/canvas';

/**
 * Shared by C's Work and canvas specs (C-40 to C-70): K2's kinds read from
 * the contract file, window rows for the canvas mock (mocks/canvas.ts), and
 * the waits every spec repeats. Not a spec itself.
 */

export type KindRow = { kind: string; label: string; available: string; default: { w: number; h: number }; min: { w: number; h: number } };
export const KINDS: KindRow[] = JSON.parse(readFileSync(new URL('../../../../contracts/canvas/kinds.json', import.meta.url), 'utf8')).kinds;
export const kindOf = (k: string): KindRow => KINDS.find((r) => r.kind === k)!;

let n = 0;
/** A window id the mock's own ids never take (they count from 1 in the last group). */
export const winId = () => `01900000-0000-7000-8000-0000000c${String(++n).padStart(4, '0')}`;

/** One window row for the canvas mock's `windows`: its kind's default size at (x, y) unless given. */
export function win(kind: string, o: { x?: number; y?: number; w?: number; h?: number; title?: string; ref?: { type: string; id: string } | null; props?: Record<string, unknown>; state?: string; id?: string; z?: string } = {}) {
  const k = kindOf(kind);
  return {
    id: o.id ?? winId(),
    space_id: E2E_SPACE,
    kind,
    ref: o.ref ?? null,
    title: o.title ?? '',
    props: o.props ?? {},
    state: o.state ?? 'normal',
    z: o.z ?? `a${String(n).padStart(3, '0')}`,
    rect: { x: o.x ?? 40, y: o.y ?? 40, w: o.w ?? k.default.w, h: o.h ?? k.default.h },
  };
}

/** /work with its canvas mounted. */
export async function openWork(page: Page, path = '/work') {
  await page.goto(path);
  await waitForScreen(page);
  await expect(page.locator('[data-canvas-stage]')).toBeVisible();
}

export const windowOf = (page: Page, kind: string): Locator => page.locator(`[data-window][data-kind="${kind}"]`);
export const content = (w: Locator): Locator => w.locator('[data-window-content]');

/** Make a window active (C's inert layer takes the first click), so its content takes input. */
export async function activate(w: Locator) {
  const inert = w.locator('[data-window-inert]');
  if (await inert.count()) await inert.click();
  await expect(inert).toHaveCount(0);
}

/** The Add window menu, on a tab. */
export async function addMenu(page: Page, tab: 'Chats' | 'Terminals' | 'Browser' | 'Widgets' | 'Apps') {
  await page.locator('[data-add-window]').first().click();
  const menu = page.locator('[data-add-menu]');
  await expect(menu).toBeVisible();
  await menu.getByRole('tab', { name: tab }).click();
  return menu;
}

/** POST /ops calls the app made. */
export const opsCalls = (api: { calls: { method: string; url: URL; body: unknown }[] }) => api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/ops'));

/** Every op the app sent, flattened. */
export const sentOps = (api: { calls: { method: string; url: URL; body: unknown }[] }) => opsCalls(api).flatMap((c) => (c.body as { ops: Array<Record<string, unknown>> }).ops);

export { API_URL };
