import * as React from 'react';
import { CATALOG_VERSION, PALETTES } from './catalog';
import { fnv1a32, resolveAvatar, type AvatarChoice } from './default';
import { CharacterSvg } from './rig';
import type { AvatarAgent } from './agent-avatar';

/**
 * The sprite atlas for graph engines (W05 §3.3). It rasterises the same SVG
 * the DOM avatar draws, one cell per look, state and frame, into one
 * texture. Cells are keyed by look (character, palette, accessory), not by
 * agent, so 1,000 agents share at most the catalog's 240 looks and always
 * fit one 4096 px texture. The UV map gives every agent its look's cells.
 * Deterministic: the same catalog version and entry list give the same
 * layout, the same frame markup and the same hash. Under reduced motion each
 * state has frame 0 only, in its still pose.
 *
 * Graphs draw frame 0 for every agent; only the hovered, selected or focused
 * department's agents (64 at most) step frames, on the engine's clock.
 */
export type AtlasState = 'idle' | 'talking' | 'working';
export const ATLAS_STATES: AtlasState[] = ['idle', 'talking', 'working'];
export const MAX_TEXTURE = 4096;
/** At most this many agents step frames at once (§3.3). */
export const MAX_ANIMATED_SPRITES = 64;

export type AtlasOptions = {
  px: 48 | 64;
  frames?: Partial<Record<AtlasState, number>>;
  reducedMotion?: boolean;
  /** Resolved token values ('--g-cat-8' → a colour); default: read from the document. */
  colours?: Record<string, string>;
  /** Turns one SVG into something drawable; default: an image element decoding a blob. */
  rasterise?: (svg: string, px: number) => Promise<CanvasImageSource>;
  /** The canvas to draw into; default: an OffscreenCanvas. */
  canvas?: (width: number, height: number) => AtlasCanvas;
};

export type AtlasCanvas = {
  getContext(kind: '2d'): Pick<OffscreenCanvasRenderingContext2D, 'drawImage' | 'clearRect'> | null;
  transferToImageBitmap(): ImageBitmap;
};

export type AtlasCell = { x: number; y: number; w: number; h: number; u0: number; v0: number; u1: number; v1: number };
export type AtlasLook = Pick<AvatarChoice, 'character' | 'palette' | 'accessory'>;
export type AtlasEntry = { look: string; frames: Record<AtlasState, AtlasCell[]> };

export type Atlas = {
  bitmap: ImageBitmap;
  width: number;
  height: number;
  px: number;
  catalogVersion: number;
  /** agent id → its look's cells per state. */
  uv: Map<string, AtlasEntry>;
  looks: number;
  cells: number;
  /** FNV-1a over the catalog version, the layout and every frame's markup. */
  hash: string;
};

const TOKENS = ['--g-ink', '--g-ink-inverse', '--g-bg', '--g-accent', '--g-err', '--g-muted', '--gl-drop', ...PALETTES.map((p) => p.token)];

function readColours(): Record<string, string> {
  if (typeof document === 'undefined') return {};
  const cs = getComputedStyle(document.documentElement);
  return Object.fromEntries(TOKENS.map((t) => [t, cs.getPropertyValue(t).trim()]));
}

export function lookKey(l: AtlasLook): string {
  return `${l.character}.${l.palette}.${l.accessory ?? '-'}`;
}

/** The frame's pose: what avatars.css would show at that point of the loop. */
function poseCss(state: AtlasState, frame: number, n: number, reduced: boolean): string {
  const t = n > 1 ? frame / n : 0;
  const breathe = 1 + 0.025 * Math.sin(Math.PI * t);
  const css: string[] = [`.fav-figure{transform:scale(${breathe.toFixed(4)})}`];
  if (state === 'idle' && !reduced && frame === n - 1 && n > 1) css.push('.fav-eye{transform:scaleY(0.35)}');
  if (state === 'talking') {
    const shape = reduced ? 2 : frame % 4;
    css.push('.fav-m{transform:scale(0)}', `.fav-m-${shape}{transform:scale(1)}`);
    if (!reduced) css.push(`.fav-bob{transform:translateY(${(-1.2 * Math.sin(Math.PI * t)).toFixed(3)}px)}`);
    if (reduced) css.push('.fav-speech{opacity:1}');
  }
  if (state === 'working') {
    css.push('.fav-look{transform:translate(1.6px,1.9px)}', '.fav-spark{opacity:1}', `.fav-orbit{transform:rotate(${reduced ? 0 : Math.round(360 * t)}deg)}`);
  }
  return css.join('');
}

function paintCss(look: AtlasLook, c: Record<string, string>): string {
  const body = c[`--g-${look.palette}`] ?? '';
  const ink = c['--g-ink'] ?? '';
  const inv = c['--g-ink-inverse'] ?? '';
  const shade = `color-mix(in srgb, ${body} 72%, ${inv})`;
  const light = `color-mix(in srgb, ${body} 62%, ${ink})`;
  return [
    `.fav-b{fill:${body}}.fav-s{fill:${shade}}.fav-l{fill:${light}}.fav-f{fill:${inv}}`,
    `.fav-ks{stroke:${shade}}.fav-kl{stroke:${light}}.fav-fs{stroke:${inv}}.fav-bs{stroke:${body}}`,
    `.fav-ft{fill:${inv}}.fav-fts{stroke:${inv}}[data-face-tone=light] .fav-ft{fill:${light}}[data-face-tone=light] .fav-fts{stroke:${light}}`,
    `.fav-glint{fill:${body}}.fav-g{fill:${ink}}.fav-gs{stroke:${ink}}.fav-gi{fill:${c['--g-bg'] ?? ''}}.fav-gis{stroke:${inv}}`,
    `.fav-err{fill:${c['--g-err'] ?? ''}}.fav-spark{fill:${c['--g-accent'] ?? ''}}.fav-shadow{fill:${c['--gl-drop'] ?? ''}}`,
    '.fav-dots,.fav-eyes-closed,.fav-brows,.fav-m-frown,.fav-m-sleep,.fav-m-flat,.fav-hand{visibility:hidden}',
    '.fav-glyph{opacity:0}.fav-m{transform:scale(0)}.fav-m-0{transform:scale(1)}',
    '.fav-m,.fav-eye,.fav-hand-pulse,.fav-sway,.fav-z{transform-box:fill-box;transform-origin:center}',
    '.fav-orbit{transform-box:view-box;transform-origin:32px 32px}.fav-figure{transform-box:view-box;transform-origin:32px 57px}',
  ].join('');
}

