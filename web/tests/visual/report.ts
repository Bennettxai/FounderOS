/**
 * Results and the ratchet (W03-21). Every test writes its findings to
 * `test-results/visual/parts/`; the global teardown merges them into
 * `report.json`, which `scripts/fos/visual-repeat` diffs (W03-24).
 *
 * The ratchet: a finding listed in `known-failures.json` (probe, route, mode,
 * trigger, the library request it waits on and its BLOCKERS.md row) is
 * tolerated; any other finding fails the test, and so does a listed entry in
 * the test's scope that didn't fail this run (stale: delete it).
 *
 * CR33: an entry may carry `flaky: {failed, runs}` when it failed in at least
 * one and passed in at least one of three or more full runs at one commit on a
 * quiet machine. A flaky entry is never stale and never fails a run; each part
 * lists it with this run's result (`flaky`), and the teardown prints them on
 * their own line. It needs a library request like any entry, and it covers
 * only its own key: an unlisted flaky failure still fails.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestInfo } from '@playwright/test';

const here = path.dirname(fileURLToPath(import.meta.url));
export const WEB_DIR = path.resolve(here, '../..');
export const RESULTS_DIR = process.env.FOS_VISUAL_RESULTS ? path.resolve(process.env.FOS_VISUAL_RESULTS) : path.join(WEB_DIR, 'test-results/visual');
export const PARTS_DIR = path.join(RESULTS_DIR, 'parts');

export type Probe =
  | 'frost-scope'
  | 'frost-change'
  | 'bounce'
  | 'layout-shift'
  | 'pixels'
  | 'scroll'
  | 'idle'
  | 'clip'
  | 'fit'
  | 'resize'
  | 'mode'
  | 'motion'
  | 'overlay'
  /** W03-28: a keyboard stop with no focus indicator. */
  | 'focus'
  /** W03-28: Esc left a popup it should have closed open. */
  | 'escape'
  /** W03-29: frames dropped during a drag. */
  | 'drag';

export type Finding = {
  probe: Probe;
  /** The route pattern (routes.ts), or a self-test name. */
  route: string;
  /** The ground. */
  mode: string;
  /** A trigger key from the crawler, or a pass in parentheses: `(rest)`, `(scroll)`, `(idle, 3 unread)`. */
  trigger: string;
  detail: string;
  /** Measured values behind the verdict. */
  data?: unknown;
};

export type KnownFailure = {
  probe: Probe;
  route: string;
  mode: string;
  trigger: string;
  /** The library request it waits on: L-W03-1 to L-W03-6 (or another workstream's L-*). */
  request: string;
  /** The BLOCKERS.md row it cites: the text in its Item(s) column. */
  blocker: string;
  why?: string;
  /** A phone run's entry (W14-04): the CSS width it was seen at. */
  viewport?: number;
  /** CR33: failed in `failed` of `runs` full runs at one commit (load under 8); never stale, never failing. */
  flaky?: { failed: number; runs: number };
};

/** CR33's rule for an entry's `flaky` field; null when it holds (or the entry has none). */
export function flakyProblem(e: KnownFailure): string | null {
  if (e.flaky === undefined) return null;
  if (typeof e.request !== 'string' || !/^L-W\d{2}-\d+$/.test(e.request)) return 'a flaky entry needs a library request like any other entry (CR20, CR33)';
  const { failed, runs } = e.flaky ?? ({} as { failed?: number; runs?: number });
  if (!Number.isInteger(failed) || !Number.isInteger(runs)) return 'flaky needs whole numbers {failed, runs}';
  if ((runs as number) < 3) return `flaky needs three or more full runs, not ${runs}`;
  if ((failed as number) < 1 || (failed as number) >= (runs as number)) return `flaky needs at least one failed and one passed run, not ${failed} of ${runs}`;
  return null;
}

export const KNOWN_FAILURES_FILE = path.join(here, 'known-failures.json');

export function loadKnown(file = KNOWN_FAILURES_FILE): KnownFailure[] {
  const raw = JSON.parse(readFileSync(file, 'utf8')) as { entries: KnownFailure[] };
  // CR33: a flaky entry that breaks the rule (no library request, too few runs, never passed) is refused
  const refused = raw.entries.map((e) => [e, flakyProblem(e)] as const).filter(([, why]) => why);
  if (refused.length) throw new Error(`known-failures.json: refused flaky entr(ies):\n${refused.map(([e, why]) => `  ${keyOf(e)}: ${why}`).join('\n')}`);
  // W14-04: entries with a `viewport` are a phone run's (FOS_VISUAL_PHONE); a desktop run never sees them.
  // A phone run also tolerates the desktop entries, whose library causes are the same on a phone.
  const phone = Number(process.env.FOS_VISUAL_PHONE || 0);
  return raw.entries.filter((e) => e.viewport === undefined || e.viewport === phone);
}

