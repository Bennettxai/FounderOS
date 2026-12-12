import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page, Route } from '@playwright/test';
import type { components } from '../../../src/api/schema';
import type { ConnectionState, MockApi, MockApiOptions } from '../mock-api';

/**
 * The e2e stand-in for P's routes (docs/founderos/openapi/modules.yaml): the
 * module registry, read from the same manifests the Go server embeds
 * (x_fos stripped), the Apps drawer's state and pins. available follows the
 * mock's connection states the way modules.Available does: needs_setup when
 * a module's setup connection isn't live or key_saved.
 */
type S = components['schemas'];

export type AppsMockOptions = {
  /** GET /apps/state's landing (FOS_LANDING). Default work. */
  landing?: 'work' | 'home';
  /** The member's pins, in order. Default none. */
  pins?: string[];
  /** Per-module available, overriding the connection rule. */
  available?: Record<string, 'yes' | 'needs_setup'>;
};

const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';
const here = dirname(fileURLToPath(import.meta.url));
export const MANIFEST_DIR = join(here, '..', '..', '..', '..', 'desktop', 'backend-go', 'internal', 'founderos', 'modules', 'manifests');

type Stored = S['ModuleManifest'] & { x_fos?: { fos_module?: string; setup?: string[] } };

/** The 15 manifests as the Go registry stores them, in drawer order. */
export function storedManifests(): Stored[] {
  return readdirSync(MANIFEST_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(MANIFEST_DIR, f), 'utf8')) as Stored)
    .sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || a.id.localeCompare(b.id));
}

function served(m: Stored, available: S['ModuleManifest']['available']): S['ModuleManifest'] {
  const { x_fos: _x, ...rest } = m;
  return { ...rest, available };
}

export async function appsMock(page: Page, api: MockApi, opts: MockApiOptions & { apps?: AppsMockOptions }, connState: ConnectionState) {
  const o = opts.apps ?? {};
  const all = storedManifests();
  let pins: string[] = [...(o.pins ?? [])];
  const states = (opts as { connectionsOptions?: { states?: Record<string, ConnectionState> } }).connectionsOptions?.states ?? {};
  const usable = (slug: string) => ['live', 'key_saved'].includes(states[slug] ?? connState);
  const off = () => new Set((opts.modules ?? []).filter((m) => !m.enabled && !['home', 'settings', 'connections'].includes(m.module)).map((m) => m.module));
  const visible = () => all.filter((m) => !off().has(m.x_fos?.fos_module ?? m.id));
  const availableOf = (m: Stored): S['ModuleManifest']['available'] => o.available?.[m.id] ?? ((m.x_fos?.setup ?? []).every(usable) ? 'yes' : 'needs_setup');
  const state = (): S['AppsState'] => {
    const ids = new Set(visible().map((m) => m.id));
    return { landing: o.landing ?? 'work', pins: pins.filter((p) => ids.has(p)).map((module, position) => ({ module, position })) };
  };

  await page.route(`${API_URL}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;
    const one = /^GET \/api\/v1\/fos\/modules\/([a-z0-9_]+)$/.exec(key);
    const known = key === 'GET /api/v1/fos/modules' || key === 'GET /api/v1/fos/apps/state' || key === 'PUT /api/v1/fos/apps/pins' || !!one;
    if (!known) return route.fallback();
    let body: unknown;
    try {
      body = req.postDataJSON();
    } catch {
      body = null;
    }
    api.calls.push({ method: req.method(), url, headers: req.headers(), body });
    if (key === 'GET /api/v1/fos/modules') return json(route, { v: 1.1, modules: visible().map((m) => served(m, availableOf(m))) });
    if (one) {
      const m = visible().find((x) => x.id === one[1]);
      return m ? json(route, served(m, availableOf(m))) : json(route, { error: { code: 'not_found', message: 'Not found.', ref: 'e2e' } }, 404);
    }
    if (key === 'GET /api/v1/fos/apps/state') return json(route, state());
    const next = (body as { pins?: unknown })?.pins;
    const ids = new Set(visible().map((m) => m.id));
    if (!Array.isArray(next) || next.length > 6 || new Set(next).size !== next.length || next.some((p) => typeof p !== 'string' || !ids.has(p))) {
      return json(route, { error: { code: 'invalid', message: 'At most 6 apps can be pinned.', ref: 'e2e' } }, 400);
    }
    pins = next as string[];
    return json(route, state());
  });
}

function cors(route: Route): Record<string, string> {
  const origin = route.request().headers()['origin'] ?? '*';
  return { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', vary: 'Origin' };
}

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, headers: { ...cors(route), 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

export function withApps(apps: AppsMockOptions, base: MockApiOptions = {}): MockApiOptions {
  return { ...base, apps } as MockApiOptions;
}
