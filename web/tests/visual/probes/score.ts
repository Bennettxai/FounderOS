/**
 * The DOM probes around one action that isn't a click (W03-26 to W03-29): a
 * hover, a submenu open, a key press, a drag. Arm, act, read 1.4 s after the
 * action started (the same window as a click, W03-11 to W03-13), and score the
 * read the way the trigger crawl scores a click:
 * - frost change: a widget outside the popup changed its computed
 *   backdrop-filter (scored when the action opened or closed a popup, or
 *   always, as the caller says);
 * - bounce: a landmark went more than 4 px away and came back within 1 px (a
 *   move to another module is an arrival, so `main` landmarks don't count
 *   then; a drag leaves out the landmarks inside the dragged item);
 * - layout shift: more than 0.01 (on overlays, or always).
 */
import type { Page } from '@playwright/test';
import { moduleOf } from '../harness';
import type { Finding } from '../report';
import type { TriggerRead } from './agent';

export const PROBE_WINDOW_MS = 1400;

/** Arm the DOM probes, run `act`, and read them `ms` after the action started. */
export async function probed(page: Page, act: () => Promise<void>, opts: { poll?: boolean; ms?: number; before?: () => Promise<void>; after?: () => Promise<void> } = {}): Promise<TriggerRead> {
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  await page.evaluate((poll) => window.__vis.arm({ poll }), opts.poll ?? false);
  await opts.before?.();
  const t0 = Date.now();
  await act();
  const left = (opts.ms ?? PROBE_WINDOW_MS) - (Date.now() - t0);
  if (left > 0) await page.waitForTimeout(left);
  await opts.after?.();
  return page.evaluate(() => window.__vis.read());
}

export type ScoreRules = {
  /** Score frost change and layout shift only when a popup opened (a click's rule), or on every action (a hover must change nothing). */
  when: 'overlay' | 'always';
  /** Landmarks to leave out of the bounce verdict (a dragged item's own). */
  bounceExcept?: (landmark: string) => boolean;
  /** A popup closed by this action (Esc): it counts as an overlay for frost change and shift; `modal` when it had a scrim. */
  closedPopup?: { modal: boolean };
};

const realPopup = (p: TriggerRead) => p.newPopups.some((x) => !/data-slot=toast/.test(x.desc));

/** The findings for one read: frost change, bounce, layout shift. */
export function scoreRead(p: TriggerRead, at: { route: string; mode: string; trigger: string }, rules: ScoreRules): Finding[] {
  const out: Finding[] = [];
  const overlay = p.newPopups.length > 0 || !!rules.closedPopup;
  const scored = rules.when === 'always' || overlay;
  const crossModule = moduleOf(p.pathAfter) !== moduleOf(p.pathBefore);
  if (scored && p.frostChanged.length) {
    out.push({
      probe: 'frost-change',
      ...at,
      detail: `${p.frostChanged.length} widget(s) outside the popup changed frost${p.modal ? ' while a scrim was open' : ''}`,
      data: { count: p.frostChanged.length, scrim: p.modal || !!rules.closedPopup?.modal, examples: p.frostChanged.slice(0, 6) },
    });
  }
  const bounces = p.bounced.filter((b) => !(crossModule && b.inMain) && !rules.bounceExcept?.(b.landmark));
  if (bounces.length) {
    out.push({
      probe: 'bounce',
      ...at,
      detail: bounces.map((b) => `${b.landmark} went ${b.excursion}px and came back (net ${b.net}px)`).join('; '),
      data: { bounces, samples: p.samples, polled: p.polled },
    });
  }
  const shiftScored = rules.when === 'always' || realPopup(p) || !!rules.closedPopup;
  if (shiftScored && p.shift > 0.01) {
    out.push({ probe: 'layout-shift', ...at, detail: `layout shift ${p.shift}: ${p.shiftSources.slice(0, 2).join('; ')}`, data: { shift: p.shift, sources: p.shiftSources } });
  }
  return out;
}
