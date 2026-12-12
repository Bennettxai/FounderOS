import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page, Route } from '@playwright/test';
import type { MockApi, MockApiOptions } from '../mock-api';

/**
 * The e2e stand-in for C's routes (docs/founderos/openapi/canvas.yaml): one
 * member's default Work space held in memory, K3's REST ops applied in
 * order with seqs and a journal, the viewport, layouts, notes and boards,
 * the kinds registry read from contracts/canvas/kinds.json, and the measured
 * budgets. It records every ops request so a spec can count them.
 */

export type CanvasMockOptions = {
  /** Windows already in the default space. */
  windows?: Array<Record<string, unknown>>;
  /** Widgets the catalog lists before Space activity. Default: every served K8 manifest's widgets (P's 12 Home widgets), as Go's catalog has them (TestWidgetCatalog). */
  widgets?: Array<{ key: string; label: string; default: { w: number; h: number } }>;
  /** Answer POST ops with this status (e.g. 503 to test the retry state). */
  opsStatus?: number;
  /** Other spaces in the workspace (name, and whether the member owns it). Default none. */
  spaces?: Array<{ id: string; name: string; owner_user_id?: string }>;
  /** The default space's settings (grid, snap, background) over the defaults. */
  settings?: Partial<{ grid: number; snap: boolean; background: string }>;
  /** The member can delete only the spaces they own (a member); an admin deletes any. Default admin. */
  role?: 'member' | 'admin';
};

const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..', '..');
const KINDS = readFileSync(join(root, 'contracts', 'canvas', 'kinds.json'), 'utf8');
const MANIFESTS = join(root, 'desktop', 'backend-go', 'internal', 'founderos', 'modules', 'manifests');
/** The manifests' widgets, in manifest order (GET /canvas/widgets serves them before Space activity). */
const MANIFEST_WIDGETS: Array<{ key: string; label: string; default: { w: number; h: number } }> = readdirSync(MANIFESTS)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .flatMap((f) => ((JSON.parse(readFileSync(join(MANIFESTS, f), 'utf8')) as { widgets?: Array<{ id: string; title: string; default: { w: number; h: number } }> }).widgets ?? []).map((w) => ({ key: w.id, label: w.title, default: w.default })));
const BUDGETS = JSON.parse(readFileSync(join(root, 'web', 'src', 'canvas', 'lod', 'budgets.json'), 'utf8')).budgets;
export const E2E_SPACE = '01900000-0000-7000-8000-00000000e2e0';

type Win = Record<string, unknown> & { id: string; deleted_at?: string | null };

