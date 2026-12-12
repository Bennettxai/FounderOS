#!/usr/bin/env node
// W16-15: the screenshot pairs Brody approves (spec/v2/workstreams/W16-parity.md §3.8).
//
//   node scripts/fos/parity/pairs.mjs [--only screen,screen] [--dir DIR]
//       For every record state with a FounderOS capture (<name>.founderos.png, from
//       capture-founderos.mjs): copy the GladOS capture beside it as <name>.gladOS.png,
//       compose <name>.pair.png side by side with a label strip (GladOS sha and date |
//       FounderOS commit and date) in headless Chromium, and rewrite INDEX.md.
//   node scripts/fos/parity/pairs.mjs --report
//       List enforced records without a current pair. A warning in the gate, never a failure.
//
// Names: <screen>[@390][--<state>] (the record's first state has no suffix).
//
// Kept screens (records/kept, W09-09) pair with their 2.0 baseline instead of GladOS:
// research/v2/captures/founderos-2.0/<capture> is copied as <name>.founderos-2.0.png,
// and the label names the 2.0 tag and commit.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAPTURES_DIR, KEPT_CAPTURES_DIR, KEPT_RECORDS_DIR, PARITY_DIR, RECORDS_DIR, ROOT, harness, playwright, pngSize } from './lib.mjs';

const git = (...args) => {
  try {
    return execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Every pairable record state: name, record, state, width, the GladOS capture it pairs with. */
export async function pairEntries(records) {
  const { pairName, stateDef, stateNames } = await harness();
  const out = [];
  for (const r of records) {
    for (const state of stateNames(r)) {
      const capture = stateDef(r, state).capture;
      if (capture) out.push({ name: pairName(r, state, 1440), record: r, state, at: 1440, capture });
    }
    for (const state of r.at390?.states ?? []) {
      const capture = r.at390.captures?.[state];
      if (capture) out.push({ name: pairName(r, state, 390), record: r, state, at: 390, capture });
    }
  }
  return out;
}

/** What a record's pairs compare against: GladOS, or for a kept screen the 2.0 build. */
export function baselineOf(record, capturesDir = CAPTURES_DIR) {
  if (record.source.founderos_tag) {
    return { kind: 'founderos-2.0', dir: KEPT_CAPTURES_DIR, recordsDir: KEPT_RECORDS_DIR, label: `FounderOS 2.0 ${record.source.founderos_tag} ${record.source.founderos_sha}` };
  }
  return { kind: 'gladOS', dir: capturesDir, recordsDir: RECORDS_DIR, label: `GladOS ${record.source.glados_sha}` };
}

/** Brody's verdicts: `| screen | state | pair date | approved | notes |` rows of APPROVALS.md. */
export function readApprovals(dir) {
  const file = join(dir, 'APPROVALS.md');
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length < 6 || !/^[a-z][a-z0-9-]*$/.test(cells[1] ?? '')) continue;
    out[`${cells[1]} ${cells[2]}`] = { date: cells[3], approved: cells[4], notes: cells[5] };
  }
  return out;
}

function pairHtml(left, right) {
  const fig = (img, label) =>
    `<figure><figcaption>${label}</figcaption><img src="data:image/png;base64,${readFileSync(img.file).toString('base64')}" width="${img.w}" height="${img.h}"></figure>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html, body { margin: 0; background: #0b0c0e; color: #d9dadf; font: 15px/1.3 -apple-system, system-ui, sans-serif; }
    .row { display: flex; gap: 24px; padding: 20px; align-items: flex-start; }
    figure { margin: 0; }
    figcaption { padding: 0 0 10px; letter-spacing: 0.01em; }
    img { display: block; outline: 1px solid #2a2b30; }
  </style></head><body><div class="row">${fig(left, left.label)}${fig(right, right.label)}</div></body></html>`;
}

/** Compose one pair PNG; returns its size. */
export async function composePair({ gladOS, founderos, out, browser }) {
  const g = { file: gladOS.file, label: gladOS.label, ...pngSize(gladOS.file) };
  const f = { file: founderos.file, label: founderos.label, ...pngSize(founderos.file) };
  const page = await browser.newPage({ viewport: { width: g.w + f.w + 64, height: Math.max(g.h, f.h) + 80 }, deviceScaleFactor: 1 });
  await page.setContent(pairHtml(g, f));
  await page.screenshot({ path: out, fullPage: true });
  await page.close();
  return pngSize(out);
}

