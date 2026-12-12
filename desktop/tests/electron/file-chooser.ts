// Electron test runs must never open the native file picker on the owner's
// screen (W03 follow-up, 2026-11-26). A click on an upload control in an
// Electron window is a real user gesture, so Electron opens NSOpenPanel, and
// FOS_HIDE_WINDOW hides only our own window, never that panel. A registered
// `filechooser` listener makes Playwright intercept the chooser
// (Page.setInterceptFileChooserDialog): no panel opens, the click still runs,
// and no file is set. Every window of every launched app gets one.

import type { ElectronApplication, FileChooser, Page } from "@playwright/test";

const watched = new WeakSet<Page>();

/** Intercept the file chooser on one window; `onChooser` sees each one (a trigger was exercised). */
export function interceptFileChooser(page: Page, onChooser?: (fc: FileChooser) => void): Page {
  if (watched.has(page)) return page;
  watched.add(page);
  page.on("filechooser", (fc) => onChooser?.(fc));
  return page;
}

/** Intercept the file chooser on every window the app has and opens. */
export function interceptFileChoosers(app: ElectronApplication, onChooser?: (fc: FileChooser) => void): ElectronApplication {
  for (const w of app.windows()) interceptFileChooser(w, onChooser);
  app.on("window", (w) => interceptFileChooser(w, onChooser));
  return app;
}
