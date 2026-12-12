/**
 * Every trigger on every route, in both modes (W03-10 to W03-13, W03-16).
 * For each trigger the crawler finds: a fresh load (a new context, so no
 * state leaks), arm the DOM probes, click, wait 1.4 s, read:
 * - frost change (W03-11): any widget outside the popup changed its computed
 *   backdrop-filter, scored on overlay triggers;
 * - bounce (W03-12): a landmark went more than 4 px away and came back
 *   within 1 px, on every trigger (a click that moves to another module is an
 *   arrival, so landmarks in `main` aren't scored then);
 * - layout shift (W03-13): more than 0.01 on an overlay trigger;
 * - clip (W03-16): a widget newly cut after the click.
 * The four probes share one click per trigger, so they are one test per
 * route and mode; each finding names its probe.
 */
import { expect, test } from '@playwright/test';
import { enumerateTriggers } from './crawl';
import { MODES, freshPage, moduleOf, open, runTrigger } from './harness';
import type { TriggerClass } from './probes/run';
import { flakyOf, ratchet, ratchetMessage, writePart, type Finding } from './report';
import { PROBED_ROUTES, frameRepresentative, frameSkipReason, probesFrameHere } from './routes';

const PROBES = ['frost-change', 'bounce', 'layout-shift', 'clip'] as const;

for (const route of PROBED_ROUTES) {
  for (const mode of MODES) {
    test(`${route.pattern} · ${mode} · triggers: frost change, bounce, layout shift, clip`, async ({ page, browser }, info) => {
      const t0 = Date.now();
      await open(page, route, { ground: mode });
      const triggers = await enumerateTriggers(page);
      await page.close();
      // W03-08: no select trigger shows a raw `__` value on any route.
      expect(
        triggers.filter((t) => t.role === 'combobox' && t.name.includes('__')).map((t) => t.key),
        'select triggers showing a raw value',
      ).toEqual([]);

      const findings: Finding[] = [];
      const skipped: { key: string; reason: string }[] = [];
      const exercised: string[] = [];
      const classes: TriggerClass[] = [];
      const at = (trigger: string) => ({ route: route.pattern, mode, trigger });

      for (const t of triggers) {
        if (t.skip) {
          skipped.push({ key: t.key, reason: t.skip });
          continue;
        }
        // CR30: the top bar, sidebar and dock are probed once per module, on its representative route
        if (!probesFrameHere(route.pattern, t.landmark)) {
          skipped.push({ key: t.key, reason: frameSkipReason(route.pattern) });
          continue;
        }
        const fresh = await freshPage(browser, route, { ground: mode });
        try {
          const r = await runTrigger(fresh.page, route, t);
          if (!r.found || !r.probes || !r.clicked) {
            skipped.push({ key: t.key, reason: !r.found ? 'not found after a fresh load' : (r.error ?? 'not clicked') });
            continue;
          }
          exercised.push(t.key);
          const p = r.probes;
          const overlay = p.newPopups.length > 0;
          const crossModule = moduleOf(p.pathAfter) !== moduleOf(p.pathBefore);
          classes.push({ key: t.key, overlay, modal: p.modal, shift: p.shift, crossModule, pathAfter: p.pathAfter, popups: p.newPopups.map((x) => x.desc), clicked: r.clicked });
          if (overlay && p.frostChanged.length) {
            findings.push({
              probe: 'frost-change',
              ...at(t.key),
              detail: `${p.frostChanged.length} widget(s) outside the popup changed frost${p.modal ? ' while a scrim was open' : ''}`,
              data: { count: p.frostChanged.length, scrim: p.modal, examples: p.frostChanged.slice(0, 6) },
            });
          }
          const bounces = p.bounced.filter((b) => !(crossModule && b.inMain));
          if (bounces.length) {
            findings.push({
              probe: 'bounce',
              ...at(t.key),
              detail: bounces.map((b) => `${b.landmark} went ${b.excursion}px and came back (net ${b.net}px)`).join('; '),
              data: { bounces, samples: p.samples, polled: p.polled },
            });
          }
          // A toast is a fixed notice; a trigger whose only popup is a toast is an in-flow action (W03-13 scores overlays).
          const realOverlay = p.newPopups.some((x) => !/data-slot=toast/.test(x.desc));
          if (realOverlay && p.shift > 0.01) findings.push({ probe: 'layout-shift', ...at(t.key), detail: `layout shift ${p.shift} on an overlay: ${p.shiftSources.slice(0, 2).join('; ')}`, data: { shift: p.shift, sources: p.shiftSources } });
          if (p.newClips.length) {
            findings.push({
              probe: 'clip',
              ...at(t.key),
              detail: `${p.newClips.length} widget(s) newly cut: ${p.newClips
                .slice(0, 3)
                .map((c) => `${c.widget} (${c.kind} ${c.side} ${c.cut}px by ${c.ancestor})`)
                .join('; ')}`,
              data: { clips: p.newClips.slice(0, 20), collapse: p.newClips.every((c) => c.collapse) },
            });
          }
        } finally {
          await fresh.close();
        }
      }

      const res = ratchet(findings, { probes: [...PROBES], route: route.pattern, mode, triggers: (k) => !k.startsWith('(') });
      writePart(
        info,
        {
          route: route.pattern,
          mode,
          probes: [...PROBES],
          findings,
          known: res.known.map((f) => `${f.probe}|${f.trigger}`),
          stale: res.stale.map((k) => `${k.probe}|${k.trigger}`), flaky: flakyOf(res),
          coverage: { enumerated: triggers.length, exercised: exercised.length, skipped },
          measures: { classes, frame: { representative: frameRepresentative(route.pattern), probedHere: probesFrameHere(route.pattern, 'topbar') } },
        },
        t0,
      );
      expect(exercised.length + skipped.length, 'exercised + skipped = enumerated').toBe(triggers.length);
      expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
    });
  }
}
