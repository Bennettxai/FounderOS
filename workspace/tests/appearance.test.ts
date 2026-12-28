import { afterEach, expect, test, vi } from 'vitest';
import { appearanceTokens, applyAppearance, createAppearance } from '../src/renderer/shell/appearance';
import { terminalTheme, TERMINAL_OPTIONS, TERMINAL_THEME } from '../src/renderer/terminal/theme';

afterEach(() => { vi.unstubAllGlobals(); });

test('shade survives restart independently of the existing transparency choice', () => {
  const saved = new Map([['founderos.window.transparency', '0']]);
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) };
  const state = createAppearance(storage);
  expect(state.getState()).toEqual({ shade: 100, transparency: 0 });
  state.setState({ shade: 0 });
  expect(saved.get('founderos.window.shade')).toBe('0');
  expect(createAppearance(storage).getState()).toEqual({ shade: 0, transparency: 0 });
  state.setState({ shade: 37, transparency: 40 });
  expect(createAppearance(storage).getState()).toEqual({ shade: 37, transparency: 40 });
  for (const bad of ['-1', '1.5', '101', '', '0x20', 'NaN']) {
    saved.set('founderos.window.shade', bad);
    expect(createAppearance(storage).getState()).toEqual({ shade: 100, transparency: 40 });
  }
});

test('built-in wallpapers survive relaunch by ID without trusting arbitrary image locations', () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) };
  const key = 'founderos.window.photo';
  for (const id of ['pandemonium', 'roman-triumph']) {
    saved.set(key, JSON.stringify(id));
    const state = createAppearance(storage);
    const photo = state.getState().photo;
    expect(photo?.src).toContain(id + '.webp');
    state.setState({ photo: undefined });
    expect(createAppearance(storage).getState().photo).toBeUndefined();
    state.setState({ photo });
    expect(saved.get(key)).toBe(JSON.stringify(id));
  }
  saved.set(key, JSON.stringify('https://example.com/pandemonium.webp'));
  expect(createAppearance(storage).getState().photo).toBeUndefined();
});

test('blocked storage leaves both controls usable for this session', () => {
  const denied = () => { throw new Error('storage disabled'); };
  const state = createAppearance({ getItem: denied, setItem: denied });
  expect(state.getState()).toEqual({ shade: 100, transparency: 20 });
  state.setState({ shade: 65, transparency: 10 });
  expect(state.getState()).toEqual({ shade: 65, transparency: 10 });
});

test('a full preferences store warns about a session-only photo and clears the warning on a successful retry', () => {
  const saved = new Map<string, string>();
  let full = true;
  const state = createAppearance({
    getItem: key => saved.get(key) ?? null,
    setItem(key, value) {
      if (full && key === 'founderos.window.photo') throw new Error('Quota exceeded');
      saved.set(key, value);
    },
  });
  const photo = { src: 'data:image/jpeg;base64,/9j/AA==', color: '#ff9760' };
  state.setState({ photo });
  expect(state.getState()).toMatchObject({ photo, photoUnsaved: true });
  state.setState({ shade: 19 });
  expect(saved.get('founderos.window.shade')).toBe('19');
  full = false;
  state.setState({ photo: { ...photo } });
  expect(state.getState().photoUnsaved).toBe(false);
  expect(JSON.parse(saved.get('founderos.window.photo')!)).toEqual(photo);
});

function channels(hex: string) {
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
}

