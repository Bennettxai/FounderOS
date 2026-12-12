/**
 * Keyboard paths (W03-28): on every route, in both modes, Tab through every
 * focusable element (up to 200 stops), with the pointer parked:
 * - focus: every stop shows a focus indicator (an outline or box-shadow the
 *   focus puts on the element, its pseudo-elements, its parent or
 *   grandparent; probes/keyboard.ts);
 * - Enter on each tab and popup trigger (Space when Enter opened nothing on a
 *   popup trigger), under the click's probes: frost change, bounce, layout
 *   shift (W03-11 to W03-13);
 * - Esc on each popup that opened, under the same probes, and Esc must close
 *   every popup it opened (0 left open).
 * Destructive names are focused and checked, never pressed (Q-W03-6). After a
 * press the walk goes on from the same stop: focus is put back if Esc lost it,
 * and the route is reloaded if a press left it.
 */
import { expect, test, type Page } from '@playwright/test';
import { MODES, atRest, load, open, parkingSpot } from './harness';
import { installKbd, kbdFinish, kbdFocus, kbdStep, kbdWalk, openPopups, type FocusVerdict, type KbdConfig } from './probes/keyboard';
import { probed, scoreRead } from './probes/score';
import { DESTRUCTIVE, POPUP } from './probes/selectors';
import { flakyOf, ratchet, ratchetMessage, writePart, type Finding } from './report';
import { PROBED_ROUTES, frameRepresentative, probesFrameHere } from './routes';

const PROBES = ['frost-change', 'bounce', 'layout-shift', 'focus', 'escape'] as const;
const MAX_STOPS = 200;
/** Popup triggers by their kit slot, for the ones that carry no aria-haspopup. */
const POPUP_TRIGGER_SLOTS = [
  'popover-trigger',
  'dialog-trigger',
  'sheet-trigger',
  'alert-dialog-trigger',
  'drawer-trigger',
  'dropdown-menu-trigger',
  'select-trigger',
  'combobox-trigger',
  'menubar-trigger',
  'navigation-menu-trigger',
  'context-menu-trigger',
];
const CFG: KbdConfig = { popup: POPUP, destructive: DESTRUCTIVE.source, popupTriggerSlots: POPUP_TRIGGER_SLOTS };
export const isKbdTrigger = (t: string) => t.startsWith('(key ') || t.startsWith('(focus) ');

const realPopups = (r: { newPopups: { desc: string; modal: boolean }[] }) => r.newPopups.filter((p) => !/data-slot=toast/.test(p.desc));

async function ready(page: Page) {
  await installKbd(page, CFG);
  const park = await parkingSpot(page);
  await page.mouse.move(park.x, park.y);
}

