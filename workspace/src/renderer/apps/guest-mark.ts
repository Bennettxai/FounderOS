/**
 * The FounderOS mark in place of the old emblem a FounderOS page draws, for
 * one <webview>: a stylesheet inserted into the page (shared/guest-chrome.ts)
 * and taken out again while the page is one that keeps its own look.
 */
import { routeOfUrl } from '../../shared/apps';
import { keepsOsMark, osMarkCss } from '../../shared/guest-chrome';
import mark from '../assets/founderos-mark.png?inline';

const CSS = osMarkCss(mark);

export function markSwap(wv: Electron.WebviewTag, base: string) {
  // The stylesheet in the current document, while one is there (or on its way).
  let inserted: Promise<string> | null = null;
  return {
    /** A new document: what was inserted went with the old one. */
    fresh(): void {
      inserted = null;
    },
    /** Call with where the page is, once it can take a stylesheet and whenever it moves. */
    sync(url: string): void {
      const wanted = !keepsOsMark(routeOfUrl(url, base));
      if (wanted && !inserted) {
        const mine = wv.insertCSS(CSS);
        inserted = mine;
        // Not loaded far enough yet: forget it, and dom-ready asks again.
        mine.catch(() => {
          if (inserted === mine) inserted = null;
        });
      } else if (!wanted && inserted) {
        const gone = inserted;
        inserted = null;
        void gone.then((key) => wv.removeInsertedCSS(key)).catch(() => undefined);
      }
    },
  };
}
