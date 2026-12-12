// Shared paths and helpers for the W16 parity scripts (spec/v2/workstreams/W16-parity.md §3.7, §3.8).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '../../..');
export const WEB = join(ROOT, 'web');
export const CAPTURES_DIR = join(ROOT, 'research/v2/captures/gladOS');
export const MEASURES_DIR = join(ROOT, 'research/v2/layout-measures/gladOS');
export const PARITY_DIR = join(ROOT, 'research/v2/parity');
export const RECORDS_DIR = join(WEB, 'tests/e2e/layout/records');
export const LAYOUT_DIR = join(WEB, 'tests/e2e/layout');
export const MANIFEST_FILE = join(HERE, 'captures.json');
export const REGIONS_FILE = join(HERE, 'gladOS-regions.json');
/** Kept screens (W09-09, W16 §3.6): measured on the 2.0 build at its tag, checked on 2.1 with the same selectors. */
export const KEPT_REGIONS_FILE = join(HERE, 'founderos-2.0-regions.json');
export const KEPT_RECORDS_DIR = join(RECORDS_DIR, 'kept');
export const KEPT_MEASURES_DIR = join(ROOT, 'research/v2/layout-measures/founderos-2.0');
export const KEPT_CAPTURES_DIR = join(ROOT, 'research/v2/captures/founderos-2.0');
/** The frozen GladOS checkout (run rule 2). Tests point this at a throwaway repo. */
export const FROZEN = resolve(process.env.FOS_GLADOS_REPO || join(homedir(), 'projects/glados'));

/** The record helpers, loaded from the harness (Node strips the types). */
export const harness = () => import(join(WEB, 'tests/e2e/layout/harness/record.ts'));
export const harnessChecks = () => import(join(WEB, 'tests/e2e/layout/harness/checks.ts'));
export const harnessMeasure = () => import(join(WEB, 'tests/e2e/layout/harness/measure.ts'));

export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
export const today = () => new Date().toISOString().slice(0, 10);

/** Playwright from the web app's own install. */
export async function playwright() {
  const { createRequire } = await import('node:module');
  return createRequire(join(WEB, 'package.json'))('playwright');
}

/** Width and height of a PNG, from its IHDR chunk. */
export function pngSize(file) {
  const b = readFileSync(file);
  if (b.readUInt32BE(0) !== 0x89504e47) throw new Error(`${file} is not a PNG`);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

export const pngFiles = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.png')).sort() : []);

/**
 * Capture names (research 01 §0): `<route>.png` is the first screen, `--<state>`
 * names a state, `--full` (or a state ending `-full`) is the whole page, `@390`
 * is a phone. The phone mark comes last: `studio--thread@390`.
 */
export const CAPTURE_NAME = /^(?<route>[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*)(?:--(?<state>[a-z0-9]+(?:-[a-z0-9]+)*))?(?<phone>@390)?$/;

export function parseCaptureName(id) {
  const m = CAPTURE_NAME.exec(id);
  if (!m) return null;
  const state = m.groups.state ?? null;
  return { route: m.groups.route, state, phone: Boolean(m.groups.phone), full: state !== null && /(^|-)full$/.test(state) };
}

const STEP_KINDS = ['click', 'scroll', 'eval', 'wait', 'waitFor'];

/** Problems with the capture manifest, as strings (empty when it is valid). */
export function manifestProblems(manifest, capturesDir = CAPTURES_DIR) {
  const out = [];
  const instances = Object.keys(manifest.instances ?? {});
  if (!instances.length) out.push('no instances');
  const ids = new Set();
  for (const [i, c] of (manifest.captures ?? []).entries()) {
    const at = `captures[${i}] ${c.id ?? '?'}`;
    if (ids.has(c.id)) out.push(`${at}: duplicate id`);
    ids.add(c.id);
    const name = parseCaptureName(c.id ?? '');
    if (!name) {
      out.push(`${at}: the id does not follow the capture naming rules`);
      continue;
    }
    if (c.file !== `${c.id}.png`) out.push(`${at}: file must be ${c.id}.png`);
    if (!instances.includes(c.instance)) out.push(`${at}: unknown instance ${c.instance}`);
    if (typeof c.route !== 'string' || !c.route.startsWith('/')) out.push(`${at}: route must start with /`);
    const [w, h] = c.viewport ?? [];
    if (name.phone ? w !== 390 || h !== 844 : w !== 1440 || h !== 900) out.push(`${at}: viewport must be ${name.phone ? '390 × 844' : '1440 × 900'}`);
    if (!['first', 'tall', 'full'].includes(c.page)) out.push(`${at}: page must be first, tall or full`);
    if (name.full && c.page === 'first') out.push(`${at}: a --full capture must be tall or full`);
    for (const s of c.steps ?? []) if (!STEP_KINDS.some((k) => k in s)) out.push(`${at}: unknown step ${JSON.stringify(s)}`);
  }
  const files = new Set(pngFiles(capturesDir));
  for (const c of manifest.captures ?? []) if (!files.has(c.file)) out.push(`${c.id}: no ${c.file} in ${capturesDir}`);
  for (const f of files) if (![...(manifest.captures ?? [])].some((c) => c.file === f)) out.push(`${f}: in ${capturesDir} but not in the manifest`);
  return out;
}

/** Problems with the GladOS region selectors against the manifest and the record annotations. */
export function regionsProblems(regions, manifest, annotations) {
  const out = [];
  const captureIds = new Set((manifest.captures ?? []).map((c) => c.id));
  for (const [screen, a] of Object.entries(annotations)) {
    const r = regions[screen];
    if (!r) {
      out.push(`${screen}: no entry in gladOS-regions.json`);
      continue;
    }
    for (const [cap, def] of Object.entries(r.captures ?? {})) {
      if (!captureIds.has(cap)) out.push(`${screen}: capture ${cap} is not in the manifest`);
      if (def.state && !(def.state in a.states)) out.push(`${screen}: capture ${cap} names unknown state ${def.state}`);
      for (const id of def.regions ?? []) if (!a.regions.some((g) => g.id === id)) out.push(`${screen}: capture ${cap} lists unknown region ${id}`);
    }
    for (const g of a.regions) {
      const sel = r.regions?.[g.id];
      if (sel === undefined) out.push(`${screen}: no GladOS selector for ${g.id}`);
      else if (!selectorList(sel).every((s) => typeof s === 'string' && s.trim())) out.push(`${screen}: bad selector for ${g.id}`);
    }
    for (const id of Object.keys(r.regions ?? {})) if (!a.regions.some((g) => g.id === id)) out.push(`${screen}: selector for unknown region ${id}`);
  }
  for (const screen of Object.keys(regions)) if (!annotations[screen]) out.push(`${screen}: selectors for a screen with no annotations`);
  return out;
}

/** A region's GladOS selector entry → { selectors, index }. */
export function selectorList(entry) {
  if (typeof entry === 'string') return [entry];
  if (Array.isArray(entry)) return entry;
  return Array.isArray(entry.sel) ? entry.sel : [entry.sel];
}
export const selectorIndex = (entry) => (typeof entry === 'object' && !Array.isArray(entry) ? entry.index ?? 0 : 0);

/** The record annotations (`records/<screen>.src.json`), by screen. */
export function loadAnnotations(dir = RECORDS_DIR) {
  const out = {};
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.src.json')).sort()) {
    const a = readJson(join(dir, f));
    out[a.screen] = a;
  }
  return out;
}