export const keyOf = (f: Pick<Finding, 'probe' | 'route' | 'mode' | 'trigger'>) => `${f.probe}|${f.route}|${f.mode}|${f.trigger}`;

export type Scope = { probes: Probe[]; route: string; mode: string; triggers?: (t: string) => boolean };

/** A flaky entry in scope (CR33) and whether it failed this run. */
export type FlakyResult = { entry: KnownFailure; result: 'failed' | 'passed' };

export type RatchetResult = { unexpected: Finding[]; known: Finding[]; stale: KnownFailure[]; flaky: FlakyResult[] };

export function ratchet(findings: Finding[], scope: Scope, known: KnownFailure[] = loadKnown()): RatchetResult {
  const inScope = known.filter((k) => scope.probes.includes(k.probe) && k.route === scope.route && k.mode === scope.mode && (!scope.triggers || scope.triggers(k.trigger)));
  const listed = new Set(inScope.map(keyOf));
  const failed = new Set(findings.map(keyOf));
  return {
    unexpected: findings.filter((f) => !listed.has(keyOf(f))),
    known: findings.filter((f) => listed.has(keyOf(f))),
    // The entries describe the desktop layout (1400 px); at a phone width (W14-04, FOS_VISUAL_PHONE) one that
    // doesn't fail there isn't stale, so only unexpected findings fail a phone run.
    // CR33: a flaky entry is never stale; it is reported with this run's result instead
    stale: process.env.FOS_VISUAL_PHONE ? [] : inScope.filter((k) => !k.flaky && !failed.has(keyOf(k))),
    flaky: inScope.filter((k) => k.flaky).map((entry) => ({ entry, result: failed.has(keyOf(entry)) ? 'failed' : 'passed' })),
  };
}

/** A part's flaky rows (CR33): the entry's key, this run's result, and the runs it was listed with. */
export type FlakyRow = { key: string; result: 'failed' | 'passed'; failed: number; runs: number };
export const flakyOf = (r: Pick<RatchetResult, 'flaky'>): FlakyRow[] =>
  r.flaky.map(({ entry, result }) => ({ key: keyOf(entry), result, failed: entry.flaky?.failed ?? 0, runs: entry.flaky?.runs ?? 0 }));
/** The report line for one flaky row. */
export const flakyLine = (f: FlakyRow) => `${f.key}: ${f.result} this run (listed flaky, failed ${f.failed} of ${f.runs} at listing)`;

/** The message a ratchet failure prints: what failed that isn't listed, and what's listed that passed. */
export function ratchetMessage(r: RatchetResult): string {
  const lines: string[] = [];
  if (r.unexpected.length) {
    lines.push(`${r.unexpected.length} failure(s) not in known-failures.json:`);
    for (const f of r.unexpected) lines.push(`  ${keyOf(f)}  ${f.detail}`);
  }
  if (r.stale.length) {
    lines.push(`${r.stale.length} known-failures.json entr(ies) that no longer fail (delete them):`);
    for (const k of r.stale) lines.push(`  ${keyOf(k)}  (${k.request})`);
  }
  return lines.join('\n');
}

export type Part = {
  test: string;
  project: string;
  route: string;
  mode: string;
  probes: Probe[];
  findings: Finding[];
  known: string[];
  stale: string[];
  /** CR33: the flaky entries in this test's scope, each with this run's result. */
  flaky?: FlakyRow[];
  coverage?: { enumerated: number; exercised: number; skipped: { key: string; reason: string }[] };
  measures?: Record<string, unknown>;
  notes?: string[];
  ms: number;
};

export function writePart(info: TestInfo, part: Omit<Part, 'test' | 'project' | 'ms'>, startedAt: number) {
  mkdirSync(PARTS_DIR, { recursive: true });
  const full: Part = { test: info.titlePath.slice(1).join(' > '), project: info.project.name, ms: Date.now() - startedAt, ...part };
  const name = info.titlePath.slice(1).join('__').replace(/[^a-z0-9._-]+/gi, '_').slice(0, 180);
  writeFileSync(path.join(PARTS_DIR, `${name}.json`), JSON.stringify(full, null, 1));
}

export function readParts(dir = PARTS_DIR): Part[] {
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  return files.map((f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as Part).sort((a, b) => a.test.localeCompare(b.test));
}

/** A JSON side file in the results folder (motion.json, packaged.json). */
export function writeResult(name: string, data: unknown) {
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(path.join(RESULTS_DIR, name), JSON.stringify(data, null, 1));
}

export function readResult<T>(name: string): T | null {
  try {
    return JSON.parse(readFileSync(path.join(RESULTS_DIR, name), 'utf8')) as T;
  } catch {
    return null;
  }
}
