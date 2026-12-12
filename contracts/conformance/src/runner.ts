// Runs a profile's sections and builds conformance-report.json.
//
// Offline mode needs no server: it validates every fixture (valid ones pass,
// invalid ones fail for the rule they name) and runs the checks that are static
// by nature (K2.1, K9.1, K10.2). Online mode runs the behavioural checks against
// --base, each from its section module; a check whose module isn't written yet
// is not_built. In P0 no section module exists, so every online check is
// not_built.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTRACTS_VERSION, SECTIONS, type CheckDef, type SectionDef } from './catalog.ts';
import { type FixtureResult, checkFixtures, checkRegistry, coverage } from './fixtures.ts';
import type { Profile } from './meta.ts';
import { SchemaRegistry } from './registry.ts';

export type Status = 'pass' | 'fail' | 'not_built' | 'skipped';
export type CheckOutcome = { status: Status; detail?: string };
export type CheckReport = { id: string; title: string; sec: boolean; status: Status; detail?: string; duration_ms: number };
export type SectionReport = { id: string; title: string; version: string; claimed: boolean; checks: CheckReport[] };
export type Report = {
  v: 1;
  tool: { name: 'fos-conformance'; version: string };
  contracts: { version: string };
  mode: 'offline' | 'online';
  started_at: string;
  finished_at: string;
  target: { base: string | null };
  profile: { name: string; claims: string[] };
  summary: { total: number; pass: number; fail: number; not_built: number; skipped: number; ok: boolean };
  sections: SectionReport[];
  fixtures: { checked: number; failed: number; failures: Array<{ file: string; detail: string }> } | null;
};

/** What a behavioural check gets. The member token stays here and never reaches the report. */
export type CheckContext = {
  base: URL;
  member: string;
  registry: SchemaRegistry;
  profile: Profile;
  log: (line: string) => void;
};
export type CheckFn = (ctx: CheckContext) => Promise<CheckOutcome>;
export type SectionModule = { checks?: Record<string, CheckFn> };
export type ModuleLoader = (name: string) => Promise<SectionModule | null>;

export type RunOptions = {
  mode: 'offline' | 'online';
  profile: Profile;
  contractsDir?: string;
  base?: string;
  member?: string;
  loadModule?: ModuleLoader;
  log?: (line: string) => void;
  now?: () => Date;
};

const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

/** Loads src/<name> when it exists; a missing module means its checks aren't built. */
export const defaultLoader: ModuleLoader = async (name) => {
  try {
    return (await import(new URL(`./${name}`, import.meta.url).href)) as SectionModule;
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'ERR_MODULE_NOT_FOUND') return null;
    throw err;
  }
};

/** The base URL as the report shows it: origin and path only, no credentials or query. */
export function publicBase(base: string): string {
  const u = new URL(base);
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
}

function fixtureCheck(section: SectionDef, results: FixtureResult[], missing: string[]): CheckReport {
  const mine = results.filter((r) => belongsTo(section, r.file));
  const bad = mine.filter((r) => !r.ok);
  const gaps = missing.filter((m) => section.areas.some((a) => m.startsWith(a + '/')) && belongsTo(section, m));
  const ok = bad.length === 0 && gaps.length === 0 && mine.length > 0;
  const detail = ok
    ? `${mine.filter((r) => r.kind === 'valid').length} valid pass, ${mine.filter((r) => r.kind === 'invalid').length} invalid fail as named`
    : [...bad.map((r) => `${r.file}: ${r.detail}`), ...gaps, ...(mine.length === 0 ? ['no fixtures'] : [])].join('\n');
  return { id: `${section.id}.fixtures`, title: "The section's fixtures: valid ones pass, invalid ones fail for the rule they name", sec: false, status: ok ? 'pass' : 'fail', detail: detail.slice(0, 4000), duration_ms: 0 };
}

/**
 * K1 and K2 share canvas/: the registry and its schema are K2, the rest K1.
 * K3 and K4 share ws/: pr, left and play frames are K4, the rest K3.
 */
function belongsTo(section: SectionDef, file: string): boolean {
  const area = file.split('/')[0];
  if (!section.areas.includes(area)) return false;
  const name = file.split('/').pop() ?? '';
  if (area === 'canvas') {
    const k2 = name.startsWith('kind-registry');
    return section.id === 'K2' ? k2 : !k2;
  }
  if (area === 'ws') {
    const k4 = /^(pr|left|play)(-|$)/.test(name.split('--')[1]?.replace(/\.json$/, '') ?? '');
    return section.id === 'K4' ? k4 : !k4;
  }
  return true;
}

type StaticCheck = (reg: SchemaRegistry, results: FixtureResult[]) => CheckOutcome;

