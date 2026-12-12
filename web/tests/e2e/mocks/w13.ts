import type { Page, Route } from '@playwright/test';
import type { components } from '../../../src/api/schema';
import type { MockApi, MockApiOptions } from '../mock-api';

/**
 * The e2e stand-in for W13's routes (docs/founderos/openapi/desktop.yaml):
 * local operator mode, the desktop's app list and Canopy's status and
 * instance. The default is a browser tab: not the operator, the desktop
 * served on :5273, Canopy not available here.
 *
 * `electron: true` also installs a window.fos like the FounderOS app's
 * preload (desktop/src/preload/fos-types.ts): openDesktop and openCanopy
 * record their calls in window.__w13, and local.pty and local.fs are an
 * in-page shell and an in-memory folder. A browser never has any of it.
 */
type S = components['schemas'];

export type W13MockOptions = {
  /** Simulate the FounderOS app's window.fos. Default false (a browser tab). */
  electron?: boolean;
  /** GET /fos/local/operator. Default not the operator (reason not_electron). */
  operator?: S['LocalOperator'];
  /** GET /fos/desktop/apps. Default the desktop on 127.0.0.1:5273. */
  desktop?: S['DesktopApps'];
  /** GET /fos/canopy/status. Default not_available_here. */
  canopy?: S['CanopyStatus'];
  /** This Mac's FounderOS home folder for local.fs, by path relative to the root. */
  localFiles?: Record<string, string>;
};

export function withW13(w13: W13MockOptions, base: MockApiOptions = {}): MockApiOptions {
  return { ...base, w13 } as MockApiOptions;
}

const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';
const NOW = '2026-11-22T10:00:00Z';

export const DESKTOP_DEFAULT: S['DesktopApps'] = {
  available: true,
  url: 'http://127.0.0.1:5273/window',
  reason: null,
  apps: [
    { id: 'terminal', shown: true, reason: null },
    { id: 'notes', shown: true, reason: null },
    { id: 'crm', shown: false, reason: 'Its upstream routes are not mounted in FounderOS.' },
  ],
};

export const canopyState = (state: S['CanopyStatus']['state'], reason: string | null = null): S['CanopyStatus'] => ({
  state,
  reason,
  version: state === 'ready' || state === 'starting' ? 'dfc4ec5' : null,
  url: state === 'ready' ? '/canopy/' : null,
  health_at: state === 'ready' ? NOW : null,
});

