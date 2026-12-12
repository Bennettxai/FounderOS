#!/usr/bin/env node
// glsl-colour (spec/v3/workstreams/B-brain.md B-01): the no-raw-colour rule
// for shader source. A colour in GLSL is a vec3 or vec4 built from number
// literals, which scripts/fos/no-raw-colour can't see. In web/src/instrument
// and web/src/creatures every colour reaches a shader as a uniform or an
// attribute resolved from a token, so a vec3(...) or vec4(...) whose
// arguments are all number literals is a raw colour. vec3(0.0) and vec4(0.0)
// (zero, nothing drawn) are allowed; geometry constants use vec2 or floats.
//
// Usage: node scripts/fos/instrument/glsl-colour.mjs [paths...]
//        (default: web/src/instrument and web/src/creatures)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WEB, findAll, rel, walk } from '../_scan.mjs';

const NUM = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?`;
export const RAW_GLSL = new RegExp(String.raw`\bvec[34]\s*\(\s*${NUM}(?:\s*,\s*${NUM})*\s*\)`, 'g');
const ZERO = /^vec[34]\s*\(\s*[-+]?0*\.?0*\s*\)$/;
const TESTS = /\.test\.tsx?$/;

export const DEFAULT_ROOTS = [join(WEB, 'src', 'instrument'), join(WEB, 'src', 'creatures')];

/** Raw GLSL colours in a source text: [{ line, col, match }]. */
export function scanText(text) {
  return findAll(text, RAW_GLSL).filter((h) => !ZERO.test(h.match));
}

/** Raw GLSL colours under the roots: [{ file, line, col, match }]. */
export function scan(roots = DEFAULT_ROOTS) {
  const out = [];
  for (const f of walk(roots).filter((p) => /\.(?:[cm]?[jt]sx?|glsl|vert|frag)$/.test(p) && !TESTS.test(p))) {
    for (const h of scanText(readFileSync(f, 'utf8'))) out.push({ file: f, ...h });
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const hits = scan(args.length ? args : DEFAULT_ROOTS);
  for (const h of hits) console.error(`${rel(h.file)}:${h.line}:${h.col}  raw GLSL colour ${JSON.stringify(h.match)}: pass it as a uniform resolved from an --in-* token`);
  if (hits.length) {
    console.error(`glsl-colour: ${hits.length} raw colour${hits.length === 1 ? '' : 's'} found`);
    process.exit(1);
  }
  console.log('glsl-colour: ok');
}
