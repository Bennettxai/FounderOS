// K1 behavioural checks (CONTRACTS K1, the canvas model), over K3's REST
// endpoints: POST /canvas/spaces, POST /canvas/{space}/ops, GET /state and
// /trash. Each check makes its own space and deletes it at the end.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatIssues } from './registry.ts';
import type { CheckContext, CheckFn, CheckOutcome } from './runner.ts';
import { Member, type Res, errCode, uuidv7 } from './member.ts';

const C = '/api/v1/fos/canvas';
/** K3 client frames are at most 16 KB (CR60), so creates go in small batches. */
const CREATES_PER_BATCH = 30;

type Kind = { kind: string; ref_type: string | null; default: { w: number; h: number }; min: { w: number; h: number }; available: string };
type Win = Record<string, unknown> & { id: string; kind: string };

export function kindsOf(ctx: CheckContext): Kind[] {
  return (JSON.parse(readFileSync(join(ctx.registry.dir, 'canvas', 'kinds.json'), 'utf8')) as { kinds: Kind[] }).kinds;
}

/** Props a kind's schema accepts (the required fields only). */
export function propsFor(kind: string, modulePath: string): Record<string, unknown> {
  switch (kind) {
    case 'brain':
      return { level: 'dial' };
    case 'video':
      return { version: null, view: 'player' };
    case 'module':
      return { path: modulePath };
    case 'browser_embed':
      return { url: 'https://example.com/' };
    default:
      return {};
  }
}

export function newWindow(k: Kind, x: number, module: { ref: string; path: string }): Win {
  const id = uuidv7();
  const ref = k.ref_type === null ? null : { type: k.ref_type, id: k.kind === 'module' ? module.ref : `conformance-${id.slice(-12)}` };
  return { id, kind: k.kind, ref, rect: { x, y: 0, w: k.default.w, h: k.default.h }, z: 'a0', state: 'normal', title: `Conformance ${k.kind}`, locked: false, props: propsFor(k.kind, module.path) };
}

export async function makeSpace(m: Member, name: string): Promise<{ id: string; seq: number; res: Res }> {
  const res = await m.call('POST', `${C}/spaces`, { name });
  const b = res.body as { id?: string; seq?: number } | null;
  if (res.status !== 201 || !b?.id) throw new Error(`POST /canvas/spaces answered ${res.status}: ${res.text.slice(0, 300)}`);
  return { id: b.id, seq: b.seq ?? 0, res };
}

export async function ops(m: Member, space: string, list: unknown[]): Promise<Res> {
  return m.call('POST', `${C}/${space}/ops`, { op_id: uuidv7(), base_seq: 0, ops: list });
}

export async function state(m: Member, space: string): Promise<{ seq: number; windows: Win[]; groups: unknown[] }> {
  const r = await m.call('GET', `${C}/${space}/state`);
  if (r.status !== 200) throw new Error(`GET state answered ${r.status}`);
  return r.body as { seq: number; windows: Win[]; groups: unknown[] };
}

async function withSpace(ctx: CheckContext, name: string, fn: (m: Member, space: string) => Promise<CheckOutcome>): Promise<CheckOutcome> {
  const m = Member.of(ctx);
  const sp = await makeSpace(m, name);
  try {
    return await fn(m, sp.id);
  } finally {
    await m.call('DELETE', `${C}/${sp.id}`).catch(() => undefined);
  }
}

/** A module page the server knows (K8), for module windows: the first window page served. */
async function modulePage(m: Member): Promise<{ ref: string; path: string } | null> {
  const r = await m.call('GET', '/api/v1/fos/modules');
  const mods = (r.body as { modules?: Array<{ id: string; routes: Array<{ path: string }>; windows: Array<{ kind: string; page: string }> }> } | null)?.modules ?? [];
  for (const mod of mods) {
    const w = mod.windows.find((x) => x.kind === 'module');
    const route = mod.routes.find((x) => !x.path.includes('$') && !x.path.includes(':'));
    if (w && route) return { ref: `${mod.id}:${w.page}`, path: route.path };
  }
  return null;
}

