// Offline checks: every fixture under contracts/<area>/fixtures/{valid,invalid}
// against its schema, plus the registry checks that JSON Schema can't express.
//
// A fixture's file name says what it is validated against:
//   <schema>--<case>.json         the schema contracts/<area>/<schema>.json
//   <schema>.<def>--<case>.json   its $defs/<def>
// Valid fixtures must pass. Invalid fixtures must fail, and each one is listed in
// fixtures/invalid/_expect.json with the rule it breaks, the instance path where
// the failure shows and, optionally, the keyword that fails there, so it can't
// pass by failing for another reason.
// Every schema (props schemas excepted: window fixtures cover them) needs at least
// one valid and one invalid fixture.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { type SchemaRegistry, formatIssues } from './registry.ts';

export type FixtureKind = 'valid' | 'invalid';
export type FixtureResult = {
  file: string; // relative to contracts/
  kind: FixtureKind;
  ref: string; // the schema ref it was checked against
  ok: boolean;
  detail?: string;
};
export type Expectation = { rule: string; path: string; keyword?: string };

const NAME = /^([a-z0-9][a-z0-9-]*)(?:\.([a-z_][a-z0-9_]*))?--([a-z0-9][a-z0-9-]*)\.json$/;

export function fixtureRef(area: string, fileName: string): string | null {
  const m = NAME.exec(fileName);
  if (!m) return null;
  const [, stem, def] = m;
  return `${area}/${stem}.json${def ? `#/$defs/${def}` : ''}`;
}

export function areas(contractsDir: string): string[] {
  return readdirSync(contractsDir)
    .filter((name) => name !== 'conformance' && name !== 'node_modules')
    .filter((name) => statSync(join(contractsDir, name)).isDirectory())
    .sort();
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function checkFixtures(reg: SchemaRegistry): FixtureResult[] {
  const out: FixtureResult[] = [];
  for (const area of areas(reg.dir)) {
    for (const kind of ['valid', 'invalid'] as const) {
      const dir = join(reg.dir, area, 'fixtures', kind);
      if (!existsSync(dir)) continue;
      const expectPath = join(dir, '_expect.json');
      const expect = kind === 'invalid' && existsSync(expectPath) ? (readJson(expectPath) as Record<string, Expectation>) : {};
      const files = readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('_')).sort();
      for (const name of files) {
        const file = `${area}/fixtures/${kind}/${name}`;
        const ref = fixtureRef(area, name);
        if (!ref) {
          out.push({ file, kind, ref: '', ok: false, detail: 'the name must be <schema>[.<def>]--<case>.json' });
          continue;
        }
        let data: unknown;
        try {
          data = readJson(join(dir, name));
        } catch (err) {
          out.push({ file, kind, ref, ok: false, detail: `not JSON: ${(err as Error).message}` });
          continue;
        }
        let verdict;
        try {
          verdict = reg.validate(ref, data);
        } catch (err) {
          out.push({ file, kind, ref, ok: false, detail: (err as Error).message });
          continue;
        }
        if (kind === 'valid') {
          out.push({ file, kind, ref, ok: verdict.ok, detail: verdict.ok ? undefined : formatIssues(verdict.issues) });
          continue;
        }
        const want = expect[name];
        if (!want) {
          out.push({ file, kind, ref, ok: false, detail: 'missing from _expect.json (each invalid fixture names the rule it breaks)' });
        } else if (verdict.ok) {
          out.push({ file, kind, ref, ok: false, detail: `passed, but must fail: ${want.rule}` });
        } else if (!verdict.issues.some((i) => (i.path === want.path || i.path.startsWith(want.path + '/')) && (!want.keyword || i.keyword === want.keyword))) {
          const where = `${want.path || '/'}${want.keyword ? ` with ${want.keyword}` : ''}`;
          out.push({ file, kind, ref, ok: false, detail: `failed, but not at ${where} (${want.rule}): ${formatIssues(verdict.issues)}` });
        } else {
          out.push({ file, kind, ref, ok: true, detail: want.rule });
        }
      }
      for (const listed of Object.keys(expect)) {
        if (!files.includes(listed)) {
          out.push({ file: `${area}/fixtures/invalid/_expect.json`, kind, ref: '', ok: false, detail: `lists ${listed}, which doesn't exist` });
        }
      }
    }
  }
  return out;
}

