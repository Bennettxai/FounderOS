import {
  BrowserWindow,
  globalShortcut,
  screen,
  app,
  Tray,
  Menu,
  nativeImage,
} from "electron";
import path from "path";
import {
  getMainWindow,
  getWebTarget,
  lockNavigation,
  PRELOAD_PATH,
  rendererArguments,
} from "../window";
import { WEB_ROUTES, webUrl } from "../web-target";
import { popupWindowOptions } from "../window-options";
import {
  QUICK_CHAT_ACCELERATOR,
  globalShortcutsToRegister,
  readShortcutSettings,
} from "./shortcuts";
import Store from "electron-store";

// Popup window instance
let popupWindow: BrowserWindow | null = null;
let tray: Tray | null = null;

// Settings store for shortcuts
let appIsQuitting = false;
app.on("before-quit", () => {
  appIsQuitting = true;
});

// FounderOS 2.1 (W02-23): the only global shortcut is Quick Chat on
// Cmd+Shift+Space, and only while it is on (App menu > Quick Chat Shortcut).
// Upstream also took Cmd+Space (Spotlight), Cmd+D (voice) and Option+Space
// from the whole Mac, let the page rebind any of them over IPC, and asked for
// Accessibility access on first run, which global shortcuts don't need. The
// store keeps only `quickChatEnabled`; upstream's stored accelerators are
// ignored (popup/shortcuts.ts).
const store = new Store({ name: "shortcuts" });

// What registerGlobalShortcuts last asked for (main-process diagnostics).
let registeredGlobalShortcuts: string[] = [];

// Popup window settings
const POPUP_SIZES = {
  small: { width: 420, height: 500 },
  medium: { width: 520, height: 700 },
  large: { width: 800, height: 900 },
  full: { width: 1200, height: 850 },
};

type PopupSize = keyof typeof POPUP_SIZES;
let currentSize: PopupSize = "small";

export function isQuickChatEnabled(): boolean {
  return readShortcutSettings(store.store).quickChatEnabled;
}

export function getRegisteredGlobalShortcuts(): string[] {
  return [...registeredGlobalShortcuts];
}

/**
 * Create the popup chat window (hidden by default)
 */
export function createPopupWindow(): BrowserWindow {
  // Get the display where the cursor is
  const cursorPoint = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursorPoint);

  const size = POPUP_SIZES[currentSize];
  // Position in center-top of the current display
  const x = Math.round(
    display.bounds.x + (display.bounds.width - size.width) / 2,
  );
  const y = display.bounds.y + 80; // 80px from top

  popupWindow = new BrowserWindow(
    popupWindowOptions({
      platform: process.platform,
      preload: PRELOAD_PATH,
      additionalArguments: rendererArguments(),
      width: size.width,
      height: size.height,
      x,
      y,
    }),
  );
  // Same navigation lock as the main window (W01-SEC-05b, 05f).
  lockNavigation(popupWindow.webContents, getWebTarget());

  // Quick Chat loads the web app's Chat route (the web app is one SPA, from
  // the dev server or app://; there is no separate popup page).
  popupWindow.loadURL(webUrl(getWebTarget(), WEB_ROUTES.chat)).catch((err) => {
    console.error("[popup] failed to load chat", err);
  });

  // Hide instead of close, except while quitting: preventing the close then
  // cancels the quit (index.ts's before-quit handler only destroys this window
  // after an await, by which time Electron is already closing windows).
  popupWindow.on("close", (event) => {
    if (appIsQuitting) return;
    event.preventDefault();
    popupWindow?.hide();
  });

  // Hide on blur (click outside)
  popupWindow.on("blur", () => {
    // Small delay to allow for click events
    setTimeout(() => {
      if (popupWindow && !popupWindow.isFocused()) {
        popupWindow.hide();
      }
    }, 100);
  });

  popupWindow.on("closed", () => {
    popupWindow = null;
  });

  return popupWindow;
}

/**
 * Toggle popup window visibility
 */
export function togglePopup(): void {
  if (!popupWindow) {
    createPopupWindow();
  }

  if (popupWindow?.isVisible()) {
    popupWindow.hide();
  } else {
    // Reposition to current cursor screen
    const cursorPoint = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursorPoint);
    const size = POPUP_SIZES[currentSize];
    const x = Math.round(
      display.bounds.x + (display.bounds.width - size.width) / 2,
    );
    const y = display.bounds.y + 80;

    popupWindow?.setPosition(x, y);
    // Never a visible window during automated runs (FOS_HIDE_WINDOW=1).
    if (process.env.FOS_HIDE_WINDOW === "1") return;
    popupWindow?.show();
    popupWindow?.focus();

    // Tell the popup to focus the input
    popupWindow?.webContents.send("popup:focus-input");
  }
}

/**
 * Set popup size mode
 */