function luminance(color: string | number[]) {
  return (typeof color === 'string' ? channels(color) : color).reduce((sum, value, i) => {
    const c = value / 255;
    return sum + [.2126, .7152, .0722][i]! * (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
  }, 0);
}

function windowColors() {
  const values = new Map<string, string>();
  const root = { dataset: { ground: '' }, style: { setProperty: values.set.bind(values) }, toggleAttribute() {} };
  vi.stubGlobal('document', { documentElement: root });
  return { root, values };
}

test('a custom accent overrides the photo, and clearing either never resets the sliders', () => {
  const saved = new Map([['founderos.window.transparency', '58']]);
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) };
  const store = createAppearance(storage);
  expect(store.getState().transparency).toBe(50);
  const photo = { src: 'data:image/jpeg;base64,/9j/AA==', color: '#ff9760' };
  store.setState({ shade: 84, transparency: 31, photo });
  const colored = appearanceTokens(store.getState());
  expect(colored.ground).not.toBe(appearanceTokens({ shade: 84, transparency: 31 }).ground);
  expect(channels(colored.accent)[0]!).toBeGreaterThan(channels(colored.accent)[2]!);
  expect(JSON.stringify(colored)).not.toContain('data:');
  store.setState({ color: '#10c8f0' });
  const restored = createAppearance(storage);
  expect(restored.getState()).toEqual({ shade: 84, transparency: 31, photo, color: '#10c8f0' });
  const override = appearanceTokens(restored.getState());
  expect(channels(override.accent)[2]!).toBeGreaterThan(channels(override.accent)[0]!);
  expect(terminalTheme(84, 31, '#10c8f0').cursor).toBe(override.accent);
  const { values } = windowColors();
  applyAppearance({ shade: 84, transparency: 31 });
  const standardCard = values.get('--g-card-2');
  applyAppearance(restored.getState());
  expect(values.get('--g-accent')).toBe(override.accent);
  expect(values.get('--g-accent-rgb')).toBe(channels(override.accent).join(', '));
  expect(values.get('--g-bg')).toBe(override.ground);
  expect(values.get('--g-card-2')).not.toBe(standardCard);
  expect(values.get('--g-badge')).toContain('var(--g-accent)');
  restored.setState({ color: undefined });
  expect(appearanceTokens(restored.getState())).toEqual(colored);
  restored.setState({ photo: undefined });
  expect(createAppearance(storage).getState()).toEqual({ shade: 84, transparency: 31 });
  expect([...saved.values()].join('')).not.toContain(photo.src);
  applyAppearance(restored.getState());
  expect(values.get('--g-accent')).toBe('#9fc6ff');
  expect(values.get('--g-badge')).toBe('');
  expect(values.get('--g-card-2')).toBe(standardCard);
});

test('only bounded local JPEG data and hex colors survive a preferences reload', () => {
  for (const src of ['https://example.com/', 'file:///private', 'data:image/svg+xml;base64,AAAA',
    'data:image/jpeg;base64,/9j/;url(evil)', 'data:image/jpeg;base64,/9j/' + 'A'.repeat(2_000_000)]) {
    const saved = new Map([['founderos.window.color', '#344122;url(evil)'], ['founderos.window.photo', JSON.stringify({ src, color: '#eeeeee' })]]);
    const state = createAppearance({ getItem: key => saved.get(key) ?? null, setItem() {} }).getState();
    expect(state).toEqual({ shade: 100, transparency: 20 });
  }
});

