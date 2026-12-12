/**
 * The pixel probe on every route, in both modes (W03-14): each non-modal
 * overlay opened with no layout change, under a CDP screencast with
 * animations at 0.25 speed. More than 0.2 % of the considered pixels leaving
 * by more than 48 levels and coming back is a flag.
 *
 * Report-only in P1 (W03-14, Q-W03-4): flags are written to report.json with
 * the evidence (every 4th frame and the flagged-pixel mask), and the test
 * passes. It gates from the first gate after two consecutive full runs show
 * no unexplained flag. The self-test proves the threshold from both sides.
 * Triggers come classified from the DOM project's run of the same route and
 * mode; without one (a partial run) the triggers are classified here.
 */
import { test } from '@playwright/test';
import { MODES } from './harness';
import { PIXEL_FAIL } from './probes/pixels';
import { classesFromDomRun, classifyTriggers, pixelCandidates, pixelRun, saveEvidence } from './probes/run';
import { writePart, type Finding } from './report';
import { PROBED_ROUTES } from './routes';

for (const route of PROBED_ROUTES) {
  for (const mode of MODES) {
    test(`${route.pattern} · ${mode} · pixels (report only)`, async ({ page, browser }, info) => {
      const t0 = Date.now();
      const classes = classesFromDomRun(route, mode) ?? (await classifyTriggers(browser, page, route, { ground: mode }));
      const candidates = pixelCandidates(classes);
      const findings: Finding[] = [];
      const scores: { key: string; score: number; considered: number; frames: number }[] = [];
      for (const c of candidates) {
        const r = await pixelRun(browser, route, { ground: mode }, c.key);
        scores.push({ key: c.key, score: Math.round(r.score.score * 1e5) / 1e3, considered: r.score.considered, frames: r.score.frames });
        if (r.score.score > PIXEL_FAIL) {
          findings.push({ probe: 'pixels', route: route.pattern, mode, trigger: c.key, detail: `${(r.score.score * 100).toFixed(3)} % of the page left and came back`, data: scores.at(-1) });
          saveEvidence(`${route.pattern}-${mode}-${c.key}`, r);
        }
      }
      info.annotations.push({ type: 'pixels', description: `${candidates.length} non-modal overlays scored, ${findings.length} flagged (report only)` });
      writePart(info, { route: route.pattern, mode, probes: ['pixels'], findings, known: [], stale: [], measures: { scores, candidates: candidates.length }, notes: ['report only in P1'] }, t0);
    });
  }
}
