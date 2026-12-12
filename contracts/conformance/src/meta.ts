// The runner's own shapes: the profile it reads and the report it writes.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ValidateFunction } from 'ajv';
import { type Verdict, createAjv, formatIssues, toIssues } from './registry.ts';
import { SECTION_IDS, type SectionId } from './catalog.ts';

const SCHEMA_DIR = new URL('../schemas/', import.meta.url);
const ajv = createAjv();
const compiled = new Map<string, ValidateFunction>();

function validator(name: 'profile' | 'report'): ValidateFunction {
  let fn = compiled.get(name);
  if (!fn) {
    const schema = JSON.parse(readFileSync(fileURLToPath(new URL(`${name}.json`, SCHEMA_DIR)), 'utf8')) as object;
    ajv.addSchema(schema);
    fn = ajv.getSchema(`https://contracts.founderos.invalid/conformance/schemas/${name}.json`);
    if (!fn) throw new Error(`can't compile schemas/${name}.json`);
    compiled.set(name, fn);
  }
  return fn;
}

export function validateMeta(name: 'profile' | 'report', value: unknown): Verdict {
  const fn = validator(name);
  const ok = fn(value) as boolean;
  return { ok, issues: ok ? [] : toIssues(fn.errors ?? []) };
}

export type Profile = { v: 1; name: string; claims: SectionId[]; notes?: string };

export class UsageError extends Error {}

export function loadProfile(path: string): Profile {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new UsageError(`can't read the profile ${path}: ${(err as Error).message}`);
  }
  const verdict = validateMeta('profile', raw);
  if (!verdict.ok) throw new UsageError(`the profile ${path} is invalid: ${formatIssues(verdict.issues)}`);
  const profile = raw as Profile;
  // Keep the catalog's order so reports compare cleanly.
  profile.claims = SECTION_IDS.filter((id) => profile.claims.includes(id));
  return profile;
}

export const DEFAULT_PROFILE = fileURLToPath(new URL('../profiles/founderos.json', import.meta.url));
