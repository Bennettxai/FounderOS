// Web permissions deny by default (W01-SEC-05d).
//
// The web app needs two: writing to the clipboard (copy an invite link) and
// fullscreen (the MIOSA viewer, the Brain and Skills stages). Everything else
// (camera, microphone, geolocation, notifications, MIDI, HID, serial, USB,
// screen capture, pointer lock, idle detection, and anything Chromium adds
// later) is refused, for the web app and for any page or frame inside it.
//
// No electron import here; index.ts wires these into the default session.

export const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set(["clipboard-sanitized-write", "fullscreen"]);

// The top-level page must be the web app itself (its origin, CR17).
export function permissionAllowed(permission: string, topLevelOrigin: string, trustedOrigin: string): boolean {
  return ALLOWED_PERMISSIONS.has(permission) && topLevelOrigin !== "" && topLevelOrigin === trustedOrigin;
}

interface SessionLike {
  setPermissionRequestHandler(
    handler: (webContents: { getURL(): string }, permission: string, callback: (granted: boolean) => void) => void,
  ): void;
  setPermissionCheckHandler(handler: (webContents: { getURL(): string } | null, permission: string) => boolean): void;
}

export function installPermissionHandlers(
  session: SessionLike,
  trustedOrigin: () => string,
  originOf: (url: string) => string,
): void {
  session.setPermissionRequestHandler((webContents, permission, callback) => {
    const ok = permissionAllowed(permission, originOf(webContents.getURL()), trustedOrigin());
    if (!ok) console.warn(`[permissions] refused ${permission}`);
    callback(ok);
  });
  session.setPermissionCheckHandler((webContents, permission) =>
    webContents ? permissionAllowed(permission, originOf(webContents.getURL()), trustedOrigin()) : false,
  );
}
