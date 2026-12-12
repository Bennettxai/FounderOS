/**
 * The Mac window's background follows the ground (W02-18, research 05
 * cause 3). Electron paints BrowserWindow.backgroundColor before the first
 * frame and in any strip a late frame leaves during a live resize; it must be
 * the ground's own --g-bg, or white mode flashes near-black.
 *
 * This watches `<html data-ground>` (the kit's AppearanceProvider and the
 * pre-paint script set it) and sends the computed --g-bg to the shell on
 * every change, through `window.fos.setWindowBackground` (main accepts only
 * #rrggbb and stores the last one for the next launch). In a browser there is
 * no bridge and nothing runs. Started once, from main.tsx, so every route
 * (the signed-in frame, sign-in, /welcome, /connect) is covered.
 */
type Bridge = { setWindowBackground?: (colour: string) => Promise<unknown> | unknown };

const HEX6 = /^#[0-9a-f]{6}$/;

/** --g-bg as #rrggbb, or null when it isn't one. */
export function groundColour(doc: Document): string | null {
  const raw = doc.defaultView?.getComputedStyle(doc.documentElement).getPropertyValue('--g-bg') ?? '';
  const v = raw.trim().toLowerCase();
  return HEX6.test(v) ? v : null;
}

export function startWindowBackgroundSync(doc: Document = document, bridge: Bridge | undefined = (globalThis as { fos?: Bridge }).fos): () => void {
  const send = bridge?.setWindowBackground;
  if (typeof send !== 'function') return () => {};
  let last: string | null = null;
  const sync = () => {
    const colour = groundColour(doc);
    if (!colour || colour === last) return;
    last = colour;
    try {
      // An older shell without the handler rejects; the window keeps its colour.
      void Promise.resolve(send.call(bridge, colour)).catch(() => {});
    } catch {
      // ignore: same reason
    }
  };
  const observer = new MutationObserver(sync);
  observer.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-ground', 'data-mode'] });
  sync();
  return () => observer.disconnect();
}
