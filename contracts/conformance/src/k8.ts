// K8 behavioural checks (CONTRACTS K8 v1.1, the module manifest; CP-P2).
// K8.1 validates the served list; K8.2 asks every route of every module for
// the app's page (200 text/html); K8.3 resolves every window page through
// GET /modules/{id}. The check that a manifest grants no permission its
// module doesn't use is FounderOS's own static test (P-05), not a
// black-box check.
import type { CheckFn, CheckContext } from './runner.ts';
import { Member } from './member.ts';

export const MODULES = '/api/v1/fos/modules';

type Win = { kind: string; page: string; title: string };
type Manifest = { id: string; routes: { path: string; title: string }[]; windows: Win[] };
type List = { v: number; modules: Manifest[] };

/** A route with its $params filled, so a server's router resolves it to the app. */
export function fill(path: string): string {
  return path.replace(/\$[A-Za-z_][A-Za-z0-9_]*/g, 'conformance');
}

async function list(ctx: CheckContext): Promise<{ list: List | null; detail?: string }> {
  const r = await Member.of(ctx).call('GET', MODULES);
  if (r.status !== 200) return { list: null, detail: `GET ${MODULES} answered ${r.status}` };
  return { list: r.body as List };
}

/** The page a browser gets for path: the app's HTML, with the member's session. */
async function page(ctx: CheckContext, path: string): Promise<{ status: number; type: string }> {
  const m = Member.of(ctx);
  const url = new URL(path.replace(/^\//, ''), ctx.base.href.endsWith('/') ? ctx.base : new URL(ctx.base.href + '/'));
  const res = await fetch(url, { headers: { Accept: 'text/html', Cookie: `better-auth.session_token=${encodeURIComponent(ctx.member.slice(ctx.member.indexOf(':') + 1))}`, 'X-Workspace-ID': m.workspace }, redirect: 'follow' });
  await res.arrayBuffer().catch(() => undefined);
  return { status: res.status, type: res.headers.get('content-type') ?? '' };
}

export const checks: Record<string, CheckFn> = {
  'K8.1': async (ctx) => {
    const { list: l, detail } = await list(ctx);
    if (!l) return { status: 'fail', detail };
    const v = ctx.registry.validate('modules/manifest.json#/$defs/list', l);
    if (!v.ok) return { status: 'fail', detail: v.issues.map((i) => `${i.path || '/'} ${i.message}`).slice(0, 10).join('\n') };
    if (JSON.stringify(l).includes('"x_fos"')) return { status: 'fail', detail: 'the served list carries x_fos (FounderOS strips it before serving)' };
    return { status: 'pass', detail: `${l.modules.length} manifests validate as {v: ${l.v}, modules}` };
  },
  'K8.2': async (ctx) => {
    const { list: l, detail } = await list(ctx);
    if (!l) return { status: 'fail', detail };
    const bad: string[] = [];
    let n = 0;
    for (const m of l.modules) {
      for (const r of m.routes) {
        n++;
        const p = await page(ctx, fill(r.path));
        if (p.status !== 200 || !p.type.toLowerCase().startsWith('text/html')) bad.push(`${m.id} ${r.path}: ${p.status} ${p.type || 'no content-type'}`);
      }
    }
    return bad.length ? { status: 'fail', detail: bad.join('\n') } : { status: 'pass', detail: `${n} routes answer 200 text/html` };
  },
  'K8.3': async (ctx) => {
    const { list: l, detail } = await list(ctx);
    if (!l) return { status: 'fail', detail };
    const m = Member.of(ctx);
    const bad: string[] = [];
    let n = 0;
    for (const mod of l.modules.filter((x) => x.windows.length)) {
      const r = await m.call('GET', `${MODULES}/${encodeURIComponent(mod.id)}`);
      if (r.status !== 200) {
        bad.push(`${mod.id}: GET ${MODULES}/${mod.id} answered ${r.status}`);
        continue;
      }
      if (!ctx.registry.validate('modules/manifest.json', r.body).ok) bad.push(`${mod.id}: the manifest fails modules/manifest.json`);
      const got = (r.body as Manifest).windows ?? [];
      for (const w of mod.windows) {
        n++;
        if (!got.some((g) => g.page === w.page && g.kind === w.kind)) bad.push(`${mod.id}:${w.page} (${w.kind}) does not resolve`);
      }
    }
    return bad.length ? { status: 'fail', detail: bad.join('\n') } : { status: 'pass', detail: `${n} window pages resolve through ${MODULES}/{id}` };
  },
};
