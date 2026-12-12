// K2 behavioural checks (CONTRACTS K2, the window-kind registry). K2.1 is
// static (the runner's offline check) and also checks the served registry
// here; K2.2 and K2.3 need a guest session (K5), so they wait for the share
// links (M, P4); K2.4 creates a reserved kind and expects invalid.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CheckFn } from './runner.ts';
import { Member, errCode } from './member.ts';
import { kindsOf, makeSpace, newWindow, ops, state } from './k1.ts';

const C = '/api/v1/fos/canvas';

export const checks: Record<string, CheckFn> = {
  'K2.1': async (ctx) => {
    const m = Member.of(ctx);
    const r = await m.call('GET', `${C}/kinds`);
    if (r.status !== 200) return { status: 'fail', detail: `GET /canvas/kinds answered ${r.status}` };
    const want = JSON.parse(readFileSync(join(ctx.registry.dir, 'canvas', 'kinds.json'), 'utf8')) as unknown;
    const v = ctx.registry.validate('canvas/kind-registry.json', r.body);
    if (!v.ok) return { status: 'fail', detail: 'the served registry fails canvas/kind-registry.json' };
    return JSON.stringify(r.body) === JSON.stringify(want) ? { status: 'pass', detail: 'the served registry is canvas/kinds.json' } : { status: 'fail', detail: 'the served registry differs from canvas/kinds.json' };
  },
  'K2.2': async () => ({ status: 'not_built', detail: 'needs a guest session: share links and the guest projection (K5, M in P4)' }),
  'K2.3': async () => ({ status: 'not_built', detail: 'needs a guest session: share links and the guest projection (K5, M in P4)' }),
  'K2.4': async (ctx) => {
    const m = Member.of(ctx);
    const sp = await makeSpace(m, 'Conformance K2.4');
    try {
      const reserved = kindsOf(ctx).filter((k) => k.available === 'reserved');
      const bad: string[] = [];
      for (const k of reserved) {
        const r = await ops(m, sp.id, [{ k: 'win.create', window: newWindow(k, 0, { ref: 'x:y', path: '/' }) }]);
        if (r.status !== 400 || errCode(r).code !== 'invalid') bad.push(`${k.kind}: ${r.status}`);
      }
      if ((await state(m, sp.id)).windows.length) bad.push('a reserved window was written');
      return bad.length ? { status: 'fail', detail: bad.join('\n') } : { status: 'pass', detail: `${reserved.map((k) => k.kind).join(', ')} rejected with invalid` };
    } finally {
      await m.call('DELETE', `${C}/${sp.id}`).catch(() => undefined);
    }
  },
};
