import { execSync } from 'node:child_process';
import { flakyLine, readParts, writeResult, WEB_DIR } from './report';
import { FRAME_EVERYWHERE, FRAME_REPRESENTATIVES } from './routes';

/**
 * Merges every test's part into report.json (W03-24's input) and prints the
 * counts the gate's BUILD-LOG.md row records (W03-25): routes, triggers,
 * failures and known failures.
 */
export default function globalTeardown() {
  const parts = readParts();
  if (!parts.length) return;
  let commit = '';
  try {
    commit = execSync('git rev-parse --short HEAD', { cwd: WEB_DIR }).toString().trim();
  } catch {
    /* not a checkout */
  }
  const routes = new Set(parts.filter((p) => p.route.startsWith('/')).map((p) => p.route));
  const triggers = parts.reduce((n, p) => n + (p.coverage?.enumerated ?? 0), 0);
  const exercised = parts.reduce((n, p) => n + (p.coverage?.exercised ?? 0), 0);
  // the pixel probe reports only in P1 (W03-14): its flags are counted apart
  const gated = parts.filter((p) => !p.probes.includes('pixels'));
  const failures = gated.reduce((n, p) => n + p.findings.length - p.known.length, 0);
  const pixelFlags = parts.filter((p) => p.probes.includes('pixels')).reduce((n, p) => n + p.findings.length, 0);
  const known = parts.reduce((n, p) => n + p.known.length, 0);
  const stale = parts.reduce((n, p) => n + p.stale.length, 0);
  // CR33: flaky entries never fail and are never stale, so they get their own line with this run's result
  const flaky = parts.flatMap((p) => p.flaky ?? []).sort((a, b) => a.key.localeCompare(b.key));
  const flakyFailed = flaky.filter((f) => f.result === 'failed').length;
  // CR30: which route probed each module's shared frame (the top bar, sidebar and dock)
  const frame = FRAME_EVERYWHERE ? 'every route (FOS_VISUAL_FRAME_EVERYWHERE=1)' : FRAME_REPRESENTATIVES;
  const summary = { commit, at: new Date().toISOString(), frameProbedOn: frame, tests: parts.length, routes: routes.size, triggers, exercised, failures, known, stale, flaky: flaky.length, flakyFailed, pixelFlags, ms: parts.reduce((n, p) => n + p.ms, 0) };
  writeResult('report.json', { summary, parts });
  console.log(`visual harness: ${parts.length} tests, ${routes.size} routes, ${triggers} triggers (${exercised} exercised), ${failures} unlisted failures, ${known} known failures, ${stale} stale entries, ${pixelFlags} pixel flags (report only)`);
  if (flaky.length) {
    console.log(`visual harness: ${flaky.length} flaky entries (CR33, never stale, never failing), ${flakyFailed} failed this run`);
    for (const f of flaky) console.log(`visual harness: flaky ${flakyLine(f)}`);
  }
}
