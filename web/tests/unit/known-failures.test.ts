// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { flakyOf, flakyProblem, keyOf, loadKnown, ratchet, type Finding, type KnownFailure } from '../visual/report';
import { VIS_ROUTES } from '../visual/routes';

// W03-21, the ratchet. Every entry in known-failures.json names its probe,
// route, mode and trigger, the library request it waits on, and a BLOCKERS.md
// row that exists. The gate tolerates exactly those entries: a failure not in
// the file fails, and so does an entry that didn't fail (stale).

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const blockers = readFileSync(join(root, 'BLOCKERS.md'), 'utf8');
/** The Item(s) column of every BLOCKERS.md table row. */
const blockerItems = blockers
  .split('\n')
  .filter((l) => l.startsWith('| '))
  .map((l) => l.split('|')[2]?.trim() ?? '')
  .filter(Boolean);

const PROBES = ['frost-scope', 'frost-change', 'bounce', 'layout-shift', 'pixels', 'scroll', 'idle', 'clip', 'fit', 'resize', 'mode', 'motion', 'overlay', 'focus', 'escape', 'drag'];
const MODES = ['grey', 'white', 'black', 'dots'];
const ROUTES = new Set(VIS_ROUTES.map((r) => r.pattern));

describe('known-failures.json (W03-21)', () => {
  const entries = loadKnown();

  it('every entry cites a library request and a BLOCKERS.md row that exists', () => {
    const bad = entries.filter((e) => !/^L-W\d{2}-\d+$/.test(e.request) || !blockerItems.includes(e.blocker));
    expect(bad.map((e) => `${keyOf(e)} -> ${e.request} / ${e.blocker}`)).toEqual([]);
  });

  it('the BLOCKERS.md row it cites names the same request', () => {
    const rowOf = (item: string) => blockers.split('\n').find((l) => l.split('|')[2]?.trim() === item) ?? '';
    const bad = entries.filter((e) => !rowOf(e.blocker).includes(e.request));
    expect(bad.map((e) => `${keyOf(e)}: row "${e.blocker}" doesn't mention ${e.request}`)).toEqual([]);
  });

  it('every entry names a known probe, a route on the list, a ground and a trigger', () => {
    const bad = entries.filter((e) => !PROBES.includes(e.probe) || !(ROUTES.has(e.route) || e.route.startsWith('selftest:')) || !MODES.includes(e.mode) || !e.trigger);
    expect(bad.map(keyOf)).toEqual([]);
  });

  it('lists each failure once', () => {
    const keys = entries.map(keyOf);
    expect(keys.length - new Set(keys).size).toBe(0);
  });
});

describe('the ratchet (W03-21)', () => {
  const known: KnownFailure[] = [
    { probe: 'frost-change', route: '/connections', mode: 'grey', trigger: 'topbar:button:Notifications', request: 'L-W03-3', blocker: 'x' },
    { probe: 'bounce', route: '/connections', mode: 'grey', trigger: 'main:button:Gone', request: 'L-W03-5', blocker: 'x' },
    { probe: 'frost-change', route: '/agents', mode: 'grey', trigger: 'topbar:button:Notifications', request: 'L-W03-3', blocker: 'x' },
  ];
  const f = (probe: Finding['probe'], trigger: string): Finding => ({ probe, route: '/connections', mode: 'grey', trigger, detail: '' });
  const scope = { probes: ['frost-change', 'bounce'] as Finding['probe'][], route: '/connections', mode: 'grey' };

  it('tolerates a listed failure', () => {
    const r = ratchet([f('frost-change', 'topbar:button:Notifications'), f('bounce', 'main:button:Gone')], scope, known);
    expect(r.unexpected).toEqual([]);
    expect(r.known).toHaveLength(2);
    expect(r.stale).toEqual([]);
  });

  it('fails on a failure that is not listed', () => {
    const r = ratchet([f('frost-change', 'topbar:button:Notifications'), f('bounce', 'main:button:Gone'), f('frost-change', 'main:button:New')], scope, known);
    expect(r.unexpected.map((x) => x.trigger)).toEqual(['main:button:New']);
  });

  it('fails on a listed entry in scope that no longer fails (stale), and ignores entries out of scope', () => {
    const r = ratchet([f('frost-change', 'topbar:button:Notifications')], scope, known);
    expect(r.stale.map(keyOf)).toEqual(['bounce|/connections|grey|main:button:Gone']);
  });
});