/** Schemas that need their own valid and invalid fixtures. */
export function schemasNeedingFixtures(reg: SchemaRegistry): string[] {
  return reg.schemas.filter((s) => s !== 'common.json' && !s.startsWith('canvas/props/'));
}

export function coverage(reg: SchemaRegistry, results: FixtureResult[]): string[] {
  const missing: string[] = [];
  for (const schema of schemasNeedingFixtures(reg)) {
    for (const kind of ['valid', 'invalid'] as const) {
      if (!results.some((r) => r.kind === kind && r.ref.split('#')[0] === schema)) missing.push(`${schema} has no ${kind} fixture`);
    }
  }
  return missing;
}

type Entry = {
  kind: string;
  min: { w: number; h: number };
  max: { w: number; h: number };
  default: { w: number; h: number };
  ref_type: string | null;
  props_schema: string;
};

/**
 * K2 registry checks: kinds.json validates, kinds are unique and complete,
 * min <= default <= max, every props_schema resolves, and window.json's
 * per-kind rules match the registry.
 */
export function checkRegistry(reg: SchemaRegistry): string[] {
  const problems: string[] = [];
  const registryPath = join(reg.dir, 'canvas', 'kinds.json');
  if (!existsSync(registryPath)) return ['canvas/kinds.json is missing'];
  const registry = readJson(registryPath) as { kinds: Entry[] };
  const verdict = reg.validate('canvas/kind-registry.json', registry);
  if (!verdict.ok) problems.push(`canvas/kinds.json: ${formatIssues(verdict.issues)}`);
  const kinds = registry.kinds ?? [];
  const common = readJson(join(reg.dir, 'common.json')) as { $defs: { window_kind: { enum: string[] } } };
  const all = common.$defs.window_kind.enum;
  const names = kinds.map((k) => k.kind);
  for (const k of all) if (!names.includes(k)) problems.push(`canvas/kinds.json has no entry for ${k}`);
  const seen = new Set<string>();
  for (const e of kinds) {
    if (seen.has(e.kind)) problems.push(`canvas/kinds.json lists ${e.kind} twice`);
    seen.add(e.kind);
    for (const d of ['w', 'h'] as const) {
      if (!(e.min[d] <= e.default[d] && e.default[d] <= e.max[d])) problems.push(`${e.kind}: ${d} must be min <= default <= max`);
    }
    if (!reg.has(e.props_schema)) problems.push(`${e.kind}: props_schema ${e.props_schema} doesn't resolve`);
  }
  // window.json mirrors the registry.
  const win = readJson(join(reg.dir, 'canvas', 'window.json')) as {
    $defs: { kind_rules: { allOf: Array<{ if: { properties: { kind: { const: string } } }; then: { properties: Record<string, any> } }> } };
  };
  const rules = new Map(win.$defs.kind_rules.allOf.map((r) => [r.if.properties.kind.const, r.then.properties]));
  for (const e of kinds) {
    const r = rules.get(e.kind);
    if (!r) {
      problems.push(`canvas/window.json has no kind rule for ${e.kind}`);
      continue;
    }
    const rect = r.rect?.properties ?? {};
    const sizes = [rect.w?.minimum, rect.w?.maximum, rect.h?.minimum, rect.h?.maximum];
    const want = [e.min.w, e.max.w, e.min.h, e.max.h];
    if (sizes.join() !== want.join()) problems.push(`canvas/window.json ${e.kind}: sizes ${sizes.join('/')} differ from kinds.json ${want.join('/')}`);
    const refType = r.ref?.type === 'null' ? null : r.ref?.properties?.type?.const;
    if (refType !== e.ref_type) problems.push(`canvas/window.json ${e.kind}: ref type ${refType} differs from kinds.json ${e.ref_type}`);
    if (`canvas/${r.props?.$ref}` !== e.props_schema) problems.push(`canvas/window.json ${e.kind}: props ${r.props?.$ref} differs from kinds.json ${e.props_schema}`);
  }
  for (const k of rules.keys()) if (!names.includes(k)) problems.push(`canvas/window.json has a rule for unknown kind ${k}`);
  return problems;
}