export async function canvasMock(page: Page, api: MockApi, opts: MockApiOptions & { canvas?: CanvasMockOptions }) {
  const o = opts.canvas ?? {};
  const now = () => new Date().toISOString();
  const space = { id: E2E_SPACE, workspace_id: '00000000-0000-4000-8000-0000000000e2', name: 'Work', seq: 0, settings: { grid: 16, snap: true, background: 'dots', ...(o.settings ?? {}) }, limits: { max_windows: 250 }, default: true, owner_user_id: 'user-e2e', created_at: now(), updated_at: now() };
  const others = new Map((o.spaces ?? []).map((x) => [x.id, { ...space, ...x, default: false, owner_user_id: x.owner_user_id ?? 'user-e2e' }]));
  const allSpaces = () => [space, ...others.values()];
  const spaceById = (sid: string) => (sid === E2E_SPACE ? space : others.get(sid));
  const windows = new Map<string, Win>((o.windows ?? []).map((w) => [w.id as string, { version: 0, space_id: E2E_SPACE, group_id: null, locked: false, state: 'normal', z: 'a0', title: '', props: {}, ...w } as unknown as Win]));
  const groups = new Map<string, Record<string, unknown>>();
  const journal: Array<{ seq: number; op_id: string; actor: { kind: string; id: string }; ops: unknown[]; at: string }> = [];
  const acks = new Map<string, { op_id: string; seq: number }>();
  let viewport = { space_id: E2E_SPACE, user_id: 'user-e2e', x: 0, y: 0, zoom: 1, view: 'space', focus_window_id: null as string | null };
  const layouts: Array<Record<string, unknown>> = [];
  const notes = new Map<string, { doc: { id: string; title: string; created_at: string }; blocks: Array<Record<string, unknown>> }>();
  const boards = new Map<string, { board: { id: string; title: string; created_at: string }; items: Array<Record<string, unknown>> }>();
  let n = 0;
  const id = () => `01900000-0000-7000-8000-${String(++n).padStart(12, '0')}`;

  const apply = (op: Record<string, unknown>, seq: number) => {
    const k = op.k as string;
    if (k === 'win.create') {
      const w = op.window as Win;
      windows.set(w.id, { state: 'normal', z: 'a0', group_id: null, title: '', locked: false, props: {}, ...w, version: seq, deleted_at: null, created_by: { kind: 'member', id: 'user-e2e' }, updated_by: { kind: 'member', id: 'user-e2e' }, updated_at: now() });
    } else if (k === 'win.set') {
      const w = windows.get(op.id as string);
      if (w) windows.set(w.id, { ...w, ...(op.p as object), version: seq });
    } else if (k === 'win.delete') {
      const w = windows.get(op.id as string);
      if (w) windows.set(w.id, { ...w, deleted_at: now(), version: seq });
    } else if (k === 'win.restore') {
      const w = windows.get(op.id as string);
      if (w) windows.set(w.id, { ...w, deleted_at: null, version: seq });
    } else if (k === 'group.create') {
      const g = op.group as Record<string, unknown>;
      groups.set(g.id as string, { ...g, space_id: E2E_SPACE, version: seq });
    } else if (k === 'group.delete') groups.delete(op.id as string);
  };

  await page.route(`${API_URL}/api/v1/fos/canvas/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname.replace('/api/v1/fos/canvas', '');
    const m = req.method();
    let body: Record<string, unknown> | null;
    try {
      body = req.postDataJSON() as Record<string, unknown>;
    } catch {
      body = null;
    }
    api.calls.push({ method: m, url, headers: req.headers(), body });
    const S = `/${E2E_SPACE}`;
    if (m === 'GET' && p === '/kinds') return route.fulfill({ status: 200, headers: { ...cors(route), 'content-type': 'application/json' }, body: KINDS });
    if (m === 'GET' && p === '/config') return json(route, { budgets: BUDGETS, max_windows: 250, budgets_overridden: false });
    if (m === 'GET' && p === '/widgets') return json(route, { widgets: [...(o.widgets ?? MANIFEST_WIDGETS).map((w) => ({ ...w, needs: [] })), { key: 'canvas.activity', label: 'Space activity', default: { w: 360, h: 320 }, needs: [] }] });
    if (m === 'GET' && p === '/tables/sources') return json(route, { sources: [] });
    if (m === 'GET' && p === '/spaces/default') return json(route, space);
    if (m === 'GET' && p === '/spaces') return json(route, { spaces: allSpaces() });
    if (m === 'POST' && p === '/spaces') {
      const sp = { ...space, id: id(), name: String(body?.name ?? 'New space'), default: false, seq: 0, owner_user_id: 'user-e2e', created_at: now(), updated_at: now() };
      others.set(sp.id, sp);
      return json(route, sp, 201);
    }
    const one = /^\/([0-9a-f-]{36})$/.exec(p);
    if (one && spaceById(one[1]!)) {
      const sp = spaceById(one[1]!)!;
      if (m === 'GET') return json(route, sp);
      if (m === 'PATCH') {
        Object.assign(sp, body?.name ? { name: String(body.name) } : {}, { updated_at: now() });
        return json(route, sp);
      }
      if (m === 'DELETE') {
        if (sp.default) return json(route, { error: { code: 'conflict', reason: 'default_space', message: "Your default Work space can't be deleted.", ref: 'e2e' } }, 409);
        if ((o.role ?? 'admin') === 'member' && sp.owner_user_id !== 'user-e2e') return json(route, { error: { code: 'forbidden', message: "Only the space's owner or an admin can delete it.", ref: 'e2e' } }, 403);
        others.delete(sp.id);
        return route.fulfill({ status: 204, headers: cors(route) });
      }
    }
    // Another space's own state (switching spaces): empty, at seq 0.
    const otherState = /^\/([0-9a-f-]{36})\/(state|viewport|ops|layouts|trash)$/.exec(p);
    if (otherState && others.has(otherState[1]!) && m === 'GET') {
      const k = otherState[2];
      if (k === 'state') return json(route, { seq: 0, windows: [], groups: [] });
      if (k === 'viewport') return json(route, { ...viewport, space_id: otherState[1], x: 0, y: 0, zoom: 1, view: 'space', focus_window_id: null });
      if (k === 'ops') return json(route, { ops: [] });
      if (k === 'layouts') return json(route, { layouts: [] });
      return json(route, { windows: [] });
    }
    if (m === 'GET' && p === `${S}/state`) return json(route, { seq: space.seq, windows: [...windows.values()].filter((w) => !w.deleted_at), groups: [...groups.values()] });
    if (m === 'GET' && p === `${S}/trash`) return json(route, { windows: [...windows.values()].filter((w) => w.deleted_at) });
    if (m === 'GET' && p === `${S}/ops`) {
      const after = Number(url.searchParams.get('after') ?? 0);
      return json(route, { ops: journal.filter((e) => e.seq > after) });
    }
    if (m === 'POST' && p === `${S}/ops`) {
      if (o.opsStatus) return json(route, { error: { code: 'unavailable', message: 'Saving is not available.', ref: 'e2e' } }, o.opsStatus);
      const b = body as { op_id: string; ops: Array<Record<string, unknown>> };
      const prior = acks.get(b.op_id);
      if (prior) return json(route, prior);
      const live = [...windows.values()].filter((w) => !w.deleted_at).length;
      if (live + b.ops.filter((x) => x.k === 'win.create').length > 250) return json(route, { error: { code: 'conflict', reason: 'space_full', message: 'This space holds 250 windows.', ref: 'e2e' } }, 409);
      space.seq++;
      for (const op of b.ops) apply(op, space.seq);
      journal.push({ seq: space.seq, op_id: b.op_id, actor: { kind: 'member', id: 'user-e2e' }, ops: b.ops, at: now() });
      const ack = { op_id: b.op_id, seq: space.seq };
      acks.set(b.op_id, ack);
      return json(route, ack);
    }
    if (p === `${S}/viewport`) {
      if (m === 'PUT') {
        viewport = { ...viewport, ...(body as object) };
        return route.fulfill({ status: 204, headers: cors(route) });
      }
      return json(route, viewport);
    }
    if (p === `${S}/layouts`) {
      if (m === 'POST') {
        const l = { id: id(), space_id: E2E_SPACE, name: body?.name, windows: [...windows.values()].filter((w) => !w.deleted_at).map((w) => ({ window_id: w.id, rect: w.rect, state: w.state, z: w.z })), created_by: { kind: 'member', id: 'user-e2e' }, updated_at: now() };
        layouts.push(l);
        return json(route, l, 201);
      }
      return json(route, { layouts });
    }
    const layout = new RegExp(`^${S}/layouts/([^/]+)(/apply)?$`).exec(p);
    if (layout) {
      const l = layouts.find((x) => x.id === layout[1]);
      if (!l) return json(route, { error: { code: 'not_found', message: 'Not found.', ref: 'e2e' } }, 404);
      if (m === 'DELETE') {
        layouts.splice(layouts.indexOf(l), 1);
        return route.fulfill({ status: 204, headers: cors(route) });
      }
      if (m === 'PATCH') {
        l.name = body?.name;
        return json(route, l);
      }
      if (m === 'POST' && layout[2]) {
        // C §3.11: named windows take their rects; the rest are shelf-packed right of the layout's box; gone ones are skipped. One batch.
        type LW = { window_id: string; rect: { x: number; y: number; w: number; h: number }; state: string; z: string };
        const named = (l.windows as LW[]).filter((x) => windows.get(x.window_id) && !windows.get(x.window_id)!.deleted_at);
        const right = Math.max(0, ...named.map((x) => x.rect.x + x.rect.w)) + 24;
        const top = Math.min(...named.map((x) => x.rect.y), 0);
        let y = top;
        const ops: Array<Record<string, unknown>> = named.map((x) => ({ k: 'win.set', id: x.window_id, p: { rect: x.rect, state: x.state, z: x.z } }));
        for (const w of windows.values()) {
          if (w.deleted_at || named.some((x) => x.window_id === w.id) || w.state !== 'normal') continue;
          const r = w.rect as { w: number; h: number };
          ops.push({ k: 'win.set', id: w.id, p: { rect: { x: right, y, w: r.w, h: r.h } } });
          y += r.h + 24;
        }
        space.seq++;
        for (const op of ops) apply(op, space.seq);
        const opId = `layout-${id()}`;
        journal.push({ seq: space.seq, op_id: opId, actor: { kind: 'member', id: 'user-e2e' }, ops, at: now() });
        return json(route, { op_id: opId, seq: space.seq });
      }
    }
    if (m === 'POST' && p === '/notes') {
      const d = { doc: { id: id(), title: (body?.title as string) ?? '', created_at: now() }, blocks: [] };
      notes.set(d.doc.id, d);
      return json(route, { doc: d.doc }, 201);
    }
    const note = /^\/notes\/([^/]+)(?:\/blocks\/([^/]+))?$/.exec(p);
    if (note) {
      const d = notes.get(note[1]);
      if (!d) return json(route, { error: { code: 'not_found', message: 'Not found.', ref: 'e2e' } }, 404);
      if (m === 'GET') return json(route, d);
      if (m === 'PUT') {
        const prev = d.blocks.find((b) => b.id === note[2]);
        const b = { id: note[2], doc_id: d.doc.id, version: ((prev?.version as number) ?? 0) + 1, updated_by: 'user-e2e', updated_at: now(), checked: false, text: '', ...body };
        d.blocks = [...d.blocks.filter((x) => x.id !== note[2]), b];
        return json(route, b);
      }
      d.blocks = d.blocks.filter((x) => x.id !== note[2]);
      return route.fulfill({ status: 204, headers: cors(route) });
    }
    if (m === 'POST' && p === '/boards') {
      const b = { board: { id: id(), title: (body?.title as string) ?? '', created_at: now() }, items: [] };
      boards.set(b.board.id, b);
      return json(route, { board: b.board }, 201);
    }
    const board = /^\/boards\/([^/]+)\/items(?:\/([^/]+))?$/.exec(p);
    if (board) {
      const b = boards.get(board[1]);
      if (!b) return json(route, { error: { code: 'not_found', message: 'Not found.', ref: 'e2e' } }, 404);
      if (m === 'GET') return json(route, b);
      const it = { id: board[2] ?? body?.id ?? id(), board_id: b.board.id, version: 1, updated_by: 'user-e2e', updated_at: now(), ...body };
      b.items = [...b.items.filter((x) => x.id !== it.id), it];
      return json(route, it, board[2] ? 200 : 201);
    }
    if (m === 'GET' && p === '/embed-check') return json(route, { embeddable: 'yes' });
    return json(route, { error: { code: 'not_found', message: 'Not found.', ref: 'e2e' } }, 404);
  });
}

function cors(route: Route): Record<string, string> {
  const origin = route.request().headers()['origin'] ?? '*';
  return { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', vary: 'Origin' };
}

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, headers: { ...cors(route), 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

export function withCanvas(canvas: CanvasMockOptions, base: MockApiOptions = {}): MockApiOptions {
  return { ...base, canvas } as MockApiOptions;
}
