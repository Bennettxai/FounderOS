import path from "node:path";
import { resolveApiUrl } from "./api-url";

// Where the main window loads the FounderOS web app (`web/`) from.
//
// - Development: the web app's Vite dev server. Default http://127.0.0.1:5300.
//   It is 127.0.0.1 and not localhost because web/vite.config.ts binds
//   127.0.0.1 and the API defaults to 127.0.0.1:8801: a page on localhost is a
//   different site from 127.0.0.1, so SameSite session cookies would not be
//   sent. FOS_WEB_URL overrides the whole URL, FOS_WEB_PORT only the port.
//   `make fos-app` (W02-21) sets FOS_WEB_URL to the Go server itself, so the
//   dev shell runs the same same-origin model as the packaged app.
// - Packaged (D9, W02-19): the server the app talks to, FOUNDEROS_API_URL
//   (default http://127.0.0.1:8801), which serves web/dist itself (W15-04).
//   The page, the API, its cookies, SSE and WebSockets share one origin, so
//   upstream's Lax cookies and CSRF double submit work unchanged. Before
//   loading, the main process checks the server (checkWebServer); when it
//   can't be used, the window shows app://localhost/connect, the "can't reach
//   your server" page, from the package's own copy of web/dist
//   (.vite/renderer/main_window). app:// serves only that page there.
// - FOS_RENDERER_DIR (development only): serve that directory over app://
//   instead of using the dev server, to check a web/dist build in the real
//   shell without packaging. The Electron smoke test uses it. With
//   FOS_WEB_MODE=server as well, the development build behaves as the
//   packaged one (D9): the page comes from the server, and that directory
//   serves only /connect (W15-08's Electron spec).

export const DEFAULT_DEV_WEB_PORT = "5300";
export const DEFAULT_DEV_WEB_URL = `http://127.0.0.1:${DEFAULT_DEV_WEB_PORT}/`;
export const APP_PROTOCOL_SCHEME = "app";
export const APP_PROTOCOL_URL = "app://localhost/";

export const APP_PROTOCOL_ORIGIN = "app://localhost";

export type WebTarget =
  | { kind: "dev-server"; baseUrl: string }
  | { kind: "app-protocol"; baseUrl: string; rendererRoot: string }
  // D9: the page comes from the server; rendererRoot is the package's copy of
  // web/dist, which serves only the /connect fallback over app://.
  | { kind: "server"; baseUrl: string; rendererRoot: string };

// FounderOS web routes the shell links to (SPEC §7.3). Nothing else in the
// main process may hard-code a web route.
export const WEB_ROUTES = {
  home: "/",
  chat: "/chat",
  studio: "/studio",
  agents: "/agents",
  brain: "/brain",
  connections: "/connections",
  settings: "/settings",
  // The "can't reach your server" page (W02-19, CR16), on app:// only.
  connect: "/connect",
} as const;

function withTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}

export function resolveWebTarget(options: {
  isPackaged: boolean;
  packagedRendererRoot: string;
  env?: NodeJS.ProcessEnv;
}): WebTarget {
  const env = options.env ?? process.env;
  if (options.isPackaged) {
    // D9: the server's own origin: FOUNDEROS_API_URL, then the address
    // saved from /connect (W15-08, server-address.ts), then the default.
    return {
      kind: "server",
      baseUrl: withTrailingSlash(resolveApiUrl(env)),
      rendererRoot: options.packagedRendererRoot,
    };
  }
  const rendererDir = env.FOS_RENDERER_DIR?.trim();
  if (rendererDir && env.FOS_WEB_MODE?.trim() === "server") {
    return { kind: "server", baseUrl: withTrailingSlash(resolveApiUrl(env)), rendererRoot: path.resolve(rendererDir) };
  }
  if (rendererDir) {
    return {
      kind: "app-protocol",
      baseUrl: APP_PROTOCOL_URL,
      rendererRoot: path.resolve(rendererDir),
    };
  }
  const explicit = env.FOS_WEB_URL?.trim();
  if (explicit) {
    const parsed = new URL(explicit);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`FOS_WEB_URL must be an http(s) URL, got ${explicit}`);
    }
    return { kind: "dev-server", baseUrl: withTrailingSlash(parsed.href) };
  }
  const port = env.FOS_WEB_PORT?.trim() || DEFAULT_DEV_WEB_PORT;
  return { kind: "dev-server", baseUrl: `http://127.0.0.1:${port}/` };
}

