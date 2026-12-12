// @vitest-environment node
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs script with no types
import { writeJson } from './make-canvas-fixtures.mjs';

/**
 * C-02: the generator writes exact counts per kind, and two runs write the
 * same bytes. The committed JSON is what the generator writes today.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const dirs: string[] = [];
const run = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'fos-canvas-fx-'));
  dirs.push(d);
  writeJson(d);
  return d;
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

type Win = { id: string; kind: string; live_cost: string; rect: { x: number; y: number; w: number; h: number }; z: string };
type Fx = { counts: Record<string, number>; windows: Win[]; bench: { drag: string | null; resize: string | null; drag_world_dx: number } };
const load = (dir: string, name: string) => JSON.parse(readFileSync(path.join(dir, name), 'utf8')) as Fx;
const byCost = (fx: Fx) => {
  const out: Record<string, number> = {};
  for (const w of fx.windows) out[w.live_cost] = (out[w.live_cost] ?? 0) + 1;
  return out;
};

describe('canvas fixtures', () => {
  const a = run();
  const b = run();

  it('two runs are byte-identical, and the committed files are current', () => {
    const names = readdirSync(a).sort();
    expect(names).toEqual(['scenario-a.json', 'scenario-b.json', 'scenario-sweep.json']);
    for (const n of names) {
      expect(readFileSync(path.join(b, n)).equals(readFileSync(path.join(a, n))), n).toBe(true);
      expect(readFileSync(path.join(HERE, n), 'utf8'), `committed ${n}`).toBe(readFileSync(path.join(a, n), 'utf8'));
    }
  });

  it('scenario A: 30 windows, 6 iframes, 8 terminals, 2 videos, 1 desktop stream, 13 static', () => {
    const fx = load(a, 'scenario-a.json');
    expect(fx.windows).toHaveLength(30);
    expect(byCost(fx)).toEqual({ iframe: 6, webgl: 8, video: 2, stream: 1, none: 13 });
    expect(fx.counts).toEqual({ browser_embed: 6, terminal_local: 8, video: 2, computer: 1, agent_chat: 5, notes: 4, widget: 4 });
  });

  it('scenario B: 200 windows in the same mix', () => {
    const fx = load(a, 'scenario-b.json');
    expect(fx.windows).toHaveLength(200);
    expect(byCost(fx)).toEqual({ iframe: 40, webgl: 53, video: 13, stream: 7, none: 87 });
  });

  it('the sweep space holds the most of each live kind the sweep asks for', () => {
    const fx = load(a, 'scenario-sweep.json');
    expect(fx.windows).toHaveLength(36);
    expect(byCost(fx)).toEqual({ iframe: 12, webgl: 16, video: 4, stream: 3, none: 1 });
  });

  it('ids and z keys are unique, windows never overlap, and the drag crosses three iframes', () => {
    for (const name of ['scenario-a.json', 'scenario-b.json', 'scenario-sweep.json']) {
      const fx = load(a, name);
      expect(new Set(fx.windows.map((w) => w.id)).size, name).toBe(fx.windows.length);
      expect(new Set(fx.windows.map((w) => w.z)).size, name).toBe(fx.windows.length);
      for (const p of fx.windows)
        for (const q of fx.windows) {
          if (p === q) continue;
          const overlap = p.rect.x < q.rect.x + q.rect.w && q.rect.x < p.rect.x + p.rect.w && p.rect.y < q.rect.y + q.rect.h && q.rect.y < p.rect.y + p.rect.h;
          expect(overlap, `${name}: ${p.id} overlaps ${q.id}`).toBe(false);
        }
      if (!fx.bench.drag) continue;
      const drag = fx.windows.find((w) => w.id === fx.bench.drag)!;
      const crossed = fx.windows.filter((w) => w.live_cost === 'iframe' && w.rect.y === drag.rect.y && w.rect.x > drag.rect.x && w.rect.x < drag.rect.x + fx.bench.drag_world_dx);
      expect(crossed, name).toHaveLength(3);
      expect(fx.windows.find((w) => w.id === fx.bench.resize)?.live_cost, name).toBe('webgl');
    }
  });
});
