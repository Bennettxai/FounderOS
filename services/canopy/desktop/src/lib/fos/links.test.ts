// @vitest-environment jsdom
// FounderOS patch (a), W13-22: root-absolute links follow paths.base.
import { describe, expect, it } from 'vitest';
import { startBaseLinks } from './links.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('base links', () => {
  it('prefixes existing, added and changed anchors once', async () => {
    document.body.innerHTML =
      '<a id="a" href="/sessions">s</a><a id="b" href="/canopy/runtimes">r</a><a id="c" href="https://x.example/">x</a><a id="d" href="#top">t</a>';
    const stop = startBaseLinks(document.body);
    expect(document.getElementById('a')?.getAttribute('href')).toBe('/canopy/sessions');
    expect(document.getElementById('b')?.getAttribute('href')).toBe('/canopy/runtimes');
    expect(document.getElementById('c')?.getAttribute('href')).toBe('https://x.example/');
    expect(document.getElementById('d')?.getAttribute('href')).toBe('#top');

    const added = document.createElement('div');
    added.innerHTML = '<a id="e" href="/workspaces/one">w</a>';
    document.body.appendChild(added);
    document.getElementById('a')?.setAttribute('href', '/settings');
    await tick();
    expect(document.getElementById('e')?.getAttribute('href')).toBe('/canopy/workspaces/one');
    expect(document.getElementById('a')?.getAttribute('href')).toBe('/canopy/settings');
    stop();
  });
});
