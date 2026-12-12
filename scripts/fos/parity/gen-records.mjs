#!/usr/bin/env node
// W16-02, W16-10, W16-14: records from measures (spec/v2/workstreams/W16-parity.md §3.7).
//
//   node scripts/fos/parity/gen-records.mjs           write the records, the specs and the schema
//   node scripts/fos/parity/gen-records.mjs --check   exit 1 when any of them differs from what it would write
//
// Each record is `records/<screen>.src.json` (the annotations: region ids, order,
// kinds, states, owner, phase, status, overrides; typed by hand and reviewed)
// merged with `research/v2/layout-measures/gladOS/<screen>.json` (GladOS's DOM
// boxes, machine-written). Sizes an annotation asks for (`measure: ["w", "h"]`),
// row gaps marked "measure", the content width and the gladOS drawing hints all come
// from the measures; nothing numeric is typed by hand. Records are never edited by
// hand: change the annotations or re-measure, then run this.
//
// Kept screens (W09-09, W16 §3.6) take the same path from `records/kept/<screen>.src.json`
// and `research/v2/layout-measures/founderos-2.0/<screen>.json` (the 2.0 build at its tag,
// capture-founderos-2.0.mjs) into `records/kept/<screen>.json`. Their specs are the
// screens' own (they measure with the kept selectors), so no spec is generated for them.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KEPT_MEASURES_DIR, KEPT_RECORDS_DIR, KEPT_REGIONS_FILE, LAYOUT_DIR, MEASURES_DIR, RECORDS_DIR, REGIONS_FILE, ROOT, harness, loadAnnotations, readJson } from './lib.mjs';

const round = (n) => Math.round(n);

/** One line, with a space after each colon and comma. */
function inline(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(inline).join(', ')}]`;
  return `{${Object.keys(value).map((k) => `${JSON.stringify(k)}: ${inline(value[k])}`).join(', ')}}`;
}

/** A JSON layout that keeps small objects and arrays on one line. */
export function formatJson(value, indent = 0) {
  const pad = (n) => '  '.repeat(n);
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const flat = inline(value);
  if (indent > 0 && flat.length <= 120) return flat;
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    return `[\n${value.map((v) => pad(indent + 1) + formatJson(v, indent + 1)).join(',\n')}\n${pad(indent)}]`;
  }
  const keys = Object.keys(value);
  if (!keys.length) return '{}';
  return `{\n${keys.map((k) => `${pad(indent + 1)}${JSON.stringify(k)}: ${formatJson(value[k], indent + 1)}`).join(',\n')}\n${pad(indent)}}`;
}

const present = (r) => r && r.count >= 1 && r.visible && r.box;

/**
 * One record from its annotation and its measure file. `captureOrder` is the
 * order gladOS-regions.json lists the screen's captures in: the first capture
 * of the first state is the primary one (content width), and each region's
 * numbers come from the first capture that shows it.
 */
export function generateRecord({ annotation: a, measure, captureOrder, measuresPath, tolerance }) {
  const caps = captureOrder.filter((id) => measure.captures[id]).map((id) => ({ id, ...measure.captures[id] }));
  const wide = caps.filter((c) => c.at !== 390);
  const firstState = Object.keys(a.states)[0];
  const primary = wide.find((c) => c.state === firstState) ?? wide[0];
  if (!primary) throw new Error(`${a.screen}: the measure file has no 1440 capture`);

  const regions = a.regions.map((src) => {
    const { measure: want = [], ...g } = src;
    const from = wide.find((c) => c.regions.includes(g.id) && present(c.measurement.regions[g.id]));
    if (!from) {
      if (want.length) throw new Error(`${a.screen}: ${g.id} asks for ${want.join(', ')} but no capture shows it`);
      return g;
    }
    const box = from.measurement.regions[g.id].box;
    const content = from.measurement.content;
    const out = { ...g };
    if (want.includes('w')) out.w = round(box.w);
    if (want.includes('h')) out.h = round(box.h);
    out.gladOS = [round(box.x - content.x), round(box.y - content.y), round(box.w), round(box.h)];
    return out;
  });

  const gaps = {};
  for (const [row, v] of Object.entries(a.gaps ?? {})) {
    if (typeof v === 'number') {
      gaps[row] = v;
      continue;
    }
    const ids = a.regions.filter((g) => g.row === row).map((g) => g.id);
    const cap = wide.find((c) => ids.every((id) => c.regions.includes(id) && present(c.measurement.regions[id])));
    if (!cap) throw new Error(`${a.screen}: no capture shows every region of row ${row} to measure its gap`);
    const boxes = ids.map((id) => cap.measurement.regions[id].box);
    const between = boxes.slice(1).map((b, i) => b.x - (boxes[i].x + boxes[i].w));
    gaps[row] = round(between.reduce((s, x) => s + x, 0) / between.length);
  }

  const record = {
    $schema: './records.schema.json',
    screen: a.screen,
    owner: a.owner,
    route: a.route,
    phase: a.phase,
    status: a.status ?? 'pending',
    source: measure.founderos_tag
      ? { founderos_tag: measure.founderos_tag, founderos_sha: measure.founderos_sha.slice(0, 9), measured: measure.measured, captures: a.captures, measures: measuresPath }
      : { glados_sha: measure.glados_sha.slice(0, 9), measured: measure.measured, captures: a.captures, measures: measuresPath },
    viewport: { w: primary.measurement.viewport.w, h: primary.measurement.viewport.h },
    content: { w: round(primary.measurement.content.w) },
    states: a.states,
    regions,
    order: a.order,
    children_order: a.children_order ?? {},
    gaps,
    ...(a.row_align ? { row_align: a.row_align } : {}),
    scroll: a.scroll,
    tolerance: { ...tolerance, ...(a.tolerance ?? {}) },
    overrides: a.overrides ?? [],
    at390: a.at390 ?? null,
    ...(a.note ? { note: a.note } : {}),
  };
  return record;
}

export function specSource(screen) {
  return `// Generated by scripts/fos/parity/gen-records.mjs from records/${screen}.json. Do not edit:
