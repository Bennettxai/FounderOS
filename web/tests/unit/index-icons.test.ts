import { readFileSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// W02-04: index.html links the favicon set and the apple-touch icon that
// desktop/scripts/generate-icons.js writes into web/public (W02-02).

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(resolvePath(here, '../../index.html'), 'utf8');
const head = html.slice(html.indexOf('<head>'), html.indexOf('</head>'));

function links() {
  const out: Record<string, string>[] = [];
  for (const m of head.matchAll(/<link\b([^>]*)\/?>/g)) {
    const attrs: Record<string, string> = {};
    for (const a of m[1]!.matchAll(/([a-z-]+)="([^"]*)"/g)) attrs[a[1]!] = a[2]!;
    out.push(attrs);
  }
  return out;
}

describe('index.html icon links', () => {
  it('links exactly the four icons, with their paths and sizes', () => {
    const icons = links().filter((l) => l.rel === 'icon' || l.rel === 'apple-touch-icon');
    expect(icons).toEqual([
      { rel: 'icon', href: '/favicon.ico', sizes: '16x16 32x32 48x48' },
      { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/favicon-32.png' },
      { rel: 'icon', type: 'image/png', sizes: '16x16', href: '/favicon-16.png' },
      { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' },
    ]);
  });

  it('every linked icon exists in web/public, where Vite copies it to the build root', () => {
    for (const l of links().filter((x) => x.rel === 'icon' || x.rel === 'apple-touch-icon')) {
      expect(() => readFileSync(resolvePath(here, '../../public', l.href!.slice(1))), l.href).not.toThrow();
    }
  });
});