/** Make the pairs and INDEX.md. */
export async function makePairs({ records, dir = PARITY_DIR, capturesDir = CAPTURES_DIR, only = null, commit = git('rev-parse', '--short', 'HEAD') } = {}) {
  mkdirSync(dir, { recursive: true });
  const entries = (await pairEntries(records)).filter((e) => !only || only.includes(e.record.screen));
  const made = [];
  const ready = entries.filter((e) => existsSync(join(dir, `${e.name}.founderos.png`)));
  if (ready.length) {
    const { chromium } = await playwright();
    const browser = await chromium.launch({ headless: true });
    try {
      for (const e of ready) {
        const base = baselineOf(e.record, capturesDir);
        const src = join(base.dir, e.capture);
        if (!existsSync(src)) throw new Error(`${e.name}: no ${base.kind} capture ${e.capture}`);
        const gladOS = join(dir, `${e.name}.${base.kind}.png`);
        copyFileSync(src, gladOS);
        const founderos = join(dir, `${e.name}.founderos.png`);
        const capturedOn = git('log', '-1', '--format=%cs', '--', src) || day(statSync(src).mtimeMs);
        const size = await composePair({
          gladOS: { file: gladOS, label: `${base.label} · ${capturedOn} · ${e.capture}` },
          founderos: { file: founderos, label: `FounderOS ${commit || 'working tree'} · ${day(statSync(founderos).mtimeMs)} · ${e.name}.founderos.png` },
          out: join(dir, `${e.name}.pair.png`),
          browser,
        });
        made.push({ name: e.name, ...size });
      }
    } finally {
      await browser.close();
    }
  }
  writeFileSync(join(dir, 'INDEX.md'), indexMarkdown(await pairEntries(records), dir));
  return made;
}

export function indexMarkdown(entries, dir) {
  const approvals = readApprovals(dir);
  const rows = entries.map((e) => {
    const has = (suffix) => existsSync(join(dir, `${e.name}.${suffix}.png`));
    const a = approvals[`${e.record.screen} ${e.state}${e.at === 390 ? '@390' : ''}`];
    const pair = has('pair') ? `[${e.name}.pair.png](${e.name}.pair.png)` : 'not yet';
    const base = e.record.source.founderos_tag ? `2.0 ${e.record.source.founderos_tag} ` : '';
    return `| \`${e.record.screen}\` | ${e.state}${e.at === 390 ? ' @390' : ''} | ${e.record.owner}, ${e.record.phase} | ${e.record.status} | ${base}\`${e.capture}\` | ${has('founderos') ? 'yes' : 'no'} | ${pair} | ${a ? `${a.approved}${a.date ? ` (${a.date})` : ''}` : 'not reviewed'} |`;
  });
  return `# Parity pairs

Generated by \`scripts/fos/parity/pairs.mjs\` (W16 §3.8). Each row is a record state: the GladOS capture it is measured against (for a kept screen, W09-09, the FounderOS 2.0 capture, marked with its tag), FounderOS's capture of the same state (\`capture-founderos.mjs\`), and the side-by-side pair Brody approves in [APPROVALS.md](APPROVALS.md). The pair is evidence, not a gate: the layout test is the gate.

| Screen | State | Owner | Record | GladOS capture | FounderOS capture | Pair | Approval |
|---|---|---|---|---|---|---|---|
${rows.join('\n')}
`;
}

/** Enforced records without a current pair (a FounderOS capture newer than the record). */
export async function missingPairs({ records, dir = PARITY_DIR }) {
  const out = [];
  for (const e of await pairEntries(records)) {
    if (e.record.status !== 'enforced') continue;
    const pair = join(dir, `${e.name}.pair.png`);
    const recordTime = Number(git('log', '-1', '--format=%ct', '--', join(baselineOf(e.record).recordsDir, `${e.record.screen}.json`)) || 0) * 1000;
    if (!existsSync(pair)) out.push(`${e.name}: no pair`);
    else if (statSync(join(dir, `${e.name}.founderos.png`)).mtimeMs < recordTime) out.push(`${e.name}: the pair is older than the record`);
  }
  return out;
}

async function main(argv) {
  const { loadRecords } = await harness();
  const records = [...loadRecords(), ...(existsSync(KEPT_RECORDS_DIR) ? loadRecords(KEPT_RECORDS_DIR) : [])];
  const o = argv.indexOf('--only');
  const only = o >= 0 ? argv[o + 1].split(',') : null;
  const d = argv.indexOf('--dir');
  const dir = d >= 0 ? resolve(argv[d + 1]) : PARITY_DIR;
  if (argv.includes('--report')) {
    const missing = await missingPairs({ records, dir });
    const enforced = records.filter((r) => r.status === 'enforced').length;
    for (const m of missing) console.log(`WARN  parity pair: ${m}`);
    console.log(`pairs --report: ${enforced} enforced record(s); ${missing.length} missing or stale pair(s) (a warning, not a gate)`);
    return 0;
  }
  const made = await makePairs({ records, only, dir });
  for (const m of made) console.log(`pair  ${relative(ROOT, join(dir, `${m.name}.pair.png`))} (${m.w} × ${m.h})`);
  console.log(`pairs: ${made.length} pair(s); INDEX.md written`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`pairs: ${e.message}`);
      process.exit(2);
    },
  );
}
