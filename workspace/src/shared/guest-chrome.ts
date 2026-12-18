/**
 * FounderOS pages draw their own sidebar. Inside the APPS tab the rail
 * already lists every page, so the embedded page's sidebar is hidden with a
 * stylesheet the tab inserts into the <webview> (AppsTab.tsx). Nothing in
 * the standalone web app changes.
 *
 * Both names below belong to the root app: the sidebar is the one
 * `<aside className="fixed inset-y-0 left-0 ...">` in components/Sidebar.tsx,
 * which publishes its width as `--sidebar-w`; the page shell (app/layout.tsx)
 * and the fixed page chrome take their left edge from that variable.
 * tests/guest-chrome.test.ts reads those files and fails if either moves.
 */
export const OS_SIDEBAR_SELECTOR = 'aside.fixed.inset-y-0.left-0';
export const OS_SIDEBAR_WIDTH_VAR = '--sidebar-w';

// The sidebar sets the variable as an inline style on <html>; an !important
// stylesheet rule is what outranks that.
export const HIDE_OS_SIDEBAR_CSS = [
  `${OS_SIDEBAR_SELECTOR} { display: none !important; }`,
  'div.fixed.inset-y-0.left-0[aria-label="Reveal sidebar"] { display: none !important; }',
  `:root { ${OS_SIDEBAR_WIDTH_VAR}: 0px !important; }`,
].join('\n');

/*
 * FounderOS pages draw the old chrome emblem in their top bar (and sidebar).
 * Inside this app they show the FounderOS mark instead: the same inserted-
 * stylesheet route, swapping the picture the <img> draws. The Optimal Engine
 * keeps its own look, emblem included.
 *
 * The emblem is the one `<img src="/os-emblem.png">` in components/OsMark.tsx;
 * the theme names are lib/theme.ts's. tests/guest-chrome.test.ts watches both.
 */
export const OS_MARK_SELECTOR = 'img[src$="/os-emblem.png"]';
export const OS_MARK_LIGHT_THEMES = ['light', 'mono-light'] as const;
export const KEEPS_OS_MARK_ROUTE = '/brain';

/** Whether a FounderOS page (by its rail route) keeps the emblem it draws itself. */
export const keepsOsMark = (route: string | null): boolean => route === KEEPS_OS_MARK_ROUTE;

/** The stylesheet that draws `mark` (an inline PNG) wherever the page draws its emblem. */
export function osMarkCss(mark: string): string {
  // The picture goes into a page as CSS text: only base64 PNG data, so it cannot fetch or end the rule.
  if (!/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(mark)) throw new Error('the mark must be an inline PNG');
  return [
    `${OS_MARK_SELECTOR} { content: url("${mark}") !important; }`,
    // The mark is white; on the light themes it would vanish.
    `${OS_MARK_LIGHT_THEMES.map((t) => `html[data-theme='${t}'] ${OS_MARK_SELECTOR}`).join(', ')} { filter: invert(1) !important; }`,
  ].join('\n');
}
