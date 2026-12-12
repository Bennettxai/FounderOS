// The schema registry: every JSON Schema under contracts/, loaded into one
// Ajv 2020-12 instance with the FounderOS keywords, addressable by path.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020Module from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import type { ErrorObject, ValidateFunction } from 'ajv';
import { fosKeywords } from './keywords.ts';

export const SCHEMA_DIALECT = 'https://json-schema.org/draft/2020-12/schema';
export const ID_BASE = 'https://contracts.founderos.invalid/';

/** contracts/ in this checkout: two levels up from src/. */
export const DEFAULT_CONTRACTS_DIR = fileURLToPath(new URL('../../', import.meta.url));

// ajv and ajv-formats are CommonJS; under Node ESM the default import may be the
// module object or the class itself.
type AjvCtor = new (opts: Record<string, unknown>) => AjvLike;
export type AjvLike = {
  addSchema(schema: object): unknown;
  addKeyword(def: object): unknown;
  getSchema(ref: string): ValidateFunction | undefined;
};
const Ajv2020 = ((Ajv2020Module as unknown as { default?: AjvCtor }).default ?? Ajv2020Module) as unknown as AjvCtor;
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ?? addFormatsModule) as unknown as (ajv: AjvLike) => void;

export type Issue = { path: string; keyword: string; message: string };
export type Verdict = { ok: boolean; issues: Issue[] };

/** An Ajv 2020-12 instance with formats and the FounderOS keywords. */
export function createAjv(): AjvLike {
  const ajv = new Ajv2020({ strict: true, strictTypes: false, strictRequired: false, allErrors: true, allowUnionTypes: true });
  addFormats(ajv);
  for (const kw of fosKeywords) ajv.addKeyword(kw);
  return ajv;
}

const SKIP_DIRS = new Set(['fixtures', 'conformance', 'node_modules']);

/** Every .json file under dir, skipping fixtures, the runner and node_modules. */
function jsonFiles(dir: string, root = dir): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (!SKIP_DIRS.has(name)) out.push(...jsonFiles(full, root));
    } else if (name.endsWith('.json')) {
      out.push(full);
    }
  }
  return out;
}

export function toPosix(p: string): string {
  return p.split(sep).join('/');
}

export class SchemaRegistry {
  readonly dir: string;
  /** Schema paths relative to contracts/, for example "canvas/window.json". */
  readonly schemas: string[] = [];
  /** JSON files under contracts/ that aren't schemas, for example "canvas/kinds.json". */
  readonly data: string[] = [];
  private readonly ajv: AjvLike;
  private readonly cache = new Map<string, ValidateFunction>();

  constructor(dir: string = DEFAULT_CONTRACTS_DIR) {
    this.dir = dir;
    this.ajv = createAjv();
    for (const file of jsonFiles(dir)) {
      const rel = toPosix(relative(dir, file));
      const doc = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      if (doc.$schema !== SCHEMA_DIALECT) {
        this.data.push(rel);
        continue;
      }
      if (doc.$id !== ID_BASE + rel) {
        throw new Error(`${rel}: $id must be ${ID_BASE + rel}, is ${String(doc.$id)}`);
      }
      this.ajv.addSchema(doc);
      this.schemas.push(rel);
    }
  }

  has(schemaPath: string): boolean {
    return this.schemas.includes(schemaPath);
  }

  /** Compile (once) the schema at "area/file.json" or "area/file.json#/$defs/name". */
  validator(ref: string): ValidateFunction {
    let fn = this.cache.get(ref);
    if (!fn) {
      const [file] = ref.split('#');
      if (!this.has(file)) throw new Error(`no schema ${file} under ${this.dir}`);
      fn = this.ajv.getSchema(ID_BASE + ref);
      if (!fn) throw new Error(`no schema at ${ref}`);
      this.cache.set(ref, fn);
    }
    return fn;
  }

  validate(ref: string, value: unknown): Verdict {
    const fn = this.validator(ref);
    const ok = fn(value) as boolean;
    return { ok, issues: ok ? [] : toIssues(fn.errors ?? []) };
  }
}

export function toIssues(errors: ErrorObject[]): Issue[] {
  return errors.map((e) => ({ path: e.instancePath, keyword: e.keyword, message: e.message ?? '' }));
}

export function formatIssues(issues: Issue[], max = 5): string {
  const shown = issues.slice(0, max).map((i) => `${i.path || '/'} ${i.message} (${i.keyword})`);
  if (issues.length > max) shown.push(`and ${issues.length - max} more`);
  return shown.join('; ');
}