for (const route of PROBED_ROUTES) {
  for (const mode of MODES) {
    test(`${route.pattern} · ${mode} · keyboard paths: focus, Enter, Esc`, async ({ page }, info) => {
      const t0 = Date.now();
      await open(page, route, { ground: mode });
      await ready(page);
      const startPath = new URL(page.url()).pathname;

      const findings: Finding[] = [];
      const stops: string[] = [];
      const verdicts: FocusVerdict[] = [];
      const pressed: { key: string; keys: string[]; popups: number; esc?: { left: number } }[] = [];
      const notPressed: { key: string; reason: string }[] = [];
      let end = 'cap';
      const at = (trigger: string) => ({ route: route.pattern, mode, trigger });
      // CR30: stops in the top bar, sidebar and dock are checked and pressed once per module, on its representative route;
      // elsewhere the walk Tabs through them
      const here = (key: string) => probesFrameHere(route.pattern, key.split(':')[0] ?? '');
      let frameStops = 0;
      const record = (v: FocusVerdict | null | undefined) => {
        if (!v || !here(v.key)) return;
        verdicts.push(v);
        if (!v.indicator) findings.push({ probe: 'focus', ...at(`(focus) ${v.key}`), detail: `no focus indicator on ${v.desc}`, data: v });
      };

      let presses = 0;
      while (presses < MAX_STOPS + 20) {
        await kbdWalk(page, true);
        await page.keyboard.press('Tab');
        presses++;
        const s = await kbdStep(page);
        record(s.prev);
        if (s.end) {
          end = s.end;
          break;
        }
        if (s.stuck) continue;
        if (here(s.key!)) stops.push(s.key!);
        else frameStops++;
        if (stops.length + frameStops >= MAX_STOPS) {
          record(await kbdFinish(page));
          break;
        }
        if (!s.actionable || !here(s.key!)) continue;
        if (s.destructive) {
          notPressed.push({ key: s.key!, reason: 'destructive' });
          continue;
        }

        // Enter (or Space) on a tab or popup trigger, under the probes; the walk's no-transition rule is off
        await kbdWalk(page, false);
        await atRest(page, 1500);
        const before = await openPopups(page, POPUP);
        const keys: string[] = [];
        let read = await probed(page, () => page.keyboard.press('Enter'));
        keys.push('Enter');
        findings.push(...scoreRead(read, at(`(key Enter) ${s.key}`), { when: 'overlay' }));
        if (s.actionable === 'popup' && !realPopups(read).length && read.pathAfter === read.pathBefore) {
          read = await probed(page, () => page.keyboard.press(' '));
          keys.push('Space');
          findings.push(...scoreRead(read, at(`(key Space) ${s.key}`), { when: 'overlay' }));
        }
        const opened = realPopups(read);
        const entry: (typeof pressed)[number] = { key: s.key!, keys, popups: opened.length };
        if (opened.length) {
          await atRest(page, 1500);
          const esc = await probed(page, () => page.keyboard.press('Escape'));
          findings.push(...scoreRead(esc, at(`(key Escape) ${s.key}`), { when: 'overlay', closedPopup: { modal: opened.some((p) => p.modal) || read.modal } }));
          await atRest(page, 1500);
          const left = Math.max(0, (await openPopups(page, POPUP)) - before);
          entry.esc = { left };
          if (left) findings.push({ probe: 'escape', ...at(`(key Escape) ${s.key}`), detail: `${left} popup(s) still open after Esc`, data: { opened: opened.map((p) => p.desc) } });
        }
        pressed.push(entry);

        // go on from this stop: reload if a press left the route, put focus back if it was lost
        if (new URL(page.url()).pathname !== startPath) {
          await load(page, route);
          await ready(page);
        }
        await atRest(page, 1500);
        await kbdWalk(page, true);
        if (!(await kbdFocus(page, s.key!))) {
          notPressed.push({ key: s.key!, reason: 'focus could not be put back after the press; the walk ends here' });
          record(await kbdFinish(page));
          end = 'lost';
          break;
        }
      }

      const res = ratchet(findings, { probes: [...PROBES], route: route.pattern, mode, triggers: isKbdTrigger });
      writePart(
        info,
        {
          route: route.pattern,
          mode,
          probes: [...PROBES],
          findings,
          known: res.known.map((f) => `${f.probe}|${f.trigger}`),
          stale: res.stale.map((k) => `${k.probe}|${k.trigger}`), flaky: flakyOf(res),
          measures: { kind: 'keyboard', stops: stops.length, frameStops, frame: { representative: frameRepresentative(route.pattern), probedHere: probesFrameHere(route.pattern, 'topbar') }, end, presses: pressed, notPressed, noIndicator: verdicts.filter((v) => !v.indicator).map((v) => v.key), how: verdicts.map((v) => `${v.key} ${v.how}`) },
        },
        t0,
      );
      // every stop checked, and the walk wasn't cut short by a press it couldn't come back from
      expect(verdicts.length, 'every stop got a focus verdict').toBe(stops.length);
      expect(notPressed.filter((n) => n.reason !== 'destructive'), 'stops the walk could not go on from').toEqual([]);
      expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
    });
  }
}
