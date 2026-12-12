// @vitest-environment node
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// W08-21: the Blueprint's world dims through its own flag. The kit's `glass-dimmed` utility has
// `[data-dimmed='strong'] > *`, and Chrome keys attribute invalidation by name, so toggling `data-dimmed`
// on any element restyles its whole subtree: on the world, ~10,000 elements and 25 to 30 ms a focus.

const web = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p: string) => readFileSync(join(web, p), 'utf8');

describe('the Blueprint dim flag (W08-21)', () => {
  it('the kit rule that makes data-dimmed a whole-subtree invalidation is still there (else this guard can go)', () => {
    expect(read('src/styles/glass-base.css')).toMatch(/&\[data-dimmed='strong'\] > \*/);
  });

  it('the Blueprint never sets or styles data-dimmed; the world uses data-bp-dimmed', () => {
    const canvas = read('src/modules/blueprint/canvas.tsx');
    const css = read('src/modules/blueprint/blueprint.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(canvas).not.toMatch(/['"]data-dimmed['"]/);
    expect(css).not.toMatch(/\[data-dimmed/);
    expect(canvas).toMatch(/set\(world, 'data-bp-dimmed', focused\)/);
    expect(css).toMatch(/\.bp-world\[data-bp-dimmed\] \{/);
  });

  it('a focus writes per-node data-dim only for search (the world layer dims the rest)', () => {
    const canvas = read('src/modules/blueprint/canvas.tsx');
    expect(canvas).toMatch(/const dimNode = \(id: string\) => !focused && !!search && !search\.has\(id\);/);
  });

  it('the top bar takes the unfrosted chrome face on the Blueprint (the map never passes under it)', () => {
    const css = read('src/modules/blueprint/blueprint.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(read('src/modules/blueprint/screen.tsx')).toMatch(/root\.setAttribute\('data-bp-screen', ''\)/);
    expect(css).not.toMatch(/body:has\([^)]*\) \[data-slot='app-topbar'\]/);
    expect(css).toMatch(/:root\[data-bp-screen\] \[data-slot='app-topbar'\] \{\s*-webkit-backdrop-filter: none;\s*backdrop-filter: none;\s*\}/);
  });

  it('no :has() in the Blueprint CSS: the chat bar is hidden through the same root flag', () => {
    const css = read('src/modules/blueprint/blueprint.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/:has\(/);
    expect(css).toMatch(/:root\[data-bp-screen\] \[data-fos-chat-bar\] \{\s*display: none;\s*\}/);
  });
  it('no :hover rule ends in a universal: its invalidation would restyle the whole world on any hover change (CR37)', () => {
    const css = read('src/modules/blueprint/blueprint.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors = [...css.matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1].split(',').map((x) => x.trim()));
    expect(selectors.filter((x) => x.includes(':hover') && /(^|[\s>+~])\*$/.test(x))).toEqual([]);
    expect(css).toMatch(/\.bp-node \.bp-avatar \.fav \* \{\s*animation-play-state: var\(--bp-fav-play, paused\) !important;\s*\}/);
    expect(css).toMatch(/\.bp-node:hover \{\s*--bp-fav-play: running;\s*\}/);
  });
});
