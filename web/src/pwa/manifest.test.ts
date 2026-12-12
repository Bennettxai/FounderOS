import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildManifest, groundColours, headTags, MANIFEST_ICONS } from './manifest';

// W14-17: the manifest's fields (W14 §4.4) and its colours from the kit's tokens.

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../styles/glass-base.css'), 'utf8');
const pub = resolve(here, '../../public');

function pngSize(file: string): string {
  const b = readFileSync(file);
  return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
}

describe('manifest', () => {
  it('colours equal tokens', () => {
    const c = groundColours(css);
    // The values the kit declares for --g-bg on the Grey (default) and White grounds, read independently.
    const grey = /:root,\s*:root\[data-ground\]\s*\{[^}]*--g-bg:\s*([^;]+);/.exec(css)?.[1]?.trim();
    const white = /:root\[data-ground='white'\]\s*\{[^}]*--g-bg:\s*([^;]+);/.exec(css)?.[1]?.trim();
    expect(grey).toBeTruthy();
    expect(white).toBeTruthy();
    expect(c).toEqual({ dark: grey, light: white });
    const m = buildManifest(c);
    expect(m.theme_color).toBe(grey);
    expect(m.background_color).toBe(grey);
    const metas = headTags(c).filter((t) => t.attrs.name === 'theme-color');
    expect(metas.map((t) => t.attrs.content)).toEqual([grey, white]);
  });

  it('required fields', () => {
    const m = buildManifest(groundColours(css));
    expect(m).toMatchObject({ id: '/', name: 'FounderOS', short_name: 'FounderOS', start_url: '/', scope: '/', display: 'standalone' });
    expect(m.shortcuts.map((s) => [s.name, s.url])).toEqual([
      ['New idea', '/capture'],
      ['Approvals', '/approvals'],
    ]);
    expect(m.icons.map((i) => [i.src, i.sizes, i.purpose])).toEqual([
      ['/icon-192.png', '192x192', 'any'],
      ['/icon-512.png', '512x512', 'any'],
      ['/icon-maskable-512.png', '512x512', 'maskable'],
    ]);
    // Each icon is W02's generated file, at its stated size.
    for (const i of MANIFEST_ICONS) expect(pngSize(resolve(pub, i.src.slice(1))), i.src).toBe(i.sizes);
    // Upstream's push payload names these two at the root (webpush_service.go:179-180).
    expect(existsSync(resolve(pub, 'icon-192.png'))).toBe(true);
    expect(pngSize(resolve(pub, 'badge-72.png'))).toBe('72x72');
    expect(pngSize(resolve(pub, 'apple-touch-icon.png'))).toBe('180x180');
  });

  it('index.html keeps viewport-fit=cover for the safe areas', () => {
    const html = readFileSync(resolve(here, '../../index.html'), 'utf8');
    expect(html).toMatch(/<meta name="viewport" content="[^"]*viewport-fit=cover/);
  });
});
