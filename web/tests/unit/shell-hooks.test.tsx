import { readFileSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render } from '@testing-library/react';
import { Home } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { AppShell } from '@/components/app-shell';
import { AppearanceProvider } from '@/components/ui/appearance';

// W02-07: styles/shell.css finds the top bar, the sidebar and its header by
// the kit's own data-slot hooks. If an installed kit version stops rendering
// one, the drag region and the traffic-light inset would silently vanish;
// this fails instead.

const shellCss = readFileSync(resolvePath(dirname(fileURLToPath(import.meta.url)), '../../src/styles/shell.css'), 'utf8');

describe('the kit hooks shell.css relies on', () => {
  it('AppShell renders app-topbar, sidebar-inner, sidebar-header, sidebar and sidebar-inset', () => {
    window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
    const { container } = render(
      <AppearanceProvider>
        <AppShell brand={{ name: 'FounderOS' }} activeId="home" nav={[{ items: [{ id: 'home', label: 'Home', icon: Home, href: '/' }] }]}>
          <p>body</p>
        </AppShell>
      </AppearanceProvider>,
    );
    for (const slot of ['app-topbar', 'sidebar-inner', 'sidebar-header', 'sidebar', 'sidebar-inset']) {
      expect(container.querySelector(`[data-slot="${slot}"]`), slot).not.toBeNull();
    }
    // The header sits directly in the inner slab, as the drag selector expects.
    expect(container.querySelector('[data-slot="sidebar-inner"] > [data-slot="sidebar-header"]')).not.toBeNull();
    // The collapsed state is on the sidebar, a sibling before the inset.
    const sidebar = container.querySelector('[data-slot="sidebar"]')!;
    expect(sidebar.hasAttribute('data-state')).toBe(true);
    expect(sidebar.parentElement!.querySelector(':scope > [data-slot="sidebar"] ~ [data-slot="sidebar-inset"]')).not.toBeNull();
  });

  it('shell.css uses only those hooks', () => {
    const slots = new Set([...shellCss.matchAll(/data-slot='([^']+)'/g)].map((m) => m[1]));
    expect([...slots].sort()).toEqual(['app-topbar', 'sidebar', 'sidebar-header', 'sidebar-inner', 'sidebar-inset']);
  });
});