describe('flaky entries in the ratchet (CR33)', () => {
  const flaky: KnownFailure = { probe: 'resize', route: '/brain/ask', mode: 'grey', trigger: '(resize)', request: 'L-W03-1', blocker: 'x', flaky: { failed: 2, runs: 3 } };
  const steady: KnownFailure = { probe: 'resize', route: '/brain/ask', mode: 'white', trigger: '(resize)', request: 'L-W03-1', blocker: 'x' };
  const f = (mode: string, trigger = '(resize)'): Finding => ({ probe: 'resize', route: '/brain/ask', mode, trigger, detail: '13 render passes a frame' });
  const grey = { probes: ['resize'] as Finding['probe'][], route: '/brain/ask', mode: 'grey' };

  it('a flaky entry that passes this run is not stale and fails nothing; it is reported as passed', () => {
    const r = ratchet([], grey, [flaky, steady]);
    expect(r.unexpected).toEqual([]);
    expect(r.stale).toEqual([]);
    expect(flakyOf(r)).toEqual([{ key: 'resize|/brain/ask|grey|(resize)', result: 'passed', failed: 2, runs: 3 }]);
  });

  it('a flaky entry that fails this run is tolerated like a listed failure and reported as failed', () => {
    const r = ratchet([f('grey')], grey, [flaky, steady]);
    expect(r.unexpected).toEqual([]);
    expect(r.known.map(keyOf)).toEqual(['resize|/brain/ask|grey|(resize)']);
    expect(r.stale).toEqual([]);
    expect(flakyOf(r).map((x) => x.result)).toEqual(['failed']);
  });

  it('a steady entry beside a flaky one still goes stale when it passes', () => {
    const r = ratchet([], { ...grey, mode: 'white' }, [flaky, steady]);
    expect(r.stale.map(keyOf)).toEqual(['resize|/brain/ask|white|(resize)']);
    expect(r.flaky).toEqual([]);
  });

  it('an unlisted failure still fails, even one that flakes and sits next to a flaky entry', () => {
    const r = ratchet([f('grey'), f('grey', '(resize, stage on screen)')], grey, [flaky]);
    expect(r.unexpected.map(keyOf)).toEqual(['resize|/brain/ask|grey|(resize, stage on screen)']);
    expect(r.known).toHaveLength(1);
  });

  it('refuses a flaky entry with no library request, too few runs, or no pass and fail', () => {
    expect(flakyProblem(flaky)).toBeNull();
    expect(flakyProblem(steady)).toBeNull();
    expect(flakyProblem({ ...flaky, request: '' })).toMatch(/library request/);
    expect(flakyProblem({ ...flaky, request: 'W08-21' })).toMatch(/library request/);
    expect(flakyProblem({ ...flaky, flaky: { failed: 1, runs: 2 } })).toMatch(/three or more/);
    expect(flakyProblem({ ...flaky, flaky: { failed: 3, runs: 3 } })).toMatch(/one failed and one passed/);
    expect(flakyProblem({ ...flaky, flaky: { failed: 0, runs: 3 } })).toMatch(/one failed and one passed/);
  });

  it('loadKnown refuses a file holding a flaky entry without a library request', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fos-known-'));
    try {
      const file = join(dir, 'known-failures.json');
      writeFileSync(file, JSON.stringify({ entries: [steady, { ...flaky, request: undefined }] }));
      expect(() => loadKnown(file)).toThrow(/refused flaky entr.*resize\|\/brain\/ask\|grey\|\(resize\).*library request/s);
      writeFileSync(file, JSON.stringify({ entries: [steady, flaky] }));
      expect(loadKnown(file)).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('known-failures.json loads: every flaky entry in it holds CR33', () => {
    expect(() => loadKnown()).not.toThrow();
  });
});