// change records/${screen}.src.json or its measures, then run gen-records.mjs.
import { layoutSpec } from './harness/spec.ts';

layoutSpec('${screen}');
`;
}

/** Every file gen-records writes, path → content. */
export async function generate({
  annotationsDir = RECORDS_DIR,
  measuresDir = MEASURES_DIR,
  regionsFile = REGIONS_FILE,
  outDir = RECORDS_DIR,
  specDir = LAYOUT_DIR,
  kept = { annotationsDir: KEPT_RECORDS_DIR, measuresDir: KEPT_MEASURES_DIR, regionsFile: KEPT_REGIONS_FILE, outDir: KEPT_RECORDS_DIR },
} = {}) {
  const { DEFAULT_TOLERANCE, parseRecord, recordJsonSchema } = await harness();
  const files = {};
  const pass = ({ annotationsDir, measuresDir, regionsFile, outDir, specDir, rerun }) => {
    const regions = readJson(regionsFile);
    for (const [screen, a] of Object.entries(existsSync(annotationsDir) ? loadAnnotations(annotationsDir) : {})) {
      const mfile = join(measuresDir, `${screen}.json`);
      if (!existsSync(mfile)) throw new Error(`${screen}: no measures at ${relative(ROOT, mfile)}; run ${rerun}`);
      const record = generateRecord({
        annotation: a,
        measure: readJson(mfile),
        captureOrder: Object.keys(regions[screen]?.captures ?? {}),
        measuresPath: relative(ROOT, mfile),
        tolerance: DEFAULT_TOLERANCE,
      });
      // Kept records sit one folder down from the schema.
      if (outDir !== RECORDS_DIR && relative(RECORDS_DIR, outDir) && !relative(RECORDS_DIR, outDir).startsWith('..')) record.$schema = '../records.schema.json';
      parseRecord(record, `${screen} (generated)`);
      files[join(outDir, `${screen}.json`)] = formatJson(record) + '\n';
      if (specDir) files[join(specDir, `${screen}.spec.ts`)] = specSource(screen);
    }
  };
  pass({ annotationsDir, measuresDir, regionsFile, outDir, specDir, rerun: 'scripts/fos/parity/capture-gladOS.mjs' });
  if (kept) pass({ ...kept, specDir: null, rerun: 'scripts/fos/parity/capture-founderos-2.0.mjs' });
  files[join(outDir, 'records.schema.json')] = JSON.stringify(recordJsonSchema(), null, 2) + '\n';
  return files;
}

/** Files that differ from what gen-records would write (relative paths). */
export async function diffRecords(opts) {
  const files = await generate(opts);
  return Object.entries(files)
    .filter(([path, content]) => !existsSync(path) || readFileSync(path, 'utf8') !== content)
    .map(([path]) => relative(ROOT, path));
}

async function main(argv) {
  if (argv.includes('--check')) {
    const diff = await diffRecords();
    if (diff.length) {
      console.error(`gen-records --check: ${diff.length} file(s) differ from their annotations and measures:\n  ${diff.join('\n  ')}`);
      return 1;
    }
    console.log('gen-records --check: records, specs and schema match the annotations and measures');
    return 0;
  }
  const files = await generate();
  for (const [path, content] of Object.entries(files)) writeFileSync(path, content);
  console.log(`gen-records: wrote ${Object.keys(files).length} files`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`gen-records: ${e.message}`);
      process.exit(2);
    },
  );
}
