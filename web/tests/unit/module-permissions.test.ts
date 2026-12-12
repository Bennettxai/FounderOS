import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * P-05 (spec/v3/workstreams/P-apps.md §4.3): the static permission check.
 * Each module's web sources are scanned for /api/v1/fos/<seg> literals and
 * external https:// origins. GET gives read:<area>; every other method, or
 * one the scan can't see, gives write:<area>. The area is the owning module
 * of the path, computed as platform.moduleForPath does. The declared
 * permissions must equal the used ones, and data must be a subset of the
 * read areas.
 *
 * One reading of "every external https:// origin literal": text in a
 * placeholder (hint text in an input) is not a request target, so it is
 * skipped; so is a bare "https://" with no host.
 */

const WEB = join(__dirname, '..', '..');
const ROOT = join(WEB, '..');
const MANIFESTS = join(ROOT, 'desktop/backend-go/internal/founderos/modules/manifests');
const FIXTURES = join(WEB, 'tests/fixtures/apps/permissions');

/** Each module's web sources: its module folder and its route files (§4.3). */
export const MODULE_SOURCES: Record<string, string[]> = {
  home: ['src/modules/home', 'src/app/routes/home.tsx'],
  chat: ['src/modules/chat', 'src/app/routes/chat'],
  studio: ['src/modules/studio', 'src/app/routes/studio'],
  contentlab: ['src/modules/lab', 'src/app/routes/lab'],
  funnel: ['src/modules/funnel', 'src/app/routes/funnel'],
  agents: ['src/modules/agents', 'src/app/routes/agents'],
  skills: ['src/modules/skills', 'src/app/routes/skills'],
  compute: ['src/modules/compute', 'src/app/routes/compute'],
  // The Desktop and Canopy launchers live in the shell (W13); they call no FounderOS route.
  desktop: ['src/app/frame/launchers.tsx'],
  canopy: [],
  brain: ['src/modules/brain', 'src/app/routes/brain'],
  connections: ['src/modules/connections', 'src/app/routes/connections'],
  usage: ['src/modules/usage', 'src/modules/burn', 'src/app/routes/usage'],
  blueprint: ['src/modules/blueprint', 'src/app/routes/blueprint'],
  settings: ['src/modules/settings', 'src/app/routes/settings'],
};

const PLATFORM = new Set(['events', 'approvals', 'media', 'session']);
const SEGMENT_MODULES: Record<string, string> = { lab: 'contentlab', threads: 'chat', invites: 'settings' };

/** platform.moduleForPath's rule for the first path segment. */
export function areaOf(segment: string): string {
  const s = segment.replace(/-/g, '_');
  if (!s || PLATFORM.has(s) || s.startsWith(':')) return 'platform';
  return SEGMENT_MODULES[s] ?? s;
}

function files(rel: string): string[] {
  const p = join(WEB, rel);
  if (!existsSync(p)) return [];
  if (statSync(p).isFile()) return [p];
  return readdirSync(p).flatMap((n) => files(join(rel, n)));
}

const SOURCE = /\.(ts|tsx)$/;
const TEST = /\.test\.(ts|tsx)$/;

