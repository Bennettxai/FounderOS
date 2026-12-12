// The one way the app opens anything outside itself (W01-SEC-05f).
//
// Only https: and mailto: leave the app, in the system browser or mail app.
// Everything else (file:, smb:, javascript:, http:, custom schemes such as
// vscode: or a registered helper app) is refused and logged: a link in a
// page, or a page an attacker controls inside the window, must never become
// "run this" on the Mac. shell.openPath is not used anywhere in main
// (open-external.test.ts scans for it), since the window has no file paths
// to open.
//
// No electron import, so the tests run under plain Node; main passes
// shell.openExternal.

const ALLOWED_PROTOCOLS = new Set(["https:", "mailto:"]);

export function isSafeExternalUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length === 0 || url.length > 8192) return false;
  // Exactly what will be opened: no padding or control characters for a
  // parser to normalise differently.
  if (url !== url.trim() || /[\u0000-\u001f\u007f]/.test(url)) return false;
  try {
    return ALLOWED_PROTOCOLS.has(new URL(url).protocol);
  } catch {
    return false;
  }
}

export type ExternalOpener = (url: string) => Promise<void>;

// Opens `url` when it is safe; returns whether it did.
export async function openExternalSafely(url: unknown, open: ExternalOpener): Promise<boolean> {
  if (!isSafeExternalUrl(url)) {
    console.warn("[shell] refused to open outside the app:", String(url).slice(0, 200));
    return false;
  }
  try {
    await open(url);
    return true;
  } catch (err) {
    console.error("[shell] failed to open", url, err);
    return false;
  }
}