// Absolute URL of a web route, keeping any path prefix in the base URL.
export function webUrl(target: WebTarget, route: string = WEB_ROUTES.home): string {
  return new URL(route.replace(/^\/+/, ""), target.baseUrl).href;
}

// `scheme://host[:port]` of a URL, or "" when it doesn't parse. Built by hand
// because Node's URL gives "null" as the origin of app://localhost (a scheme
// it doesn't know), while Chromium treats app:// as a standard scheme.
export function urlOrigin(url: string): string {
  try {
    const parsed = new URL(url);
    if (!parsed.host) return "";
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return "";
  }
}

// The origin the web app runs on (CR17): what the sender check (ipc/sender.ts,
// W01-SEC-05e) and the navigation lock trust. Never a fixed app://localhost:
// it follows the target, so D9 (the server's own origin, W02-19) only adds a
// target kind here.
export function webAppOrigin(target: WebTarget): string {
  return urlOrigin(target.baseUrl);
}

// True when `url` belongs to the web app the window was opened on. Compares
// scheme and host (with port), not string prefixes: http://127.0.0.1:5300 must
// not match http://127.0.0.1:53001.
export function isWebAppUrl(target: WebTarget, url: string): boolean {
  const origin = urlOrigin(url);
  return origin !== "" && origin === webAppOrigin(target);
}

// ---- D9 start-up (W02-19, spec/v2/workstreams/W02-shell.md §5.5) ----------

export type ConnectReason = "unreachable" | "no_web" | "starting";

export type ServerCheck = { ok: true } | { ok: false; reason: Exclude<ConnectReason, "starting">; error: string };

export const SERVER_CHECK_TIMEOUT_MS = 3000;

type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
}>;

function describe(error: unknown): string {
  const e = error as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return `no answer within ${SERVER_CHECK_TIMEOUT_MS / 1000} s`;
  const cause = e?.cause?.code || e?.cause?.message;
  return [e?.message || String(error), cause].filter(Boolean).join(": ");
}

/**
 * Can the window load the web app from this server? GET /health must answer
 * 2xx within 3 s (else "unreachable"), then GET / must answer text/html, the
 * proof the server serves web/dist (W15-04; else "no_web"). `error` is the
 * real error, shown on /connect as it is.
 */
export async function checkWebServer(baseUrl: string, fetchImpl: Fetch, timeoutMs = SERVER_CHECK_TIMEOUT_MS): Promise<ServerCheck> {
  const at = (p: string) => new URL(p, withTrailingSlash(baseUrl)).href;
  try {
    const health = await fetchImpl(at("health"), { signal: AbortSignal.timeout(timeoutMs) });
    if (!health.ok) return { ok: false, reason: "unreachable", error: `GET /health answered HTTP ${health.status}` };
  } catch (error) {
    return { ok: false, reason: "unreachable", error: describe(error) };
  }
  try {
    const page = await fetchImpl(at(""), { signal: AbortSignal.timeout(timeoutMs) });
    const type = page.headers.get("content-type") || "";
    if (!page.ok || !/^text\/html\b/i.test(type)) {
      return { ok: false, reason: "no_web", error: `GET / answered HTTP ${page.status}${type ? ` (${type.split(";")[0]})` : ""}, not the web app` };
    }
  } catch (error) {
    return { ok: false, reason: "no_web", error: describe(error) };
  }
  return { ok: true };
}

/** app://localhost/connect with the reason, the server and the real error. */
export function connectUrl(reason: ConnectReason, server: string, error?: string): string {
  const u = new URL(WEB_ROUTES.connect, APP_PROTOCOL_URL);
  u.searchParams.set("reason", reason);
  u.searchParams.set("server", server.replace(/\/+$/, ""));
  if (error) u.searchParams.set("error", error.slice(0, 500));
  return u.href;
}

/**
 * What app:// may answer in server mode: the /connect page and the build's
 * files, nothing else (any other app route would run the app on app://, off
 * the server's origin).
 */
export function isConnectPageRequest(url: string): boolean {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return false;
  }
  if (pathname === WEB_ROUTES.connect || pathname === `${WEB_ROUTES.connect}/`) return true;
  const last = pathname.split("/").pop() ?? "";
  return last.includes(".") && !pathname.includes("..");
}
