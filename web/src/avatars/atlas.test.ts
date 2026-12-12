import { describe, expect, it } from 'vitest';
import { buildAvatarAtlas, frameSvg, planAtlas, MAX_TEXTURE, type AtlasCanvas } from './atlas';
import { ACCESSORIES, CHARACTERS, PALETTES } from './catalog';

/** W05-14: the sprite atlas for graph engines. */
const colours = Object.fromEntries(['--g-ink', '--g-ink-inverse', '--g-bg', '--g-accent', '--g-err', '--g-muted', '--gl-drop', ...PALETTES.map((p) => p.token)].map((k) => [k, `var(${k})`]));
const agents = (n: number, prefix = 'agent') => Array.from({ length: n }, (_, i) => ({ id: `${prefix}-${i}`, name: `Agent ${i}` }));

function fakeCanvas() {
  const draws: [number, number][] = [];
  const make = (w: number, h: number): AtlasCanvas => ({
    getContext: () => ({ clearRect: () => {}, drawImage: (_img: unknown, x: number, y: number) => void draws.push([x, y]) }) as never,
    transferToImageBitmap: () => ({ width: w, height: h, close() {} }) as ImageBitmap,
  });
  return { draws, make };
}
const raster = async (svg: string) => ({ svg }) as unknown as CanvasImageSource;

describe('avatar atlas', () => {
  it('gives every agent its look\'s cells per state, as UVs inside the texture', async () => {
    const list = agents(30);
    const c = fakeCanvas();
    const atlas = await buildAvatarAtlas(list, { px: 48, colours, rasterise: raster, canvas: c.make });
    expect(atlas.uv.size).toBe(30);
    expect(c.draws).toHaveLength(atlas.cells);
    expect(atlas.cells).toBe(atlas.looks * 12);
    for (const a of list) {
      const e = atlas.uv.get(a.id)!;
      for (const s of ['idle', 'talking', 'working'] as const) {
        expect(e.frames[s]).toHaveLength(4);
        for (const cell of e.frames[s]) {
          expect(cell.w).toBe(48);
          expect(cell.u0).toBeGreaterThanOrEqual(0);
          expect(cell.u1).toBeLessThanOrEqual(1);
          expect(cell.v1).toBeLessThanOrEqual(1);
          expect(cell.u1 - cell.u0).toBeCloseTo(48 / atlas.width);
        }
      }
    }
    // Agents with the same look share cells.
    const looks = new Map<string, string>();
    for (const [id, e] of atlas.uv) looks.set(e.look, id);
    expect(looks.size).toBe(atlas.looks);
  });

  it('is deterministic: the same input gives the same hash, whatever the order', async () => {
    const a = await buildAvatarAtlas(agents(20), { px: 48, colours, rasterise: raster, canvas: fakeCanvas().make });
    const b = await buildAvatarAtlas(agents(20).reverse(), { px: 48, colours, rasterise: raster, canvas: fakeCanvas().make });
    const c = await buildAvatarAtlas(agents(20, 'other'), { px: 48, colours, rasterise: raster, canvas: fakeCanvas().make });
    const d = await buildAvatarAtlas(agents(20), { px: 64, colours, rasterise: raster, canvas: fakeCanvas().make });
    expect(a.hash).toBe(b.hash);
    expect(c.hash).not.toBe(a.hash);
    expect(d.hash).not.toBe(a.hash);
  });

  it('fits 1,000 agents in one 4096 px texture at 48 px with 4 frames, even with every look in the catalog', () => {
    const list = agents(1000).map((a, i) => {
      const c = CHARACTERS[i % 12]!;
      const accs = [null, ...c.accessories];
      return { ...a, avatar: { character: c.key, palette: PALETTES[Math.floor(i / 12) % PALETTES.length]!.key, accessory: accs[Math.floor(i / 60) % accs.length] ?? null, chosen: true, catalog_version: 1 } };
    });
    const plan = planAtlas(list, { px: 48, frames: { idle: 4, talking: 4, working: 4 } });
    expect(plan.uv.size).toBe(1000);
    expect(plan.width).toBeLessThanOrEqual(MAX_TEXTURE);
    expect(plan.height).toBeLessThanOrEqual(MAX_TEXTURE);
    const most = CHARACTERS.reduce((n, c) => n + 1 + c.accessories.length, 0) * PALETTES.length;
    expect(plan.keys.length).toBeLessThanOrEqual(most);
    expect(ACCESSORIES.length).toBe(5);
  });

  it('refuses a layout over the texture limit rather than clipping', () => {
    expect(() => planAtlas(agents(10), { px: 48, frames: { idle: 5000 } })).toThrow(/texture limit/);
  });

  it('has frame 0 only under reduced motion, in the still pose', async () => {
    const plan = planAtlas(agents(5), { px: 48, reducedMotion: true });
    for (const e of plan.uv.values()) for (const s of ['idle', 'talking', 'working'] as const) expect(e.frames[s]).toHaveLength(1);
    const still = await frameSvg({ character: 'pip', palette: 'cat-8', accessory: null }, 'talking', 0, 1, 48, colours, true);
    expect(still).toContain('.fav-speech{opacity:1}');
    expect(still).toContain('.fav-m-2{transform:scale(1)}');
  });

  it('rasterises the same SVG the DOM avatar draws', async () => {
    const svg = await frameSvg({ character: 'orbit', palette: 'cat-9', accessory: 'headset' }, 'working', 1, 4, 64, colours);
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"')).toBe(true);
    expect(svg).toContain('class="fav-svg"');
    expect(svg).toContain('data-accessory="headset"');
    expect(svg).toContain('.fav-orbit{transform:rotate(90deg)}');
  });
});
