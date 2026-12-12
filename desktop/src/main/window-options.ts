// The BrowserWindow options for FounderOS's two windows, the main window and
// the Quick Chat popup, as plain data so window.test.ts checks them without
// Electron.
//
// webPreferences (W01-SEC-05b): sandboxed renderer, context isolation, no
// Node anywhere (not in the page, its subframes or its workers), no <webview>,
// web security on. The preload uses only contextBridge and ipcRenderer, which
// work sandboxed.
//
// Window chrome (W02-08): the traffic lights sit on the top bar's centre line
// (window-chrome.ts), clear of the FounderOS mark, which the web app puts
// below them (web/src/styles/shell.css under data-shell).

import { trafficLights } from "./window-chrome";

export interface SecureWebPreferences {
  preload: string;
  nodeIntegration: false;
  nodeIntegrationInSubFrames: false;
  nodeIntegrationInWorker: false;
  contextIsolation: true;
  sandbox: true;
  webSecurity: true;
  webviewTag: false;
  allowRunningInsecureContent: false;
  experimentalFeatures: false;
  additionalArguments?: string[];
}

export function secureWebPreferences(preload: string, additionalArguments?: string[]): SecureWebPreferences {
  return {
    preload,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    nodeIntegrationInWorker: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    webviewTag: false,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    ...(additionalArguments?.length ? { additionalArguments } : {}),
  };
}

// Minimum size (W02-16): every screen holds its layout down to 1024 x 700 at
// zoom 1.0 to 1.5 (683 x 467 CSS px at 150%), once the six layout fixes
// (W02-10 to W02-15) are in; web/tests/e2e/shell/min-size.spec.ts proves it.
export const MAIN_WINDOW = {
  width: 1400,
  height: 900,
  minWidth: 1024,
  minHeight: 700,
} as const;

export function mainWindowOptions(opts: {
  platform: NodeJS.Platform;
  preload: string;
  additionalArguments?: string[];
  linuxIcon?: string;
  backgroundColor?: string;
}) {
  const mac = opts.platform === "darwin";
  return {
    width: MAIN_WINDOW.width,
    height: MAIN_WINDOW.height,
    minWidth: MAIN_WINDOW.minWidth,
    minHeight: MAIN_WINDOW.minHeight,
    title: "FounderOS",
    // Linux windows carry no icon unless set explicitly (macOS gets it from
    // the bundle, Windows from the exe).
    ...(opts.platform === "linux" && opts.linuxIcon ? { icon: opts.linuxIcon } : {}),
    show: false, // shown on ready-to-show, never under FOS_HIDE_WINDOW=1
    // W02-18: the stored ground colour, else the OS appearance's
    // (window-background.ts). The grey ground's colour when none is given.
    backgroundColor: opts.backgroundColor ?? "#18191d",
    titleBarStyle: mac ? ("hiddenInset" as const) : ("default" as const),
    ...(mac ? { trafficLightPosition: trafficLights(1) } : {}),
    webPreferences: secureWebPreferences(opts.preload, opts.additionalArguments),
  };
}

export function popupWindowOptions(opts: {
  platform: NodeJS.Platform;
  preload: string;
  width: number;
  height: number;
  x: number;
  y: number;
  additionalArguments?: string[];
}) {
  return {
    width: opts.width,
    height: opts.height,
    minWidth: 380,
    minHeight: 400,
    x: opts.x,
    y: opts.y,
    show: false,
    frame: false,
    transparent: true,
    resizable: true,
    movable: true,
    minimizable: false,
    maximizable: false,
    closable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: true,
    vibrancy: opts.platform === "darwin" ? ("popover" as const) : undefined,
    visualEffectState: "active" as const,
    roundedCorners: true,
    webPreferences: secureWebPreferences(opts.preload, opts.additionalArguments),
  };
}