/** Checks that need no server, run in offline mode. */
const STATIC: Record<string, StaticCheck> = {
  'K2.1': (reg) => {
    const problems = checkRegistry(reg);
    return problems.length ? { status: 'fail', detail: problems.join('\n') } : { status: 'pass', detail: 'canvas/kinds.json validates; 18 kinds; every props_schema resolves; window.json matches' };
  },
  'K9.1': (_reg, results) => {
    const timelines = results.filter((r) => r.kind === 'valid' && r.ref === 'video/timeline.json');
    const bad = timelines.filter((r) => !r.ok);
    if (timelines.length === 0) return { status: 'fail', detail: 'no fixture timelines' };
    return bad.length ? { status: 'fail', detail: bad.map((r) => `${r.file}: ${r.detail}`).join('\n') } : { status: 'pass', detail: `${timelines.length} fixture timelines validate` };
  },
  'K10.2': (reg) => {
    const dir = join(reg.dir, 'import', 'fixtures', 'invalid');
    const cases = ['records.preset--env-value-arg.json', 'records.project--email-name.json'];
    const passed: string[] = [];
    for (const name of cases) {
      let data: unknown;
      try {
        data = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      } catch {
        return { status: 'fail', detail: `missing fixture import/fixtures/invalid/${name}` };
      }
      if (reg.validate('import/records.json', data).ok) passed.push(name);
    }
    return passed.length ? { status: 'fail', detail: `the schema accepted ${passed.join(', ')}` } : { status: 'pass', detail: 'records with an env value or an email are rejected' };
  },
};

function check(def: CheckDef, outcome: CheckOutcome, ms = 0): CheckReport {
  return { id: def.id, title: def.title, sec: def.sec === true, status: outcome.status, ...(outcome.detail ? { detail: outcome.detail.slice(0, 4000) } : {}), duration_ms: ms };
}

export async function run(opts: RunOptions): Promise<Report> {
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? (() => {});
  const started = now();
  const registry = new SchemaRegistry(opts.contractsDir);
  const claims = new Set<string>(opts.profile.claims);
  const sections: SectionReport[] = [];
  let fixtures: Report['fixtures'] = null;

  if (opts.mode === 'offline') {
    const results = checkFixtures(registry);
    const missing = coverage(registry, results);
    const failures = [
      ...results.filter((r) => !r.ok).map((r) => ({ file: r.file, detail: r.detail ?? '' })),
      ...missing.map((m) => ({ file: m.split(' ')[0], detail: m })),
    ];
    fixtures = { checked: results.length, failed: failures.length, failures };
    for (const s of SECTIONS) {
      const claimed = claims.has(s.id);
      const checks: CheckReport[] = [];
      if (claimed) {
        checks.push(fixtureCheck(s, results, missing));
        for (const def of s.checks) {
          const fn = STATIC[def.id];
          checks.push(fn ? check(def, fn(registry, results)) : check(def, { status: 'skipped', detail: 'needs a server; run without --offline' }));
        }
      }
      sections.push({ id: s.id, title: s.title, version: s.version, claimed, checks });
    }
  } else {
    if (!opts.base || !opts.member) throw new Error('online mode needs a base URL and a member token');
    const ctx: CheckContext = { base: new URL(opts.base), member: opts.member, registry, profile: opts.profile, log };
    const load = opts.loadModule ?? defaultLoader;
    for (const s of SECTIONS) {
      const claimed = claims.has(s.id);
      const checks: CheckReport[] = [];
      if (claimed) {
        const impl: Record<string, CheckFn> = {};
        for (const name of s.modules) Object.assign(impl, (await load(name))?.checks ?? {});
        for (const def of s.checks) {
          const fn = impl[def.id];
          if (!fn) {
            checks.push(check(def, { status: 'not_built', detail: `no implementation yet (${s.modules.join(' or ')})` }));
            continue;
          }
          const t0 = performance.now();
          let outcome: CheckOutcome;
          try {
            outcome = await fn(ctx);
          } catch (err) {
            outcome = { status: 'fail', detail: `threw: ${(err as Error).message}` };
          }
          checks.push(check(def, outcome, Math.round(performance.now() - t0)));
          log(`${def.id} ${outcome.status}`);
        }
      }
      sections.push({ id: s.id, title: s.title, version: s.version, claimed, checks });
    }
  }

  const all = sections.flatMap((s) => s.checks);
  const count = (st: Status) => all.filter((c) => c.status === st).length;
  const summary = { total: all.length, pass: count('pass'), fail: count('fail'), not_built: count('not_built'), skipped: count('skipped'), ok: count('fail') === 0 };
  return {
    v: 1,
    tool: { name: 'fos-conformance', version: VERSION },
    contracts: { version: CONTRACTS_VERSION },
    mode: opts.mode,
    started_at: started.toISOString(),
    finished_at: now().toISOString(),
    target: { base: opts.mode === 'online' && opts.base ? publicBase(opts.base) : null },
    profile: { name: opts.profile.name, claims: [...opts.profile.claims] },
    summary,
    sections,
    fixtures,
  };
}