/** JSON with object keys sorted, so key order (which JSON doesn't fix) never counts as a change. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}
const pick = (w: Win) => canonical({ kind: w.kind, ref: w.ref, rect: w.rect, z: w.z, state: w.state, title: w.title, locked: w.locked, props: w.props });

export const checks: Record<string, CheckFn> = {
  'K1.1': (ctx) =>
    withSpace(ctx, 'Conformance K1.1', async (m, space) => {
      const problems: string[] = [];
      const spaceRes = await m.call('GET', `${C}/spaces`);
      const sp = ((spaceRes.body as { spaces?: Array<{ id: string }> })?.spaces ?? []).find((s) => s.id === space);
      const sv = ctx.registry.validate('canvas/space.json', sp);
      if (!sv.ok) problems.push(`space: ${formatIssues(sv.issues)}`);
      const mod = await modulePage(m);
      const kinds = kindsOf(ctx).filter((k) => k.available !== 'reserved' && (k.kind !== 'module' || mod));
      const made: Win[] = kinds.map((k, i) => newWindow(k, i * 2000, mod ?? { ref: 'x:y', path: '/' }));
      const refused: string[] = [];
      for (const w of made) {
        const r = await ops(m, space, [{ k: 'win.create', window: w }]);
        if (r.status !== 200) refused.push(`${w.kind} (${r.status} ${errCode(r).code ?? ''}${errCode(r).reason ? ' ' + errCode(r).reason : ''})`);
      }
      const st = await state(m, space);
      for (const w of made) {
        if (refused.some((x) => x.startsWith(w.kind + ' '))) continue;
        const got = st.windows.find((x) => x.id === w.id);
        if (!got) {
          problems.push(`${w.kind}: not read back`);
          continue;
        }
        const v = ctx.registry.validate('canvas/window.json', got);
        if (!v.ok) problems.push(`${w.kind}: ${formatIssues(v.issues)}`);
        if (pick(got) !== pick(w)) problems.push(`${w.kind}: read back changed: ${pick(got)}`);
      }
      // operator_only kinds may be refused outside local operator mode; every other claimed kind must be created.
      const unexpected = refused.filter((x) => !kinds.find((k) => x.startsWith(k.kind + ' '))?.available.includes('operator_only'));
      problems.push(...unexpected.map((x) => `refused: ${x}`));
      return problems.length ? { status: 'fail', detail: problems.join('\n') } : { status: 'pass', detail: `${made.length - refused.length} kinds created and read back unchanged${refused.length ? `; operator-only refused: ${refused.join(', ')}` : ''}` };
    }),

  'K1.2': (ctx) =>
    withSpace(ctx, 'Conformance K1.2', async (m, space) => {
      const k = kindsOf(ctx).find((x) => x.kind === 'notes')!;
      const w = newWindow(k, 0, { ref: '', path: '/' });
      const c = await ops(m, space, [{ k: 'win.create', window: w }]);
      if (c.status !== 200) return { status: 'fail', detail: `create answered ${c.status}` };
      const r = await ops(m, space, [{ k: 'win.set', id: w.id, p: { ref: { type: 'notes_doc', id: 'another' } } }]);
      const after = (await state(m, space)).windows.find((x) => x.id === w.id);
      const ok = r.status === 400 && errCode(r).code === 'invalid' && JSON.stringify(after?.ref) === JSON.stringify(w.ref);
      return ok ? { status: 'pass' } : { status: 'fail', detail: `a ref change answered ${r.status} ${r.text.slice(0, 200)}` };
    }),

  'K1.3': (ctx) =>
    withSpace(ctx, 'Conformance K1.3', async (m, space) => {
      const k = kindsOf(ctx).find((x) => x.kind === 'notes')!;
      const problems: string[] = [];
      const big = newWindow(k, 0, { ref: '', path: '/' });
      big.props = { note: 'x'.repeat(8200) };
      const r1 = await ops(m, space, [{ k: 'win.create', window: big }]);
      if (r1.status < 400 || r1.status >= 500) problems.push(`props over 8 KB: ${r1.status}`);
      const small = newWindow(k, 0, { ref: '', path: '/' });
      small.rect = { x: 0, y: 0, w: k.min.w - 1, h: k.default.h };
      const r2 = await ops(m, space, [{ k: 'win.create', window: small }]);
      if (r2.status !== 400) problems.push(`a width under the kind's min: ${r2.status}`);
      const inf = newWindow(k, 0, { ref: '', path: '/' });
      const raw = JSON.stringify({ op_id: uuidv7(), base_seq: 0, ops: [{ k: 'win.create', window: inf }] }).replace('"x":0', '"x":1e400');
      const r3 = await m.call('POST', `${C}/${space}/ops`, raw);
      if (r3.status !== 400) problems.push(`a non-finite x: ${r3.status}`);
      const n = (await state(m, space)).windows.length;
      if (n !== 0) problems.push(`${n} refused windows were written`);
      return problems.length ? { status: 'fail', detail: problems.join('\n') } : { status: 'pass' };
    }),

  'K1.4': (ctx) =>
    withSpace(ctx, 'Conformance K1.4', async (m, space) => {
      const k = kindsOf(ctx).find((x) => x.kind === 'notes')!;
      const w = newWindow(k, 0, { ref: '', path: '/' });
      await ops(m, space, [{ k: 'win.create', window: w }]);
      const d = await ops(m, space, [{ k: 'win.delete', id: w.id }]);
      const gone = !(await state(m, space)).windows.some((x) => x.id === w.id);
      const r = await ops(m, space, [{ k: 'win.restore', id: w.id }]);
      const back = (await state(m, space)).windows.find((x) => x.id === w.id);
      return d.status === 200 && gone && r.status === 200 && back && pick(back) === pick(w)
        ? { status: 'pass' }
        : { status: 'fail', detail: `delete ${d.status}, hidden ${gone}, restore ${r.status}, back ${!!back}` };
    }),

  'K1.5': (ctx) =>
    withSpace(ctx, 'Conformance K1.5', async (m, space) => {
      const k = kindsOf(ctx).find((x) => x.kind === 'notes')!;
      for (let i = 0; i < 250; i += CREATES_PER_BATCH) {
        const list = [];
        for (let j = i; j < Math.min(250, i + CREATES_PER_BATCH); j++) list.push({ k: 'win.create', window: newWindow(k, j * 10, { ref: '', path: '/' }) });
        const r = await ops(m, space, list);
        if (r.status !== 200) return { status: 'fail', detail: `filling to 250: ${r.status} ${r.text.slice(0, 200)}` };
      }
      const r = await ops(m, space, [{ k: 'win.create', window: newWindow(k, 0, { ref: '', path: '/' }) }]);
      const e = errCode(r);
      return r.status === 409 && e.code === 'conflict' && e.reason === 'space_full' ? { status: 'pass' } : { status: 'fail', detail: `the 251st answered ${r.status} ${r.text.slice(0, 200)}` };
    }),
};
