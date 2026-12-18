import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { compile } from '@tailwindcss/node';
import { beforeAll, describe, expect, test } from 'vitest';
import { readTransparency } from '../src/renderer/shell/WindowTransparency';

/**
 * One window, two sets of components: ours, in FounderOS Glass (the vendored
 * kit plus Tailwind), and Paradev's UI in TERMINAL (Tailwind over Paradev's
 * tokens, pointed at the glass colours). src/renderer/index.css keeps them
 * from leaking into each other with cascade layers and one scope selector;
 * these tests hold that shape:
 *
 *   theme     Tailwind's own variables on :root (all namespaced)
 *   base      resets and tokens: preflight, the kit's document rules,
 *             Paradev's tokens under its scope, our document rules (glass.css)
 *   founderos   our own class-named styles: class selectors only
 *   utilities Tailwind's classes and the kit's glass recipes
 *
 * Unlayered CSS beats every layer. The only unlayered rules are the kit's:
 * its token blocks on :root and a few motion switches.
 */
const DESKTOP = join(__dirname, '..');
const RENDERER = join(DESKTOP, 'src', 'renderer');
const read = (...p: string[]) => readFileSync(join(RENDERER, ...p), 'utf8');
test('the atlas has a dark field and the tool groups are clickable through their overlay', () => {
  const css = read('styles.css');
  expect(css).toMatch(/\.atlas-tools\s*\{[^}]*pointer-events:\s*auto/);
  expect(css).toMatch(/\.memory-sky\s*\{[^}]*background/);
  // The projected ground is the only grid. Static dots slide against it during a pan.
  expect(css.match(/\.memory-sky\s*\{[^}]*\}/)?.[0]).not.toContain('radial-gradient(circle,');
});
test('department links move continuously and reduced motion can skip the transition', () => {
  const css = read('styles.css');
  expect(css).toContain('.orbit-change');
  expect(css).toContain('.orbit-map[data-static]');
});
test('the light shell darkens the white FounderOS marks without touching avatars', () => {
  expect(read('glass.css')).toMatch(/:root\[data-ground='white'\] \.founderos-mark\s*\{\s*filter: brightness\(0\.1/);
});
const noComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

function walk(dir: string, match: RegExp, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, match, out);
    else if (match.test(name)) out.push(full);
  }
  return out;
}

type Node = { prelude: string; body: string | null };

/** The rules at the top level of a stylesheet (or of a block's body): `prelude { body }` or `prelude;`. */
function topLevel(css: string): Node[] {
  const out: Node[] = [];
  const text = noComments(css);
  let depth = 0;
  let start = 0;
  let open = -1;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '{') {
      if (depth === 0) open = i;
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0) {
        out.push({ prelude: text.slice(start, open).trim(), body: text.slice(open + 1, i) });
        start = i + 1;
      }
    } else if (c === ';' && depth === 0) {
      const prelude = text.slice(start, i).trim();
      if (prelude) out.push({ prelude, body: null });
      start = i + 1;
    }
  }
  return out;
}

const layer = (nodes: Node[], name: string) => nodes.filter((n) => n.prelude === `@layer ${name}` && n.body !== null);
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const declared = (body: string) => [...body.matchAll(/(?:^|[;{}])\s*([\w-]+)\s*:/g)].map((m) => m[1]!);

/** Where Paradev's tokens and reset apply: its root class, and Radix's menus and tooltips, which mount on <body>. */
const SCOPE = ':where(.paradev, body > [data-radix-popper-content-wrapper])';

const KIT = join(DESKTOP, 'src', 'vendor', 'founderos-glass', 'styles');
const KIT_IMPORTS = ["@import '../vendor/founderos-glass/styles/glass-base.css'", "@import '../vendor/founderos-glass/styles/glass-motion.css'"];

/** A spread of the utilities the app uses, enough to make Tailwind emit every layer. */
const CANDIDATES = [
  'flex',
  'hidden',
  'border',
  'border-border',
  'bg-accent',
  'bg-background',
  'text-muted-foreground',
  'text-xs',
  'font-mono',
  'rounded-md',
  'size-7',
  'min-w-[260px]',
  'hover:bg-accent/60',
  'dark:bg-muted/35',
  'animate-in',
  'fade-in-0',
  'fade-edge-r',
  'group-hover:opacity-100',
  // the kit's recipes and tokens
  'glass-float',
  'glass-convex',
  'glass-on',
  'glass-enter',
  'glass-transition',
  'hover:glass-hl',
  'focus-visible:glass-focus',
  'rounded-nested',
  'text-cap',
  'text-g-ink',
  'bg-g-card-2',
];