test('arbitrary wallpaper colors keep navigation and accent button text readable over both desktop extremes', () => {
  for (const color of ['#000000', '#ffffff', '#ffff00', '#0000ff', '#f40000', '#00ffff', '#ff00ff', '#00ff00']) {
    for (const transparency of [0, 10, 20, 30, 40, 50]) for (let shade = 0; shade <= 100; shade++) {
      const { light, ground, accent, ink, muted, dim, tint } = appearanceTokens({ shade, transparency, color });
      const accentRGB = channels(accent);
      const bg = luminance(channels(ground).map((base, i) => {
        const veil = base + ((light ? 0 : 255) - base) * transparency / 100;
        const surface = veil + (accentRGB[i]! - veil) * (light ? .12 : .09);
        return surface + ((light ? 255 : 0) - surface) * tint / 100;
      }));
      for (const token of [ink, muted, dim]) {
        const fg = luminance(token);
        expect((Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05), [color, token, shade, transparency].join('/')).toBeGreaterThanOrEqual(4.5);
      }
      const fill = luminance(accentRGB) + .05;
      expect(light ? 1.05 / fill : fill / .05).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test('each step darkens the ground and all three text levels stay legible across the midpoint', () => {
  const { root, values } = windowColors();
  let previous = 1;
  for (let shade = 0; shade <= 100; shade++) {
    applyAppearance({ shade, transparency: 20 });
    expect(root.dataset.ground).toBe(shade < 50 ? 'white' : 'black');
    expect(values.get('--window-shade')).toBe(shade + '%');
    expect(values.get('--window-transparency')).toBe('20%');
    const bg = luminance(values.get('--g-bg')!);
    expect(bg).toBeLessThan(previous);
    previous = bg;
    for (const token of ['--g-ink', '--g-muted', '--g-dim']) {
      const fg = luminance(values.get(token)!);
      expect((Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05), token + ' at ' + shade).toBeGreaterThanOrEqual(4.5);
    }
  }
  expect(values.get('--g-bg')).toBe('#030304');
  expect(values.get('--g-ink')).toBe('#ecf2fa');
});

test('at either end of the shade dial, opening the glass reveals more of the desktop at every step', () => {
  const { values } = windowColors();
  for (const shade of [0, 100]) {
    let previous = 0;
    for (let transparency = 1; transparency <= 60; transparency++) {
      applyAppearance({ shade, transparency });
      const through = transparency * (1 - parseFloat(values.get('--reading-tint')!) / 100);
      expect(through).toBeGreaterThan(previous);
      if (transparency === 40) expect(through).toBeGreaterThanOrEqual(34);
      previous = through;
    }
    expect(previous).toBeGreaterThanOrEqual(40);
  }
});

test('navigation labels retain contrast over a white desktop in dark mode and a black desktop in light mode', () => {
  const { values } = windowColors();
  for (let transparency = 0; transparency <= 60; transparency++) {
    for (let shade = 0; shade <= 100; shade++) {
      applyAppearance({ shade, transparency });
      const light = shade < 50;
      const desktop = light ? 0 : 255;
      const tint = parseFloat(values.get('--reading-tint') ?? '0') / 100;
      const bg = luminance(channels(values.get('--g-bg')!).map((base, i) => {
        const veil = base + (desktop - base) * transparency / 100;
        // At the strongest point of the glass kit's upper accent gradient.
        const accent = (light ? [58, 111, 196] : [159, 198, 255])[i]!;
        const surface = veil + (accent - veil) * (light ? .12 : .09);
        return surface + (255 - desktop - surface) * tint;
      }));
      for (const token of ['--g-ink', '--g-muted', '--g-dim']) {
        const fg = luminance(values.get(token)!);
        expect((Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05), `${token} at ${shade} / ${transparency}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  }
});

test('xterm checks ANSI contrast against the brightest dark glass or darkest light glass', () => {
  const { values } = windowColors();
  for (const shade of [0, 16, 38, 49, 50, 56, 70, 88, 100]) for (const transparency of [1, 20, 40, 60]) {
    applyAppearance({ shade, transparency });
    const light = shade < 50;
    const tint = parseFloat(values.get('--reading-tint')!) / 100;
    const bg = luminance(channels(values.get('--g-bg')!).map((base, i) => {
      const veil = base + ((light ? 0 : 255) - base) * transparency / 100;
      const accent = (light ? [58, 111, 196] : [159, 198, 255])[i]!;
      const surface = veil + (accent - veil) * (light ? .12 : .09);
      return surface + ((light ? 255 : 0) - surface) * tint;
    }));
    const reference = luminance(terminalTheme(shade, transparency).background!);
    expect(light ? bg - reference : reference - bg).toBeGreaterThanOrEqual(-.002);
    expect(Math.abs(bg - reference)).toBeLessThan(.04);
  }
});

test('opaque terminals keep their ANSI contrast and original palettes', () => {
  for (const shade of [0, 100]) {
    const theme = terminalTheme(shade);
    const bg = luminance(theme.background!);
    for (const name of ['red', 'brightRed', 'blue', 'green', 'yellow', 'magenta', 'cyan'] as const) {
      const fg = luminance(theme[name]!);
      expect((Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05), name + ' at ' + shade).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test('the white corner light and card tint fade toward neutral before the ink changes sides', () => {
  const { values } = windowColors();
  const alpha = (token: string) => parseFloat(values.get(token)?.split(',').at(-1) ?? '1');
  for (const shade of [49, 50]) {
    applyAppearance({ shade, transparency: 20 });
    expect(alpha('--gl-pool-bottom')).toBeLessThan(.03);
    expect(alpha('--g-card-2')).toBeLessThan(.2);
  }
  applyAppearance({ shade: 0, transparency: 20 });
  expect(alpha('--gl-pool-bottom')).toBeCloseTo(.9);
  expect(alpha('--g-card-2')).toBeCloseTo(.64);
  applyAppearance({ shade: 100, transparency: 20 });
  expect(alpha('--gl-pool-bottom')).toBeCloseTo(.05);
  expect(alpha('--g-card-2')).toBeCloseTo(.52);
});

test('xterm keeps Ember on dark glass and changes its cursor, ink and ANSI colors on light glass', () => {
  expect(TERMINAL_OPTIONS.minimumContrastRatio).toBeGreaterThanOrEqual(4.5);
  expect(terminalTheme(100)).toBe(TERMINAL_THEME);
  expect(terminalTheme(50)).toBe(TERMINAL_THEME);
  const light = terminalTheme(0);
  expect(terminalTheme(49)).toBe(light);
  for (const name of ['foreground', 'cursor', 'green', 'yellow', 'red', 'blue', 'magenta', 'cyan'] as const) {
    expect((luminance(light.background!) + .05) / (luminance(light[name]!) + .05), name).toBeGreaterThanOrEqual(4.5);
  }
});
