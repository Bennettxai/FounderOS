/**
 * Ground Shift on load and sign-in (W03-07, W03-19, research 05 §1.6). With
 * the server copy equal to the local one, `data-ground-shift` is never set
 * over 3 s; with it different, it is set once and removed after 550 +/- 60 ms.
 * The FounderOS half (no setPrefs for an equal copy) is in; the timer half
 * waits on L-W03-6 and sits in the ratchet (today it comes off after ~50 ms).
 */
import { expect, test, type Page } from '@playwright/test';
import { E2E_USER } from '../e2e/mock-api';
import { settingsState } from '../e2e/mocks/settings';
import { MODES, appearanceValue, closePopupWindows, prepare, type Ground } from './harness';
import { flakyOf, ratchet, ratchetMessage, writePart, type Finding } from './report';
import { VIS_ROUTES } from './routes';

const connections = VIS_ROUTES.find((r) => r.pattern === '/connections')!;
const login = VIS_ROUTES.find((r) => r.pattern === '/login')!;

/** Settings mock state whose stored appearance has the given ground (the server copy). */
function serverCopy(ground: Ground) {
  const state = settingsState();
  state.appearance = { ...appearanceValue(ground), ground };
  return state;
}

async function marks(page: Page) {
  return page.evaluate(() => window.__vis.shifts.map((m) => ({ ...m, t: Math.round(m.t) })));
}

function judge(ms: { t: number; on: boolean }[], expectShift: boolean) {
  const ons = ms.filter((m) => m.on);
  const on = ons[0];
  const off = on ? ms.find((m) => !m.on && m.t > on.t) : undefined;
  const dur = on && off ? off.t - on.t : null;
  if (!expectShift) return { ok: ons.length === 0, detail: ons.length ? `data-ground-shift set ${ons.length} time(s) with nothing to change (first at ${on!.t} ms)` : 'never set', dur };
  const ok = ons.length === 1 && dur !== null && Math.abs(dur - 550) <= 60;
  return { ok, detail: `set ${ons.length} time(s), on for ${dur ?? 'n/a'} ms (want once, 550 +/- 60)`, dur };
}

for (const mode of MODES) {
  const other: Ground = mode === 'grey' ? 'white' : 'grey';
  for (const differs of [false, true]) {
    const what = differs ? 'server copy differs' : 'server copy equal';

    test(`/connections · ${mode} · ground shift on load, ${what}`, async ({ page }, info) => {
      const t0 = Date.now();
      await prepare(page, connections, { ground: mode, api: differs ? { settings: { state: serverCopy(other) } } : {} });
      closePopupWindows(page.context());
      await page.goto(connections.path);
      await page.waitForTimeout(3000);
      const ms = await marks(page);
      const end = await page.evaluate(() => document.documentElement.dataset.ground);
      const j = judge(ms, differs);
      const trigger = `(load, ${what})`;
      const findings: Finding[] = j.ok ? [] : [{ probe: 'mode', route: '/connections', mode, trigger, detail: j.detail, data: { marks: ms, ground: end } }];
      const res = ratchet(findings, { probes: ['mode'], route: '/connections', mode, triggers: (t) => t === trigger });
      writePart(info, { route: '/connections', mode, probes: ['mode'], findings, known: res.known.map((f) => f.trigger), stale: res.stale.map((k) => k.trigger), flaky: flakyOf(res), measures: { marks: ms, ground: end, ms: j.dur } }, t0);
      expect(end, 'the ground after load').toBe(differs ? other : mode);
      expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
    });

    test(`/login · ${mode} · ground shift on sign-in, ${what}`, async ({ page }, info) => {
      const t0 = Date.now();
      await prepare(page, login, { ground: mode, api: { signedIn: false, ...(differs ? { settings: { state: serverCopy(other) } } : {}) } });
      closePopupWindows(page.context());
      await page.goto(login.path);
      await page.getByLabel('Email').fill(E2E_USER.email);
      await page.getByLabel('Password').fill(E2E_USER.password);
      const before = (await marks(page)).length;
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15_000 });
      await page.waitForTimeout(3000);
      const ms = (await marks(page)).slice(before);
      const end = await page.evaluate(() => document.documentElement.dataset.ground);
      const j = judge(ms, differs);
      const trigger = `(sign-in, ${what})`;
      const findings: Finding[] = j.ok ? [] : [{ probe: 'mode', route: '/login', mode, trigger, detail: j.detail, data: { marks: ms, ground: end } }];
      const res = ratchet(findings, { probes: ['mode'], route: '/login', mode, triggers: (t) => t === trigger });
      writePart(info, { route: '/login', mode, probes: ['mode'], findings, known: res.known.map((f) => f.trigger), stale: res.stale.map((k) => k.trigger), flaky: flakyOf(res), measures: { marks: ms, ground: end, ms: j.dur } }, t0);
      expect(end, 'the ground after sign-in').toBe(differs ? other : mode);
      expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
    });
  }
}
