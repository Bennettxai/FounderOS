#!/usr/bin/env node
// T-51 (SPEC run rule 2, CR45): the built web app carries no Paradev,
// Superset or Orca branding. The only allowed mentions are the import source
// labels, as whole string literals: "Paradev", "Orca", "Import from Paradev"
// and "Import from Orca". Superset is never allowed. Source maps are skipped
// (they hold comments, which carry the ported files' licence headers).
//
// Usage: node scripts/fos/terminals/branding-check.mjs [dir]   (default web/dist)

import fs from "node:fs";
import path from "node:path";

const NAME = /\b(Paradev|Superset|Orca)\b/g;
const ALLOWED = /^(["'`])(Import from )?(Paradev|Orca)\1$/;
// Descriptive data-source labels allowed by ruling CR77 (SPEC run rule 2:
// another product named as a plain-text label, never as our branding).
// Each is the exact sentence it may appear in.
export const LABELS = [
  // web/src/modules/usage/overview.tsx: the Usage overview names where burn data comes from.
  "Agent board, your Paradev sessions, plain terminals, and crons or headless runs.",
];

export function findBranding(text) {
  const hits = [];
  const allowedSpans = [];
  for (const label of LABELS) {
    for (let at = text.indexOf(label); at >= 0; at = text.indexOf(label, at + 1)) allowedSpans.push([at, at + label.length]);
  }
  for (const m of text.matchAll(NAME)) {
    const i = m.index;
    if (allowedSpans.some(([a, b]) => i >= a && i < b)) continue;
    // The literal around the name, if any: back to the opening quote and
    // forward to the matching closing one, on the same line.
    const before = text.slice(Math.max(0, i - 13), i);
    const q = before.match(/(["'`])(Import from )?$/);
    let ok = false;
    if (q && m[1] !== "Superset") {
      const lit = q[0] + m[1] + text[i + m[1].length];
      ok = ALLOWED.test(lit);
    }
    if (!ok) hits.push({ at: i, context: text.slice(Math.max(0, i - 40), i + m[1].length + 40).replace(/\s+/g, " ") });
  }
  return hits;
}

export function scan(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(js|mjs|cjs|html|css|json|txt|webmanifest)$/.test(e.name)) {
        for (const h of findBranding(fs.readFileSync(p, "utf8"))) out.push({ file: path.relative(dir, p), ...h });
      }
    }
  };
  walk(dir);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = path.resolve(process.argv[2] ?? path.join(path.dirname(new URL(import.meta.url).pathname), "../../../web/dist"));
  if (!fs.existsSync(dir)) {
    console.error(`branding-check: ${dir} doesn't exist; build the web app first`);
    process.exit(2);
  }
  const hits = scan(dir);
  for (const h of hits) console.log(`${h.file}: ...${h.context}...`);
  console.log(hits.length === 0 ? "branding-check: no Paradev, Superset or Orca branding" : `branding-check: ${hits.length} mention(s) outside the import labels`);
  process.exit(hits.length === 0 ? 0 : 1);
}