const compileEntry = async () => compile(readFileSync(join(RENDERER, 'index.css'), 'utf8'), { base: RENDERER, onDependency: () => undefined });

let built = '';
let nodes: Node[] = [];

beforeAll(async () => {
  built = (await compileEntry()).build(CANDIDATES);
  nodes = topLevel(built);
});

describe('index.css: who is allowed to style what', () => {
  test('the Apps frame and address field do not cast shadows into neighboring surfaces', () => {
    const styles = layer(nodes, 'founderos').flatMap(n => topLevel(n.body!));
    for (const selector of ['.apps-view', '.apps-url', '.apps-bar .btn', '.apps-zoom', ".rail-item[aria-current='page']"]) {
      const rules = styles.filter(r => r.prelude.split(/,\s*/).includes(selector)).map(r => r.body).join('');
      expect(rules, selector).not.toBe('');
      expect(rules, selector).not.toMatch(/var\(--(?:g-shadow|gl-shade|gl-glow)/);
      if (selector.startsWith('.apps-') && selector !== '.apps-view') expect(rules, selector).toContain('var(--reading-tint)');
    }
  });

  test('the layer order is declared first: theme, base, founderos, components, utilities', () => {
    const first = topLevel(read('index.css'))[0];
    expect(first).toEqual({ prelude: '@layer theme, base, founderos, components, utilities', body: null });
  });

  test('every stylesheet comes in through index.css: ours in the founderos layer, then Paradev, the kit, and our overrides last', () => {
    const imports = topLevel(read('index.css'))
      .filter((n) => n.body === null && n.prelude.startsWith('@import'))
      .map((n) => squash(n.prelude));
    expect(imports).toEqual([
      "@import './styles.css' layer(founderos)",
      "@import './build/chat.css' layer(founderos)",
      "@import './paradev/paradev.css'",
      ...KIT_IMPORTS,
      "@import './glass.css'",
    ]);

    // Any other stylesheet of ours has to be imported there too, layered.
    const ours = walk(RENDERER, /\.css$/)
      .map((f) => relative(RENDERER, f))
      .filter((f) => f !== 'index.css' && f !== 'glass.css' && !f.startsWith('paradev'));
    expect(ours).toContain('styles.css');
    expect(ours).toContain('build/chat.css');
    for (const f of ours) expect(imports).toContain(`@import './${f}' layer(founderos)`);
  });

  test('glass.css, which is imported without a layer, puts everything it holds inside the base layer', () => {
    const top = topLevel(read('glass.css')).map((n) => squash(n.prelude));
    expect(top.filter((p) => !p.startsWith('@source '))).toEqual(['@layer base']);
    // BuildTab owns the sidebar toggle. Without scanning build, its start inset disappears.
    // Apps' Customize panel is written with the kit's classes, so apps is scanned too.
    expect(top.filter((p) => p.startsWith('@source '))).toEqual([
      "@source '../vendor/founderos-glass'",
      "@source './space'",
      "@source './shell'",
      "@source './build'",
      "@source './apps'",
      "@source './machines'",
    ]);
  });

  test('no component imports a stylesheet of ours on its own (it would land outside the layers and beat Tailwind)', () => {
    const stray: string[] = [];
    for (const file of walk(RENDERER, /\.tsx?$/)) {
      for (const m of readFileSync(file, 'utf8').matchAll(/import\s+['"](\.[^'"]*\.css)['"]/g)) {
        const who = relative(RENDERER, file);
        if (!(who === 'main.tsx' && m[1] === './index.css')) stray.push(`${who} imports ${m[1]}`);
      }
    }
    expect(stray).toEqual([]);
    expect(read('main.tsx')).toContain("import './index.css'");
  });

  test("Tailwind is loaded in parts, never whole: theme, utilities, and the reset once for the window and once under Paradev's scope", () => {
    const sources = [read('index.css'), read('glass.css'), read('paradev', 'paradev.css')].map(noComments).join('\n');
    expect(sources).not.toMatch(/@import\s+['"]tailwindcss['"]/);
    const top = [...topLevel(read('index.css')), ...topLevel(read('paradev', 'paradev.css'))].map((n) => squash(n.prelude));
    expect(top).toContain("@import 'tailwindcss/theme.css' layer(theme)");
    expect(top).toContain("@import 'tailwindcss/utilities.css' layer(utilities) source(none)");
    // Never at the top level, where it would be unlayered.
    expect(top.filter((p) => p.includes('preflight'))).toEqual([]);
    const inBase = layer(topLevel(read('glass.css')), 'base').flatMap((n) => topLevel(n.body!));
    expect(inBase.map((n) => squash(n.prelude))).toContain("@import 'tailwindcss/preflight.css'");
    expect(noComments(read('paradev', 'paradev.css'))).toContain("@import 'tailwindcss/preflight.css'");
  });

  test('the kit is vendored as written: its two stylesheets are the copyright holder\'s files, untouched by ours', () => {
    for (const file of ['glass-base.css', 'glass-motion.css']) {
      expect(readFileSync(join(KIT, file), 'utf8').slice(0, 400)).toContain('© 2026 Brody Glanville. All rights reserved.');
    }
  });
});

describe('the compiled stylesheet', () => {
  test("leaves outside the layers only the kit's rules: token blocks on :root and its motion switches", () => {
    const loose = nodes.filter((n) => !n.prelude.startsWith('@'));
    // Token blocks: custom properties and color-scheme, nothing that paints.
    const tokens = loose.filter((n) => n.prelude.startsWith(':root') && !/data-motion|data-ground-shift/.test(n.prelude));
    expect(tokens.length).toBeGreaterThan(5);
    for (const n of tokens) expect(declared(n.body!).filter((p) => !p.startsWith('--') && p !== 'color-scheme')).toEqual([]);
    // The rest is the kit's motion file: how often a light loops on a floating face, and reduced motion.
    const others = loose.filter((n) => !tokens.includes(n)).map((n) => squash(n.prelude));
    expect(others).toEqual([
      ":is([data-glass='chrome'], [data-glass='float']) :is(.glass-breathe, .glass-orbit)",
      ":is([data-glass='chrome'], [data-glass='float']) .glass-sweep::after",
      ":root[data-ground-shift][data-motion='full'] body, :root[data-ground-shift][data-motion='full'] body *",
      ":root[data-motion='reduced'] *, :root[data-motion='reduced'] *::before, :root[data-motion='reduced'] *::after",
      ":root[data-motion='reduced'] .glass-sweep-text",
    ]);
    // None of it is ours: the kit's two files hold every one of these selectors.
    const kit = squash(noComments(readFileSync(join(KIT, 'glass-base.css'), 'utf8') + readFileSync(join(KIT, 'glass-motion.css'), 'utf8')));
    for (const n of loose) expect(kit).toContain(squash(n.prelude).split(',')[0]!);

    const atRules = new Set(nodes.filter((n) => n.prelude.startsWith('@')).map((n) => n.prelude.split(/[\s(]/)[0]));
    expect([...atRules].sort()).toEqual(['@keyframes', '@layer', '@media', '@property']);
    const media = nodes.filter((n) => n.prelude.startsWith('@media')).map((n) => squash(n.prelude));
    expect(new Set(media)).toEqual(new Set(['@media (prefers-reduced-motion: reduce)']));
  });

  test('keeps our own rules in the founderos layer, and every one of them is a class selector', () => {
    const ours = layer(nodes, 'founderos');
    expect(ours.length).toBeGreaterThan(0);
    const rules = ours.flatMap((n) => topLevel(n.body!));
    expect(rules.length).toBeGreaterThan(60);
    // A bare element here (button, textarea, :root) would reach into Paradev's UI.
    const selectors = (list: Node[]): string[] =>
      list.flatMap((r) => {
        if (r.prelude.startsWith('@keyframes')) return [];
        if (r.prelude.startsWith('@media')) return selectors(topLevel(r.body!));
        return squash(r.prelude).split(/\s*,\s*/);
      });
    expect(selectors(rules).filter((sel) => !sel.startsWith('.'))).toEqual([]);
    // The chat's rules are in the same layer, after the app's.
    const all = ours.map((n) => n.body).join('\n');
    expect(all.indexOf('.chat-log-wrap')).toBeGreaterThan(all.indexOf('.app'));
  });

  test("leaves only namespaced variables on :root in the theme layer: Tailwind's and the kit's", () => {
    const rules = layer(nodes, 'theme').flatMap((n) => topLevel(n.body!));
    expect(new Set(rules.map((r) => squash(r.prelude)))).toEqual(new Set([':root, :host']));
    const names = rules.flatMap((r) => [...r.body!.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!));
    expect(names.length).toBeGreaterThan(3);
    const allowed = /^--(font|text|color|spacing|radius|container|default|animate|ease|shadow|blur|leading|tracking|font-weight)(-|$)/;
    expect(names.filter((n) => !allowed.test(n))).toEqual([]);
  });

  test("puts Paradev's reset and tokens under its scope, then points its colours at the glass tokens", () => {
    const rules = layer(nodes, 'base').flatMap((n) => topLevel(n.body!));
    const scopedRules = rules.filter((r) => squash(r.prelude) === SCOPE);
    expect(scopedRules.length).toBeGreaterThanOrEqual(2);
    const scoped = scopedRules.map((r) => r.body).join('\n');
    // Paradev's dark theme as written in its globals.css, with its reset nested in the scope.
    expect(scoped).toContain('--background: #151110');
    expect(scoped).toContain('--border: #2a2827');
    expect(squash(scoped)).toContain('*, ::after, ::before, ::backdrop, ::file-selector-button { box-sizing: border-box;');
    // Ours comes later in the same layer and scope, so it wins.
    expect(scoped.lastIndexOf('--background: transparent')).toBeGreaterThan(scoped.indexOf('--background: #151110'));
    expect(scoped.lastIndexOf('--border: var(--g-line)')).toBeGreaterThan(scoped.indexOf('--border: #2a2827'));
    expect(scoped.lastIndexOf('--popover: var(--gl-layer)')).toBeGreaterThan(scoped.indexOf('--popover:'));
  });

  test('keeps the page clear, so the see-through window shows: our html and body rules come after the kit\'s', () => {
    const rules = layer(nodes, 'base').flatMap((n) => topLevel(n.body!));
    const html = rules.filter((r) => squash(r.prelude) === 'html').map((r) => squash(r.body!));
    expect(html.findIndex((b) => b.includes('background: var(--g-bg)'))).toBeGreaterThanOrEqual(0);
    expect(html.at(-1)).toContain('background: transparent');
    const body = rules.filter((r) => squash(r.prelude) === 'body').map((r) => squash(r.body!));
    expect(body.at(-1)).toContain('background: transparent');
    // The veil over the desktop is a token, and .app paints it.
    const root = rules.filter((r) => squash(r.prelude) === ':root').map((r) => r.body).join('\n');
    expect(squash(root)).toContain(`--window-transparency: ${readTransparency(null)}%`);
    expect(squash(root)).toContain('--app-veil: color-mix(in srgb, var(--g-bg), transparent var(--window-transparency))');
    const reduced = rules.find((r) => r.prelude === '@media (prefers-reduced-transparency: reduce)');
    expect(squash(reduced?.body ?? '')).toContain(':root { --app-veil: var(--g-bg); }');
    expect(squash(reduced?.body ?? '')).toContain('[data-transparency-note] { display: block; }');
    expect(squash(built)).toMatch(/\.app \{[^}]*var\(--app-veil\)/);
  });

  test('a short Build window can scroll the theme controls without trapping the full Settings page', () => {
    const rules = layer(nodes, 'base').flatMap((n) => topLevel(n.body!));
    const popover = rules.find(r => r.prelude.includes('popover-content') && r.prelude.includes('[data-theme-settings]'));
    expect(squash(popover?.body ?? '')).toMatch(/max-height:[^;]*100dvh/);
    expect(squash(popover?.body ?? '')).toContain('overflow-y: auto');
  });

  test('allows the veil through Build and Terminal backgrounds only when transparency is enabled', () => {
    const rules = layer(nodes, 'base').flatMap((n) => topLevel(n.body!));
    const photo = rules.find((r) => r.prelude === '[data-window-photo]');
    expect(squash(photo?.body ?? '')).toContain('display: none');
    const enabled = rules.find((r) => r.prelude === '@media (prefers-reduced-transparency: no-preference)');
    const terminal = squash(enabled?.body ?? '');
    expect(terminal).toContain(':root[data-window-translucent] [data-window-photo]');
    expect(terminal).toContain('pointer-events: none');
    for (const target of ['[data-space-terminal]', "[data-pane-kind='terminal']", '.xterm-viewport', '.xterm-scrollable-element']) {
      expect(terminal).toContain(target);
    }
    expect(terminal).toContain(':root[data-window-translucent]');
    expect(terminal).toContain('background-color: transparent !important');
    expect(terminal).toContain('.xterm-rows { color: var(--g-ink) !important; }');
    expect(terminal).not.toContain('.term-host { background-color:');
    expect(terminal).toContain('[data-stack-pane]');
    expect(terminal).toContain('[data-tile-kind');
    expect(terminal).toContain('[data-space-world]:has([data-expanded])');
    expect(terminal).toContain('--gl-float-face: color-mix(in srgb, var(--reading-color) var(--reading-tint), transparent)');
    expect(terminal).not.toMatch(/opacity:|webview/);
  });

  test('photo highlights stay in vacant menu and canvas space, clear of expanded and stacked work', () => {
    const rules = layer(nodes, 'base').flatMap(n => topLevel(n.body!));
    const enabled = rules.find(r => r.prelude === '@media (prefers-reduced-transparency: no-preference)');
    const photo = topLevel(enabled?.body ?? '').find(r => r.prelude === ':root[data-window-translucent][data-theme-photo-active]');
    const highlights = topLevel(photo?.body ?? '');
    expect(photo?.body).toContain('[data-space]:not([data-columns]):not(:has([data-expanded]))::before');
    expect(photo?.body).toContain('[data-nav-gap]');
    // Keep the photo, without the dark vertical stripe or rings behind selected buttons.
    const tools = highlights.find(r => r.prelude.includes('[data-canvas-tools]') && r.prelude.includes('[data-space-controls]'))?.body ?? '';
    expect(tools).toContain('var(--window-photo)');
    expect(tools).not.toMatch(/to right|drop-shadow|text-shadow/);
    expect(photo?.body).not.toContain('drop-shadow');
    expect(photo?.body).not.toContain('--photo-controls: linear-gradient');
    expect(photo?.body).toContain('linear-gradient(var(--tool-face), var(--tool-face))');
  });

  test('the canvas toolbar marks selection without shadows or hover discs', () => {
    const rules = layer(nodes, 'base').flatMap(n => topLevel(n.body!));
    const flat = rules.find(r => r.prelude.includes('[data-space-controls]') && r.prelude.includes('[data-canvas-tools]'));
    expect(flat?.body).toContain('--gl-drop: transparent');
    expect(flat?.body).toContain('filter: none');
    expect(flat?.body).toContain('text-shadow: none');
    const tools = squash(rules.find(r => r.prelude === '[data-canvas-tools]')?.body ?? '');
    for (const token of ['drop', 'groove', 'shade']) expect(flat?.body).toContain(`--gl-${token}: transparent`);
    expect(squash(flat?.body ?? '')).toContain('button::after { display: none; }');
    expect(tools).toContain("[aria-pressed='true']::before");
    const bar = read('space', 'SpaceCanvas.tsx').split('data-canvas-tools role=')[1]!.split('</PopoverTrigger>')[0]!;
    expect(bar).not.toContain(':bg-g-accent');
    expect(bar).toContain('[&_button:hover]:bg-transparent');
    expect(bar).toContain('aria-pressed=true');
    expect(bar).toContain('focus-visible:glass-focus');
  });

  test('light glass also changes solid terminal margins and keeps the dark syntax palette on its own ground', () => {
    const base = layer(nodes, 'base').map(n => squash(n.body!)).join(' ');
    const light = base.indexOf(":root[data-ground='white'] :is([data-space-terminal], [data-pane-kind='terminal'])");
    expect(light).toBeGreaterThanOrEqual(0);
    expect(light).toBeLessThan(base.indexOf(':root[data-window-translucent]'));
    expect(base).toContain(':is([data-file-scroll], [data-diff-scroll]) { --background: #151110; --foreground: #eae8e6; --muted-foreground: #c5c2c0;');
  });

  test('the extra contrast tint covers reading surfaces while the canvas keeps its selected transparency', () => {
    const rules = layer(nodes, 'base').flatMap(n => topLevel(n.body!));
    const tint = rules.find(n => n.body?.includes('var(--reading-tint)'));
    for (const selector of ['[data-main-nav]', '[data-space-sidebar]', "[data-panel='terminal']", '.rail', '[data-settings-page]']) {
      expect(tint?.prelude).toContain(selector);
    }
    expect(tint?.prelude).not.toContain('[data-space]');
    expect(tint?.body).toContain('background-color');
  });

  test('emits utilities as plain classes, after everything of ours, the glass recipes among them', () => {
    const rules = layer(nodes, 'utilities').flatMap((n) => topLevel(n.body!));
    expect(rules.length).toBeGreaterThan(CANDIDATES.length / 2);
    expect(rules.map((r) => r.prelude).filter((p) => !p.startsWith('.'))).toEqual([]);
    expect(built.indexOf('@layer utilities {')).toBeGreaterThan(built.indexOf('@layer founderos {'));
    const names = rules.map((r) => squash(r.prelude));
    for (const recipe of ['.glass-float', '.glass-convex', '.glass-on', '.glass-transition', '.hover\\:glass-hl']) expect(names).toContain(recipe);
    // Colours come through tokens, so they resolve where the element sits: glass in BUILD, Paradev's in TERMINAL.
    expect(squash(built)).toContain('.bg-accent { background-color: var(--accent); }');
    expect(squash(built)).toContain('.text-g-ink { color: var(--g-ink); }');
  });
});

describe('names the looks could trip over', () => {
  const ownCss = () => noComments(read('styles.css') + read('build', 'chat.css'));

  test('none of the class names our own CSS defines is a Tailwind utility or one of the kit\'s recipes', async () => {
    const names = new Set<string>();
    for (const m of ownCss().matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) names.add(m[1]!);
    expect(names.size).toBeGreaterThan(40);
    expect(names.has('app')).toBe(true);
    expect(names.has('chat-log')).toBe(true);

    const utilitiesFor = async (candidates: string[]) =>
      layer(topLevel((await compileEntry()).build(candidates)), 'utilities')
        .flatMap((n) => topLevel(n.body!))
        .map((r) => r.prelude);
    const baseline = await utilitiesFor([]);
    // The probe does see a utility, and a recipe, when there is one.
    expect((await utilitiesFor(['flex', 'glass-float'])).filter((p) => !baseline.includes(p))).toEqual(['.flex', '.glass-float']);
    expect((await utilitiesFor([...names])).filter((p) => !baseline.includes(p))).toEqual([]);
  });

  test("our own :root variables do not share a name with Tailwind's theme variables or the kit's tokens", () => {
    const base = layer(topLevel(read('glass.css')), 'base').flatMap((n) => topLevel(n.body!));
    const root = base.find((n) => n.prelude === ':root');
    const ours = [...root!.body!.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!);
    expect(ours).toContain('--app-veil');
    const theme = readFileSync(join(DESKTOP, 'node_modules', 'tailwindcss', 'theme.css'), 'utf8');
    const kit = readFileSync(join(KIT, 'glass-base.css'), 'utf8') + readFileSync(join(KIT, 'glass-motion.css'), 'utf8');
    const taken = new Set([...(theme + kit).matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!));
    expect(taken.size).toBeGreaterThan(300);
    expect(ours.filter((n) => taken.has(n))).toEqual([]);
  });

  test('our own CSS reads only tokens that exist: the kit\'s, or the few glass.css adds', () => {
    const kit = readFileSync(join(KIT, 'glass-base.css'), 'utf8') + readFileSync(join(KIT, 'glass-motion.css'), 'utf8');
    const known = new Set([...(kit + read('glass.css')).matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!));
    const used = new Set([...(ownCss() + noComments(read('glass.css'))).matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!));
    expect(used.size).toBeGreaterThan(20);
    expect([...used].filter((n) => !known.has(n))).toEqual([]);
  });
});
