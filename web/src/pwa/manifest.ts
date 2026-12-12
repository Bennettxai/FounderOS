/**
 * The web app manifest (W14-17, spec/v2/workstreams/W14-mobile.md §4.4),
 * generated at build time by vite.config.ts. Its colours come from the kit's
 * tokens in src/styles/glass-base.css (the ground's --g-bg), so no colour is
 * typed by hand: the default ground (Grey, dark) for the manifest, and both
 * grounds for index.html's theme-color metas.
 *
 * Pure functions over the stylesheet's text, so vitest and the Vite config
 * call the same code.
 */

export type GroundColours = { dark: string; light: string };

/** The value of `--name` declared in the first rule whose selector list matches exactly. */
function tokenIn(css: string, selector: string, name: string): string | null {
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = rule.exec(flat); m; m = rule.exec(flat)) {
    const selectors = m[1]!
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (selectors.join(',') !== selector) continue;
    const decl = new RegExp(`(?:^|;)\\s*${name.replace(/[-]/g, '\\-')}\\s*:\\s*([^;]+)`).exec(m[2]!);
    if (decl) return decl[1]!.trim();
  }
  return null;
}

/** The two ground colours: Grey (the default, dark) and White (light). */
export function groundColours(css: string): GroundColours {
  const dark = tokenIn(css, ':root,:root[data-ground]', '--g-bg');
  const light = tokenIn(css, ":root[data-ground='white']", '--g-bg');
  if (!dark || !light) throw new Error('manifest: --g-bg is missing from the kit stylesheet (src/styles/glass-base.css)');
  return { dark, light };
}

export type ManifestIcon = { src: string; sizes: string; type: string; purpose?: string };
export type ManifestShortcut = { name: string; short_name: string; url: string; icons: ManifestIcon[] };

export type WebAppManifest = {
  id: string;
  name: string;
  short_name: string;
  description: string;
  start_url: string;
  scope: string;
  display: 'standalone';
  orientation: 'portrait';
  theme_color: string;
  background_color: string;
  icons: ManifestIcon[];
  shortcuts: ManifestShortcut[];
};

/** The icon set W02-02 generates into web/public (CR15). */
export const MANIFEST_ICONS: ManifestIcon[] = [
  { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
];

export function buildManifest(colours: GroundColours): WebAppManifest {
  const icon = [MANIFEST_ICONS[0]!];
  return {
    id: '/',
    name: 'FounderOS',
    short_name: 'FounderOS',
    description: 'Your business, on your phone: approvals, chats, notifications and ideas.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    theme_color: colours.dark,
    background_color: colours.dark,
    icons: MANIFEST_ICONS,
    shortcuts: [
      { name: 'New idea', short_name: 'New idea', url: '/capture', icons: icon },
      { name: 'Approvals', short_name: 'Approvals', url: '/approvals', icons: icon },
    ],
  };
}

/**
 * index.html's lines (W14 §4.4): a theme-color per scheme and the iOS Home
 * Screen metas. vite-plugin-pwa adds the manifest link itself, and
 * viewport-fit=cover is in index.html.
 */
export function headTags(colours: GroundColours): { tag: string; attrs: Record<string, string> }[] {
  return [
    { tag: 'meta', attrs: { name: 'theme-color', media: '(prefers-color-scheme: dark)', content: colours.dark } },
    { tag: 'meta', attrs: { name: 'theme-color', media: '(prefers-color-scheme: light)', content: colours.light } },
    { tag: 'meta', attrs: { name: 'apple-mobile-web-app-capable', content: 'yes' } },
    { tag: 'meta', attrs: { name: 'apple-mobile-web-app-title', content: 'FounderOS' } },
    { tag: 'meta', attrs: { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' } },
  ];
}
