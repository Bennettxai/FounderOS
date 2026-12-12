import fs from 'node:fs';
import path from 'node:path';

/**
 * Every route in the route tree (web/src/app/routes, as routeTree.gen.ts
 * builds it), as a URL a signed-in phone opens, with each $param filled by
 * an id the e2e mocks know (or one that matches nothing: that route's
 * not-found state). The sign-in screens and the invite page are left to
 * auth.spec.ts (they need a signed-out user; /mfa, the two-step sign-in
 * set-up outside the frame, is its `› mfa` case), /connect has no server, and
 * /n/$id is a hop that replaces itself (notifications.spec.ts).
 */
const routesDir = path.resolve(import.meta.dirname, '../../../src/app/routes');

const PARAMS: Record<string, string> = {
  approvalId: 'ap-post',
  computerId: 'c-missing',
  id: 'e-missing',
  slug: 'missing-skill',
  threadId: 'thread-missing',
  by: 'agent',
  key: '~',
  token: 'tok-missing',
  notificationId: 'n-missing',
};

const SKIP = new Set(['/login', '/mfa', '/register', '/join', '/join/tok-missing', '/connect', '/welcome', '/n/n-missing']);

export function phoneRoutes(): string[] {
  const out = new Set<string>();
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.tsx')) {
        const rel = path.relative(routesDir, p).replace(/\.tsx$/, '');
        const segs = rel
          .split(path.sep)
          .flatMap((s) => s.split('.'))
          .filter((s) => !['__root', 'index', 'route'].includes(s))
          .map((s) => (s.startsWith('$') ? (PARAMS[s.slice(1)] ?? `p-${s.slice(1)}`) : s));
        out.add(`/${segs.join('/')}`);
      }
    }
  };
  walk(routesDir);
  return [...out].filter((r) => !SKIP.has(r)).sort();
}
