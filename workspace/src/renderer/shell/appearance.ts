import { createStore } from 'zustand/vanilla';
import { browserStorage, type PrefsStorage } from '../terminal/panel/panel-prefs';
import { isColor, readPhoto, type ThemePhoto } from './theme-photo';
import { wallpapers } from '../../../../web/wallpapers';

export const defaults = { shade: 100, transparency: 20 };
export const limits = { shade: 100, transparency: 50 };
type Appearance = typeof defaults & { color?: string; photo?: ThemePhoto; photoUnsaved?: boolean };

function read(key: keyof typeof defaults, value: string | null) {
  // Older builds allowed 60%. Retain those users' clearest possible setting.
  if (key === 'transparency' && value && /^(?:5[1-9]|60)$/.test(value)) return limits.transparency;
  return value && /^(?:\d{1,2}|100)$/.test(value) && Number(value) <= limits[key] ? Number(value) : defaults[key];
}

export function readTransparency(value: string | null) {
  return read('transparency', value);
}

export function createAppearance(storage: PrefsStorage | null) {
  function saved(key: keyof Appearance) {
    try { return storage?.getItem('founderos.window.' + key) ?? null; }
    catch { return null; }
  }
  const color = saved('color');
  const store = createStore<Appearance>(() => ({
    shade: read('shade', saved('shade')),
    transparency: readTransparency(saved('transparency')),
    color: isColor(color) ? color : undefined,
    photo: readPhoto(saved('photo')),
  }));
  store.subscribe((next, before) => {
    for (const key of ['shade', 'transparency', 'color'] as const) {
      if (before[key] === next[key]) continue;
      try { storage?.setItem('founderos.window.' + key, String(next[key] ?? '')); }
      catch { /* Keep the choice for this window. */ }
    }
    if (before.photo !== next.photo) {
      let unsaved = !storage;
      const preset = wallpapers.find(item => item.src === next.photo?.src);
      try { storage?.setItem('founderos.window.photo', next.photo ? JSON.stringify(preset?.id ?? next.photo) : ''); }
      catch { unsaved = true; }
      if (unsaved !== !!next.photoUnsaved) store.setState({ photoUnsaved: unsaved });
    }
  });
  return store;
}

export const appearance = createAppearance(browserStorage());

export function isLight(shade: number) {
  return shade < 50;
}

function shadeDepth(shade: number) {
  return isLight(shade) ? (49 - shade) / 49 : (shade - 50) / 50;
}

export function applyTransparency(percent = appearance.getState().transparency) {
  const root = document.documentElement;
  root.style.setProperty('--window-transparency', percent + '%');
  root.toggleAttribute('data-window-translucent', percent > 0);
}

function blend(from: number[], to: number[], t: number) {
  return from.map((c, i) => c + (to[i]! - c) * t);
}

function hex(rgb: number[]) {
  return '#' + rgb.map(c => Math.round(c).toString(16).padStart(2, '0')).join('');
}

function channels(value: string) {
  return [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16));
}

// Keep the selected hue, lifting dark accents or shading bright ones so
// buttons remain legible against the kit's black or white foreground.
function accentFor(light: boolean, color?: string) {
  if (!color) return light ? [58, 111, 196] : [159, 198, 255];
  const source = channels(color);
  const end = light ? [0, 0, 0] : [255, 255, 255];
  for (let i = 0; i < 20; i++) {
    const rgb = blend(source, end, i / 20).map(Math.round);
    const [r, g, b] = rgb.map(channel => {
      const c = channel / 255;
      return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
    });
    const luminance = .2126 * r! + .7152 * g! + .0722 * b!;
    if (light ? luminance <= .175 : luminance >= .32) return rgb;
  }
  return end;
}

function glass(shade: number, transparency: number, color?: string) {
  const light = isLight(shade);
  const depth = shadeDepth(shade);
  const accent = accentFor(light, color);
  const neutral = blend([232, 232, 235], [3, 3, 4], shade / 100);
  const ground = blend(neutral, accent, color ? .07 * depth : 0).map(Math.round);
  // Neutral grey needs more contrast than either end of the shade control.
  const edgeTint = Math.max(.3 * transparency, transparency - 28) + (color ? .12 * transparency : 0);
  const tint = (10 + .75 * transparency) * (1 - depth) + edgeTint * depth;
  return { light, depth, ground, tint, accent };
}

// Give xterm's contrast correction the worst-case backdrop instead of painting
// a second dark or white layer over the whole terminal.
export function terminalBackdrop(shade: number, transparency: number, color?: string) {
  const { light, ground, tint, accent } = glass(shade, transparency, color);
  const black = [0, 0, 0], white = [255, 255, 255];
  const veil = blend(ground, light ? black : white, transparency / 100);
  const glow = blend(veil, accent, light ? .12 : .09);
  return hex(blend(glow, light ? white : black, tint / 100).map(light ? Math.floor : Math.ceil));
}

// Only these scalar tokens may cross into embedded apps. The photo stays local.
export function appearanceTokens({ shade, transparency, color, photo }: Appearance = appearance.getState()) {
  const { light, depth, ground, tint, accent } = glass(shade, transparency, color ?? photo?.color);
  // At mid-grey even secondary labels need full black or white to retain 4.5:1 contrast.
  const ink = light ? [0, 0, 0] : [255, 255, 255];
  const secondary = depth * (1 - Math.min(transparency, 46) / 52) * (color || photo ? .72 : 1);
  return {
    light, shade, transparency, tint, ground: hex(ground), accent: hex(accent),
    dashboardBlue: light ? '#3a6fc4' : '#9fc6ff',
    ink: hex(blend(ink, light ? [29, 29, 31] : [236, 242, 250], depth)),
    muted: hex(blend(ink, light ? [75, 75, 83] : [168, 178, 193], secondary)),
    dim: hex(blend(ink, light ? [90, 90, 95] : [121, 129, 144], secondary)),
  };
}

export function applyAppearance(state = appearance.getState()) {
  const root = document.documentElement;
  const { light, shade, transparency, tint, ground, accent, dashboardBlue, ink, muted, dim } = appearanceTokens(state);
  const depth = shadeDepth(shade);
  const tinted = !!(state.color || state.photo);
  root.dataset.ground = light ? 'white' : 'black';
  root.toggleAttribute('data-theme-photo-active', !!state.photo);
  root.style.setProperty('--window-shade', shade + '%');
  root.style.setProperty('--g-bg', ground);
  root.style.setProperty('--dashboard-blue', dashboardBlue);
  root.style.setProperty('--g-accent', accent);
  root.style.setProperty('--g-accent-rgb', channels(accent).join(', '));
  root.style.setProperty('--g-badge', tinted ? 'color-mix(in srgb, var(--g-accent) 70%, var(--g-ink))' : '');
  root.style.setProperty('--g-accent-2', tinted ? 'color-mix(in srgb, var(--g-accent) 75%, var(--g-bg))' : '');
  root.style.setProperty('--g-ink', ink);
  root.style.setProperty('--g-muted', muted);
  root.style.setProperty('--g-dim', dim);
  root.style.setProperty('--gl-pool-bottom', light ? `rgba(255, 255, 255, ${.9 * depth})` : `rgba(var(--g-accent-rgb), ${.05 * depth})`);
  const card = light ? [255, 255, 255] : [30, 30, 35];
  const surface = tinted ? blend(card, channels(accent), .075).map(Math.round) : card;
  root.style.setProperty('--g-card-2', `rgba(${surface.join(', ')}, ${.14 + (light ? .5 : .38) * depth})`);
  root.style.setProperty('--reading-tint', tint + '%');
  applyTransparency(transparency);
}