export function setPopupSize(size: PopupSize): void {
  currentSize = size;
  if (popupWindow) {
    const dimensions = POPUP_SIZES[size];

    // Get current position and center the resize
    const bounds = popupWindow.getBounds();
    const cursorPoint = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursorPoint);

    const newX = Math.round(
      display.bounds.x + (display.bounds.width - dimensions.width) / 2,
    );
    const newY =
      size === "full" ? display.bounds.y + 40 : display.bounds.y + 80;

    popupWindow.setBounds(
      {
        x: newX,
        y: newY,
        width: dimensions.width,
        height: dimensions.height,
      },
      true,
    ); // animate

    // Notify renderer of size change
    popupWindow.webContents.send("popup:size-changed", size);
  }
}

/**
 * Get current popup size
 */
export function getPopupSize(): PopupSize {
  return currentSize;
}

/**
 * Show popup window
 */
export function showPopup(): void {
  if (!popupWindow) {
    createPopupWindow();
  }

  if (!popupWindow?.isVisible()) {
    togglePopup();
  }
}

/**
 * Hide popup window
 */
export function hidePopup(): void {
  popupWindow?.hide();
}

/**
 * Register the global shortcuts: Quick Chat on Cmd+Shift+Space when it is
 * on, nothing else (W02-23).
 */
export function registerGlobalShortcuts(): void {
  globalShortcut.unregisterAll();
  registeredGlobalShortcuts = globalShortcutsToRegister(store.store, process.env);
  for (const accelerator of registeredGlobalShortcuts) {
    const ok = globalShortcut.register(accelerator, () => togglePopup());
    if (ok) console.log(`Quick Chat shortcut registered: ${accelerator}`);
    else console.warn(`Quick Chat shortcut ${accelerator} is taken by another app`);
  }
  if (registeredGlobalShortcuts.length === 0) console.log("Global shortcuts off");
}

/** App menu > Quick Chat Shortcut: turn the one global shortcut on or off. */
export function setQuickChatEnabled(enabled: boolean): void {
  store.set("quickChatEnabled", enabled);
  registerGlobalShortcuts();
  tray?.setContextMenu(trayMenu());
}

/**
 * Unregister all global shortcuts
 */
export function unregisterGlobalShortcuts(): void {
  globalShortcut.unregisterAll();
  console.log("Global shortcuts unregistered");
}

/**
 * Create system tray icon
 */
export function createTray(): Tray {
  // resources/icons ships as an extraResource (forge.config.ts), so the
  // packaged copy is under process.resourcesPath, not next to the bundle.
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, "icons", "tray-icon.png")
    : path.join(__dirname, "../../resources/icons/tray-icon.png");

  // Create a template image for macOS (16x16 or 22x22)
  let icon: Electron.NativeImage;
  try {
    icon = nativeImage.createFromPath(iconPath);
    if (process.platform === "darwin") {
      icon = icon.resize({ width: 18, height: 18 });
      icon.setTemplateImage(true);
    }
  } catch {
    // Fallback: create a simple colored icon
    icon = nativeImage.createEmpty();
  }

  tray = new Tray(icon);
  tray.setToolTip("FounderOS");

  tray.setContextMenu(trayMenu());

  // Click on tray icon toggles popup
  tray.on("click", () => {
    togglePopup();
  });

  console.log("System tray created");
  return tray;
}

function trayMenu(): Electron.Menu {
  return Menu.buildFromTemplate([
    {
      label: "Quick Chat",
      ...(isQuickChatEnabled() ? { accelerator: QUICK_CHAT_ACCELERATOR } : {}),
      click: () => togglePopup(),
    },
    {
      label: "Start Meeting Recording",
      click: () => {
        // Send to popup to start recording
        showPopup();
        setTimeout(() => {
          popupWindow?.webContents.send("popup:start-meeting-recording");
        }, 300);
      },
    },
    { type: "separator" },
    {
      label: "Open FounderOS",
      click: () => {
        const mainWindow = getMainWindow();
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    { type: "separator" },
    {
      label: "Quit",
      accelerator: "CommandOrControl+Q",
      click: () => {
        app.quit();
      },
    },
  ]);
}

/**
 * Get popup window instance
 */
export function getPopupWindow(): BrowserWindow | null {
  return popupWindow;
}

/**
 * Initialize popup system
 */
export function initializePopupSystem(): void {
  createPopupWindow();
  // FOUNDEROS_NO_GLOBAL_SHORTCUTS=1 leaves the Mac's keyboard alone, for
  // automated runs such as the Electron smoke test (popup/shortcuts.ts).
  // FounderOS 2.1: upstream's popup:* and shortcuts:* IPC handlers are gone
  // with the window.electron bridge (W01-SEC-05a); the popup is the web app's
  // Chat route and talks to the API like the main window.
  registerGlobalShortcuts();
  createTray();
  console.log("Popup system initialized");
}

/**
 * Cleanup popup system
 */
export function cleanupPopupSystem(): void {
  unregisterGlobalShortcuts();
  if (tray) {
    tray.destroy();
    tray = null;
  }
  if (popupWindow) {
    popupWindow.destroy();
    popupWindow = null;
  }
  console.log("Popup system cleaned up");
}