/** One frame's standalone SVG markup (the rig's SVG plus its paint and pose). */
export async function frameSvg(look: AtlasLook, state: AtlasState, frame: number, n: number, px: number, colours: Record<string, string>, reduced = false): Promise<string> {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const markup = renderToStaticMarkup(React.createElement(CharacterSvg, { character: look.character, accessory: look.accessory, small: px < 32 }));
  const style = `<style>${paintCss(look, colours)}${poseCss(state, frame, n, reduced)}</style>`;
  return markup.replace(/^<svg /, `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" `).replace(/^(<svg[^>]*>)/, `$1${style}`);
}

async function rasteriseImg(svg: string, px: number): Promise<CanvasImageSource> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image(px, px);
    img.src = url;
    await img.decode();
    return img;
  } finally {
    // The decoded image keeps its pixels after the URL goes.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

/** Plan the layout without drawing: looks, cells and the UV map. */
export function planAtlas(agents: AvatarAgent[], opts: Pick<AtlasOptions, 'px' | 'frames' | 'reducedMotion'>) {
  const px = opts.px;
  const frames: Record<AtlasState, number> = { idle: 4, talking: 4, working: 4, ...opts.frames };
  const perState = (s: AtlasState) => (opts.reducedMotion ? 1 : Math.max(1, frames[s]));
  const looks = new Map<string, AtlasLook>();
  const agentLook = new Map<string, string>();
  for (const a of agents) {
    const r = resolveAvatar(a);
    const look = { character: r.character, palette: r.palette, accessory: r.accessory };
    const key = lookKey(look);
    looks.set(key, look);
    agentLook.set(a.id, key);
  }
  const keys = [...looks.keys()].sort();
  const cellsPerLook = ATLAS_STATES.reduce((n, s) => n + perState(s), 0);
  const total = keys.length * cellsPerLook;
  const cols = Math.max(1, Math.min(total, Math.floor(MAX_TEXTURE / px)));
  const rows = Math.ceil(total / cols);
  const width = cols * px;
  const height = Math.max(1, rows) * px;
  if (height > MAX_TEXTURE) throw new Error(`The avatar atlas needs ${height} px, over the ${MAX_TEXTURE} px texture limit.`);
  const cells: { look: string; state: AtlasState; frame: number; n: number; cell: AtlasCell }[] = [];
  const byLook = new Map<string, Record<AtlasState, AtlasCell[]>>();
  let i = 0;
  for (const key of keys) {
    const rec = { idle: [], talking: [], working: [] } as Record<AtlasState, AtlasCell[]>;
    for (const s of ATLAS_STATES) {
      const n = perState(s);
      for (let f = 0; f < n; f++, i++) {
        const x = (i % cols) * px;
        const y = Math.floor(i / cols) * px;
        const cell = { x, y, w: px, h: px, u0: x / width, v0: y / height, u1: (x + px) / width, v1: (y + px) / height };
        rec[s].push(cell);
        cells.push({ look: key, state: s, frame: f, n, cell });
      }
    }
    byLook.set(key, rec);
  }
  const uv = new Map<string, AtlasEntry>();
  for (const [id, key] of agentLook) uv.set(id, { look: key, frames: byLook.get(key)! });
  return { px, width, height, looks, keys, cells, uv };
}

/** `buildAvatarAtlas(entries, {px, frames})` (§3.3). */
export async function buildAvatarAtlas(agents: AvatarAgent[], opts: AtlasOptions): Promise<Atlas> {
  const plan = planAtlas(agents, opts);
  const colours = opts.colours ?? readColours();
  const rasterise = opts.rasterise ?? rasteriseImg;
  const canvas = (opts.canvas ?? ((w, h) => new OffscreenCanvas(w, h) as unknown as AtlasCanvas))(plan.width, plan.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No 2D context for the avatar atlas.');
  ctx.clearRect(0, 0, plan.width, plan.height);
  let h = fnv1a32(`v${CATALOG_VERSION}:${plan.px}:${plan.width}x${plan.height}:${opts.reducedMotion ? 'still' : 'live'}`);
  for (const c of plan.cells) {
    const svg = await frameSvg(plan.looks.get(c.look)!, c.state, c.frame, c.n, plan.px, colours, opts.reducedMotion);
    h = fnv1a32(`${h}:${c.cell.x},${c.cell.y}:${svg}`);
    ctx.drawImage(await rasterise(svg, plan.px), c.cell.x, c.cell.y, plan.px, plan.px);
  }
  return {
    bitmap: canvas.transferToImageBitmap(),
    width: plan.width,
    height: plan.height,
    px: plan.px,
    catalogVersion: CATALOG_VERSION,
    uv: plan.uv,
    looks: plan.keys.length,
    cells: plan.cells.length,
    hash: h.toString(16).padStart(8, '0'),
  };
}