function cors(route: Route): Record<string, string> {
  const origin = route.request().headers()['origin'] ?? '*';
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type, x-csrf-token, x-workspace-id, idempotency-key, last-event-id, if-match',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    vary: 'Origin',
  };
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, headers: { ...cors(route), 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** window.fos as the FounderOS app's preload shapes it, with a fake shell and folder. */
function installBridge(files: Record<string, string>) {
  type Listener<T> = (e: T) => void;
  const calls: { fn: string; args: unknown[] }[] = [];
  const data = new Set<Listener<{ id: string; data: string }>>();
  const exits = new Set<Listener<{ id: string; exitCode: number }>>();
  const lines = new Map<string, string>();
  let seq = 0;
  const etag = (t: string) => `l-${t.length}-${[...t].reduce((h, c) => (Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0), 2166136261).toString(16)}`;
  const emit = (id: string, d: string) => data.forEach((l) => l({ id, data: d }));
  const store = { ...files };
  (window as unknown as { __w13: unknown }).__w13 = { calls, files: store };
  (window as unknown as { fos: unknown }).fos = {
    // No `platform`: the page would draw the desktop window chrome (W02-06), which these tests don't cover.
    openDesktop: async (...args: unknown[]) => void calls.push({ fn: 'openDesktop', args }),
    openCanopy: async (...args: unknown[]) => void calls.push({ fn: 'openCanopy', args }),
    local: {
      pty: {
        available: async () => true,
        create: async (o: { cols: number; rows: number }) => {
          const id = `pty-${++seq}`;
          lines.set(id, '');
          calls.push({ fn: 'pty.create', args: [o] });
          setTimeout(() => emit(id, 'ada@this-mac ~ % '), 0);
          return { id };
        },
        input: async (id: string, d: string) => {
          for (const ch of d) {
            if (ch === '\r') {
              const cmd = (lines.get(id) ?? '').trim();
              lines.set(id, '');
              emit(id, '\r\n');
              if (cmd.startsWith('echo ')) emit(id, `${cmd.slice(5)}\r\n`);
              else if (cmd === 'exit') {
                exits.forEach((l) => l({ id, exitCode: 0 }));
                return;
              }
              emit(id, 'ada@this-mac ~ % ');
            } else if (ch === '\x7f') {
              const cur = lines.get(id) ?? '';
              if (cur) {
                lines.set(id, cur.slice(0, -1));
                emit(id, '\b \b');
              }
            } else if (ch >= ' ') {
              lines.set(id, (lines.get(id) ?? '') + ch);
              emit(id, ch);
            }
          }
        },
        resize: async (...args: unknown[]) => void calls.push({ fn: 'pty.resize', args }),
        kill: async (id: string) => void calls.push({ fn: 'pty.kill', args: [id] }),
        onData: (cb: Listener<{ id: string; data: string }>) => (data.add(cb), () => data.delete(cb)),
        onExit: (cb: Listener<{ id: string; exitCode: number }>) => (exits.add(cb), () => exits.delete(cb)),
      },
      fs: {
        root: async () => ({ root: '/Users/ada/FounderOS', name: 'FounderOS' }),
        list: async (dir: string) => {
          const prefix = dir ? `${dir}/` : '';
          const seen = new Map<string, { name: string; path: string; isDir: boolean; size: number }>();
          for (const [p, t] of Object.entries(store)) {
            if (!p.startsWith(prefix)) continue;
            const rest = p.slice(prefix.length);
            const top = rest.split('/')[0]!;
            const isDir = rest.includes('/');
            seen.set(top, { name: top, path: prefix + top, isDir, size: isDir ? 0 : t.length });
          }
          return { path: dir, items: [...seen.values()] };
        },
        read: async (p: string) => {
          if (p.includes('..')) throw new Error('That path is outside the FounderOS folder.');
          const t = store[p];
          if (t === undefined) throw new Error('No such file.');
          return { text: t, etag: etag(t), size: t.length };
        },
        write: async (p: string, text: string, tag: string) => {
          calls.push({ fn: 'fs.write', args: [p, text.length, tag] });
          const cur = store[p];
          const now = cur === undefined ? 'new' : etag(cur);
          if (tag !== now) return { error: 'file_changed', currentEtag: now };
          store[p] = text;
          return { etag: etag(text), size: text.length };
        },
      },
    },
  };
}

export async function w13Mock(page: Page, api: MockApi, opts: MockApiOptions & { w13?: W13MockOptions }) {
  const o = opts.w13 ?? {};
  let canopy = o.canopy ?? canopyState('not_available_here', 'Canopy runs only in the FounderOS app on this Mac.');
  if (o.electron) await page.addInitScript(installBridge, o.localFiles ?? {});
  await page.route(`${API_URL}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;
    const known = ['GET /api/v1/fos/local/operator', 'GET /api/v1/fos/desktop/apps', 'GET /api/v1/fos/canopy/status', 'POST /api/v1/fos/canopy/instance', 'DELETE /api/v1/fos/canopy/instance'];
    if (!known.includes(key)) return route.fallback();
    api.calls.push({ method: req.method(), url, headers: req.headers(), body: null });
    if (key === 'GET /api/v1/fos/local/operator') return json(route, o.operator ?? { operator: false, reason: 'not_electron' });
    if (key === 'GET /api/v1/fos/desktop/apps') return json(route, o.desktop ?? DESKTOP_DEFAULT);
    if (key === 'GET /api/v1/fos/canopy/status') return json(route, canopy);
    if (key === 'POST /api/v1/fos/canopy/instance') {
      if (!(o.operator?.operator ?? false)) return json(route, { error: { code: 'not_operator', message: 'Canopy is set up from the FounderOS app on this Mac.', ref: 'e2e' } }, 403);
      canopy = canopyState('starting');
      return json(
        route,
        { id: 'cnp-1', workspace_id: 'ws-e2e', mode: 'local', version: 'dfc4ec5', status: 'starting', status_reason: null, attached_by: 'user-e2e', created_at: NOW, status_at: NOW, health_at: null },
        201,
      );
    }
    canopy = canopyState('not_set_up');
    return route.fulfill({ status: 204, headers: cors(route) });
  });
}
