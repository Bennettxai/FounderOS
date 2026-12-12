#!/usr/bin/env node
// seed-known.mjs (W03-21): writes known-failures.json from a run's results,
// listing only failures that a library request explains, each with the
// request and the BLOCKERS.md row it cites. Everything else is printed as
// unattributed: it must be fixed (or get its own request) before the gate.
//
//   node web/tests/visual/seed-known.mjs <results dir> [--write | --merge]
//
// --write replaces the file; --merge adds the run's attributed failures that
// aren't listed yet and keeps every entry already there (a new probe's first
// run, W03-26 to W03-29).
//
// The rules, from research 05's root causes (W03 §3):
//   frost-scope, motion, resize over budget,
//   scroll checkerboard over budget          -> L-W03-1 (frost on every face)
//   idle with 3 unread                       -> L-W03-2 (the bell's breathing dot)
//   frost-change while a scrim is open,
//   the overlay sheet's frost, raster, pixels -> L-W03-3 (the scrim lock)
//   clip by a glass-collapse panel           -> L-W03-4 (collapsibles clip for good)
//   bounce of a landmark the kit re-arrives  -> L-W03-5 (PageBody's arrival on remount)
//   the Ground Shift timer                   -> L-W03-6 (AppearanceProvider's timer)
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const STAGES = JSON.parse(readFileSync(path.join(here, 'budgets.json'), 'utf8')).stages;
const ROWS = {
  'L-W03-1': 'W03-01, W03-02 (L-W03-1)',
  'L-W03-2': 'W03-03 (L-W03-2)',
  'L-W03-3': 'W03-04 (L-W03-3)',
  'L-W03-4': 'W03-06 (L-W03-4)',
  'L-W03-5': 'W03-05 kit half (L-W03-5)',
  'L-W03-6': 'W03-07 timer half (L-W03-6)',
};

export function classify(f) {
  const d = f.data ?? {};
  switch (f.probe) {
    case 'frost-scope':
    case 'motion':
      return ['L-W03-1', 'frost on every card (research 05 §1.1)'];
    case 'scroll':
      return ['L-W03-1', 'checkerboarding at 7,500 px/s: research 05 saw 8 and 2 frames on the base build, 0 with frost off (§1.7)'];
    case 'resize':
      return f.trigger === '(resize)' ? ['L-W03-1', 'render passes from frosted cards on every resize frame (§1.1)'] : null;
    case 'idle':
      if (f.trigger === '(idle, 3 unread)') return ['L-W03-2', "the bell's infinite breathe in the frosted top bar (§1.2)"];
      // a named stage drifts by design (CR12); its damage spreads past the stage into the frosted cards around it
      if (STAGES[f.route]?.selector) return ['L-W03-1', 'the named stage drifts by design (CR12), and its damage spreads into the frosted cards beside it'];
      return null;
    case 'frost-change':
      return d.scrim ? ['L-W03-3', 'the scrim lock turns every face frost off and on (§1.4)'] : null;
    case 'overlay':
      return ['L-W03-3', 'the scrim lock (§1.4)'];
    case 'clip':
      return d.collapse ? ['L-W03-4', 'glass-collapse keeps overflow hidden once open (§2)'] : null;
    case 'mode':
      return /timer|differs|\(switch, timer\)/.test(f.trigger) ? ['L-W03-6', "apply() reads --dur-ground '.5s' as 0.5 ms and removes the shift after ~50 ms (§1.6)"] : null;
    default:
      return null;
  }
}

function main() {
  const dir = process.argv[2];
  if (!dir) {
    console.error('usage: seed-known.mjs <results dir> [--write]');
    process.exit(2);
  }
  const parts = readdirSync(path.join(dir, 'parts'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(path.join(dir, 'parts', f), 'utf8')));
  const entries = [];
  const other = [];
  for (const p of parts) {
    if (p.route.startsWith('selftest:') || p.probes.includes('pixels')) continue;
    for (const f of p.findings) {
      const c = classify(f);
      if (!c) {
        other.push(f);
        continue;
      }
      entries.push({ probe: f.probe, route: f.route, mode: f.mode, trigger: f.trigger, request: c[0], blocker: ROWS[c[0]], why: c[1] });
    }
  }
  const key = (e) => `${e.probe}|${e.route}|${e.mode}|${e.trigger}`;
  const uniq = [...new Map(entries.map((e) => [key(e), e])).values()].sort((a, b) => key(a).localeCompare(key(b)));
  const by = {};
  for (const e of uniq) by[e.request] = (by[e.request] ?? 0) + 1;
  console.log(`attributed: ${uniq.length}`, by);
  console.log(`unattributed: ${other.length}`);
  for (const f of other) console.log(`  ${key(f)}  ${f.detail}`);
  if (process.argv.includes('--merge')) {
    const file = path.join(here, 'known-failures.json');
    const cur = JSON.parse(readFileSync(file, 'utf8'));
    const have = new Set(cur.entries.map(key));
    const add = uniq.filter((e) => !have.has(key(e)));
    cur.entries = [...cur.entries, ...add];
    writeFileSync(file, JSON.stringify(cur, null, 1) + '\n');
    console.log(`merged ${add.length} new entries (${cur.entries.length} in all)`);
  } else if (process.argv.includes('--write')) {
    const out = {
      about: 'W03-21, the ratchet. Failures the gate tolerates because a library request explains them; each cites its request and BLOCKERS.md row. A failure not listed here fails the gate, and so does an entry that stopped failing (delete it). Seeded by seed-known.mjs from a full run; edit by hand after that.',
      entries: uniq,
    };
    writeFileSync(path.join(here, 'known-failures.json'), JSON.stringify(out, null, 1) + '\n');
    console.log(`wrote ${uniq.length} entries`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
