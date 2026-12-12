/**
 * The page's baked creature atlases (B-47, B-48): one at 64 px cells for
 * every DOM creature up to 64 px, one at 128 px for the picker preview.
 * `<Creature>` registers the look it needs; new looks re-bake the atlas once
 * (batched to the next frame) in the worker. A ground or accent change
 * re-bakes from the new tokens. Until a bake lands, or without a GPU,
 * `<Creature>` draws `<CreatureSvg>`.
 */
import { bakeAtlas, type Atlas, type AtlasPx, type BakeLook } from './bake';
import { AnchorCache, onTokensChange, readCreatureInks } from './inks';
import { lookKey, type HueFamily } from './palette';

type LookRef = { family: HueFamily; seed: number; swatch: number | null };

class Store {
  private looks: Record<AtlasPx, Map<string, LookRef>> = { 64: new Map(), 128: new Map() };
  private atlas: Record<AtlasPx, Atlas | null> = { 64: null, 128: null };
  private dirty: Record<AtlasPx, boolean> = { 64: false, 128: false };
  private baking: Record<AtlasPx, boolean> = { 64: false, 128: false };
  private listeners = new Set<() => void>();
  private anchors = new AnchorCache();
  private watching = false;
  version = 0;

  require(ref: LookRef, px: AtlasPx): void {
    const key = lookKey(ref.family, ref.seed, ref.swatch);
    const m = this.looks[px];
    if (m.has(key)) return;
    m.set(key, ref);
    this.watch();
    this.schedule(px);
  }

  get(px: AtlasPx): Atlas | null {
    return this.atlas[px];
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  };

  snapshot = (): number => this.version;

  private watch(): void {
    if (this.watching || typeof document === 'undefined') return;
    this.watching = true;
    onTokensChange(() => {
      this.anchors.clear();
      this.schedule(64);
      this.schedule(128);
    });
  }

  private schedule(px: AtlasPx): void {
    if (!this.looks[px].size) return;
    this.dirty[px] = true;
    if (this.baking[px]) return;
    const run = () => void this.bake(px);
    if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(run);
    else setTimeout(run, 0);
    this.baking[px] = true;
  }

  private async bake(px: AtlasPx): Promise<void> {
    this.dirty[px] = false;
    try {
      const inks = readCreatureInks();
      const looks: BakeLook[] = [...this.looks[px]].map(([key, r]) => ({ key, family: r.family, colours: this.anchors.colours(r.family, r.seed, r.swatch) }));
      const next = await bakeAtlas(looks, inks, px);
      if (next.url) {
        const prev = this.atlas[px];
        this.atlas[px] = next;
        if (prev?.url) URL.revokeObjectURL(prev.url);
        prev?.bitmap?.close();
        this.version++;
        for (const l of this.listeners) l();
      }
    } catch {
      // No GPU or no worker: <Creature> keeps the SVG.
    } finally {
      this.baking[px] = false;
      if (this.dirty[px]) this.schedule(px);
    }
  }
}

export const atlasStore = new Store();
