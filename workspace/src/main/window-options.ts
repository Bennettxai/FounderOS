// Adapted from FounderOS-2.0 desktop/src/main/window-options.ts (Apache-2.0,
// see THIRD_PARTY_NOTICES.md). Changed: one window; webviewTag on for the
// APPS tab (every attach is checked in webview-guard.ts); background
// throttling off so terminals keep reading; a smoke run cannot take focus;
// on macOS the window is see-through to the desktop behind it.
//
// The BrowserWindow options as plain data, so tests check them without
// Electron. webPreferences: sandboxed renderer, context isolation, no Node in
// the page, its subframes or its workers, web security on. The preload uses
// only contextBridge, ipcRenderer and webUtils, which work sandboxed.

export function secureWebPreferences(preload: string) {
  return {
    preload,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    nodeIntegrationInWorker: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    webviewTag: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    spellcheck: false,
    backgroundThrottling: false,
  } as const;
}

export const MAIN_WINDOW = { width: 1440, height: 900, minWidth: 1024, minHeight: 640 } as const;

export function mainWindowOptions(o: {
  platform: string;
  preload: string;
  smoke: boolean;
  /** Where the window was last time (window-state.ts); the default size, centred, without it. */
  bounds?: { x: number; y: number; width: number; height: number } | null;
}) {
  const mac = o.platform === 'darwin';
  // macOS draws the blurred desktop behind a clear window, and keeps doing
  // so while another app is in front. The page lays a dark veil over it
  // (--app-veil in renderer/glass.css), which sets how much comes through.
  // Other platforms get the glass kit's black ground, solid.
  const ground: { vibrancy?: 'under-window'; visualEffectState?: 'active'; backgroundColor: string } = mac
    ? { vibrancy: 'under-window', visualEffectState: 'active', backgroundColor: '#00000000' }
    : { backgroundColor: '#030304' };
  return {
    ...MAIN_WINDOW,
    ...(o.bounds ?? {}),
    title: 'FounderOS',
    show: false, // shown on ready-to-show (inactive in a smoke run)
    ...ground,
    titleBarStyle: mac ? ('hiddenInset' as const) : ('default' as const),
    ...(mac ? { trafficLightPosition: { x: 16, y: 16 } } : {}),
    focusable: !o.smoke,
    webPreferences: secureWebPreferences(o.preload),
  };
}
