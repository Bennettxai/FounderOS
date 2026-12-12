// The FounderOS API (the Go backend) the desktop app talks to.
//
// The order (W15-08): FOUNDEROS_API_URL, then the address saved from the
// /connect page (<userData>/server.json, server-address.ts), then the default,
// the dev-local backend http://127.0.0.1:8801. There is no cloud default: the
// app never calls a hosted service unless one of the first two names it.
//
// This file is bundled into the sandboxed preload too, so it reads no file
// itself: the main process hands it the saved address with
// useStoredServerAddress (server-address-boot.ts).

export const DEFAULT_API_URL = "http://127.0.0.1:8801";

export const SESSION_COOKIE_NAME = "better-auth.session_token";

let storedServer: () => string | undefined = () => undefined;
let defaultServer = DEFAULT_API_URL;

/**
 * Main only: where resolveApiUrl finds the saved address. defaultUrl replaces
 * the default in development builds (FOS_DEFAULT_API_URL, so a test never
 * reaches a real local stack); a packaged app always keeps DEFAULT_API_URL.
 */
export function useStoredServerAddress(read: () => string | undefined, defaultUrl?: string): void {
  storedServer = read;
  if (defaultUrl) defaultServer = defaultUrl;
}

/** The default address in force (DEFAULT_API_URL outside development tests). */
export function defaultApiUrl(): string {
  return defaultServer;
}

// The API base URL without a trailing slash. An unusable FOUNDEROS_API_URL is
// skipped with a warning rather than silently pointing somewhere else.
export function resolveApiUrl(env: NodeJS.ProcessEnv = process.env, stored: () => string | undefined = storedServer): string {
  const raw = env.FOUNDEROS_API_URL?.trim();
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("not http(s)");
      }
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
    } catch {
      console.warn(`[api] FOUNDEROS_API_URL=${JSON.stringify(raw)} is not an http(s) URL; ignoring it`);
    }
  }
  return stored() ?? defaultServer;
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    /^127(\.\d{1,3}){3}$/.test(host)
  );
}

export interface SessionCookieTarget {
  // Cookie URL: the API origin. No Domain attribute, so the cookie is
  // host-only on the API host, whatever that host is.
  url: string;
  secure: boolean;
  sameSite: "lax" | "no_restriction";
}

// How to install the session token handed back by the system-browser OAuth
// deep link. The renderer (app://localhost, or the dev server) calls the API
// cross-site, and Chromium only sends a cross-site cookie when it is
// SameSite=None and Secure. Secure is allowed on https and on loopback http
// (Chromium treats 127.0.0.1 and localhost as secure contexts), which covers
// the default API URL. A plain-http API on another host cannot hold a Secure
// cookie, so it gets a Lax one and a warning: use https for a remote API.
export function sessionCookieTarget(apiUrl: string): SessionCookieTarget {
  const parsed = new URL(apiUrl);
  const url = parsed.origin;
  if (parsed.protocol === "https:" || isLoopbackHost(parsed.hostname)) {
    return { url, secure: true, sameSite: "no_restriction" };
  }
  console.warn(
    `[auth] ${url} is plain http on a non-loopback host; the session cookie cannot be Secure, so cross-site requests from the app will not carry it. Use https.`,
  );
  return { url, secure: false, sameSite: "lax" };
}

// The runtime API URL reaches the renderer through a command-line switch on
// its process (webPreferences.additionalArguments), which the preload reads
// synchronously and exposes as window.fos.apiUrl. The web build would
// otherwise keep the URL it was built with, and a packaged app could not
// follow FOUNDEROS_API_URL.
export const API_URL_SWITCH = "--fos-api-url=";

export function apiUrlArgument(apiUrl: string): string {
  return `${API_URL_SWITCH}${apiUrl}`;
}

export function apiUrlFromArgv(argv: readonly string[]): string | undefined {
  const arg = argv.find((a) => a.startsWith(API_URL_SWITCH));
  if (!arg) return undefined;
  const value = arg.slice(API_URL_SWITCH.length);
  return /^https?:\/\//.test(value) ? value : undefined;
}