/** The permissions one source text uses. */
export function scan(text: string): Set<string> {
  const used = new Set<string>();
  const re = /['"`]\/api\/v1\/fos\/([a-z0-9_-]*)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const before = text.slice(Math.max(0, m.index - 48), m.index);
    const method = (/api\.(GET|POST|PUT|PATCH|DELETE)\(\s*$/.exec(before) ?? /['"](GET|POST|PUT|PATCH|DELETE)['"]\s*,\s*$/.exec(before))?.[1];
    used.add(`${method === 'GET' ? 'read' : 'write'}:${areaOf(m[1])}`);
  }
  const origin = /https:\/\/([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?::\d{1,5})?)/g;
  for (let m = origin.exec(text); m; m = origin.exec(text)) {
    const before = text.slice(Math.max(0, m.index - 16), m.index);
    if (/placeholder\s*[=:]\s*['"{`]*$/.test(before)) continue;
    used.add(`net:https://${m[1]}`);
  }
  return used;
}

export function usedBy(paths: string[]): Set<string> {
  const used = new Set<string>();
  for (const f of paths.flatMap(files).filter((f) => SOURCE.test(f) && !TEST.test(f))) for (const p of scan(readFileSync(f, 'utf8'))) used.add(p);
  return used;
}

type Manifest = { id: string; permissions: string[]; data: string[] };
const manifests: Manifest[] = readdirSync(MANIFESTS)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(join(MANIFESTS, f), 'utf8')) as Manifest);

/** The problems with one module's declaration against what it uses. */
export function check(declared: { permissions: string[]; data: string[] }, used: Set<string>): string[] {
  const out: string[] = [];
  const dec = new Set(declared.permissions);
  for (const p of used) if (!dec.has(p)) out.push(`uses ${p} but doesn't declare it`);
  for (const p of dec) if (!used.has(p)) out.push(`declares ${p} but doesn't use it`);
  const reads = new Set([...dec].filter((p) => p.startsWith('read:')).map((p) => p.slice(5)));
  for (const d of declared.data) if (!reads.has(d)) out.push(`data ${d} is not a read area`);
  return out;
}

describe('P-05: the static permission check', () => {
  it('lists sources for exactly the 15 modules', () => {
    expect(Object.keys(MODULE_SOURCES).sort()).toEqual(manifests.map((m) => m.id).sort());
    expect(manifests).toHaveLength(15);
  });

  for (const m of manifests) {
    it(`${m.id}: declared permissions equal the used ones, and data is a subset of the reads`, () => {
      const used = usedBy(MODULE_SOURCES[m.id]);
      expect(check(m, used), `${m.id} sources: ${MODULE_SOURCES[m.id].join(', ')}`).toEqual([]);
    });
  }

  it('the areas follow platform.moduleForPath', () => {
    expect(areaOf('lab')).toBe('contentlab');
    expect(areaOf('threads')).toBe('chat');
    expect(areaOf('approvals')).toBe('platform');
    expect(areaOf('events')).toBe('platform');
    expect(areaOf('invites')).toBe('settings');
    expect(areaOf('lead-magnets')).toBe('lead_magnets');
    expect(areaOf('')).toBe('platform');
  });

  it('a module that writes to Funnel without write:funnel fails', () => {
    const used = scan(readFileSync(join(FIXTURES, 'missing-write.tsx.txt'), 'utf8'));
    expect([...used].sort()).toEqual(['read:funnel', 'write:funnel']);
    expect(check({ permissions: ['read:funnel'], data: ['funnel'] }, used)).toEqual(['uses write:funnel but doesn\'t declare it']);
  });

  it('a module that declares an unused write:usage fails', () => {
    const used = scan(readFileSync(join(FIXTURES, 'unused-write.tsx.txt'), 'utf8'));
    expect(check({ permissions: ['read:usage', 'write:usage'], data: ['usage'] }, used)).toEqual(['declares write:usage but doesn\'t use it']);
  });

  it('data outside the read areas fails', () => {
    expect(check({ permissions: ['read:usage'], data: ['usage', 'funnel'] }, new Set(['read:usage']))).toEqual(['data funnel is not a read area']);
  });

  it('reads methods from api.X( and from a method literal before the path; an unknown method is a write; placeholders are not origins', () => {
    const used = scan(readFileSync(join(FIXTURES, 'mixed.ts.txt'), 'utf8'));
    expect([...used].sort()).toEqual(['net:https://api.example.com', 'read:studio', 'write:chat', 'write:connections']);
  });

  it('scans every listed source file that exists', () => {
    for (const [id, paths] of Object.entries(MODULE_SOURCES)) {
      for (const p of paths) expect(existsSync(join(WEB, p)), `${id}: ${relative(WEB, join(WEB, p))}`).toBe(true);
    }
  });
});
