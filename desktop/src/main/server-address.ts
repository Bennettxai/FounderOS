// The server the desktop app talks to (W15-08, spec/v2/workstreams/
// W15-hosting.md). An app opened from Finder gets no environment
// (PACKAGING.md), so FOUNDEROS_API_URL alone can't point it at a hosted
// server. The order:
//
//   1. FOUNDEROS_API_URL, when it is an http(s) URL (the operator's choice);
//   2. <userData>/server.json, saved from the /connect page (mode 0600);
//   3. the default, http://127.0.0.1:8801 (the local stack).
//
// A saved address must be https, or http on a loopback host (this Mac): a
// session cookie sent over plain http to another machine could be read on
// the way. The /connect page tests an address before saving it: the main
// process fetches <url>/health and <url>/ (checkWebServer), never the page.
//
// Main process only (it reads and writes files); api-url.ts, which the
// sandboxed preload also bundles, gets the stored address through
// useStoredServerAddress.

import fs from "node:fs";
import path from "node:path";
import { defaultApiUrl, useStoredServerAddress } from "./api-url";
import { checkWebServer, type ConnectReason } from "./web-target";

export const SERVER_FILE = "server.json";

export type ServerSource = "env" | "file" | "default";

export type AddressCheck = { ok: true; url: string } | { ok: false; error: string };

export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host);
}

/**
 * Is this an address the app may save? https anywhere, http only on this
 * Mac; no credentials, query or fragment. The URL comes back without a
 * trailing slash.
 */
export function checkServerAddress(raw: unknown): AddressCheck {
  if (typeof raw !== "string" || !raw.trim()) return { ok: false, error: "Enter the server's address, such as https://app.example.com." };
  const text = raw.trim();
  if (text.length > 500) return { ok: false, error: "That address is too long." };
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, error: "That isn't a web address. It starts with https://." };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, error: "The address must start with https://." };
  if (u.protocol === "http:" && !isLoopbackHost(u.hostname)) {
    return { ok: false, error: "Use https:// for a server on another machine. Plain http:// works only for this Mac (127.0.0.1 or localhost)." };
  }
  if (u.username || u.password) return { ok: false, error: "Leave the user name and password out of the address." };
  if (u.search || u.hash) return { ok: false, error: "Leave anything after ? or # out of the address." };
  return { ok: true, url: `${u.origin}${u.pathname.replace(/\/+$/, "")}` };
}

export function serverFilePath(userData: string): string {
  return path.join(userData, SERVER_FILE);
}

/** The saved address, or undefined when there is none or it isn't usable. */
export function readStoredServer(userData: string): string | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(serverFilePath(userData), "utf8");
  } catch {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as { url?: unknown };
    const check = checkServerAddress(parsed.url);
    if (check.ok) return check.url;
    console.warn(`[server] ${SERVER_FILE} holds an address the app won't use: ${check.error}`);
  } catch {
    console.warn(`[server] ${SERVER_FILE} isn't JSON; ignoring it`);
  }
  return undefined;
}

/** Save an address (mode 0600, written whole then renamed into place). */
export function writeStoredServer(userData: string, raw: unknown): AddressCheck {
  const check = checkServerAddress(raw);
  if (!check.ok) return check;
  fs.mkdirSync(userData, { recursive: true });
  const file = serverFilePath(userData);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ url: check.url, saved_at: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
  return check;
}

/** The address in force and where it came from (env, then file, then default). */
export function resolveServerAddress(env: NodeJS.ProcessEnv, userData: string, defaultUrl = defaultApiUrl()): { url: string; source: ServerSource } {
  const fromEnv = env.FOUNDEROS_API_URL?.trim();
  if (fromEnv) {
    try {
      const u = new URL(fromEnv);
      if (u.protocol === "http:" || u.protocol === "https:") return { url: `${u.origin}${u.pathname.replace(/\/+$/, "")}`, source: "env" };
    } catch {
      // falls through, as resolveApiUrl warns
    }
  }
  const stored = readStoredServer(userData);
  if (stored) return { url: stored, source: "file" };
  return { url: defaultUrl, source: "default" };
}

export type TestResult = { ok: true; url: string } | { ok: false; reason: "invalid" | Exclude<ConnectReason, "starting">; error: string };

type Fetch = Parameters<typeof checkWebServer>[1];

/**
 * Main only, once at start-up: resolveApiUrl reads the saved address from
 * userData. In a development build FOS_DEFAULT_API_URL may replace the
 * default (the Electron tests point it at a closed port, so no test ever
 * loads a real local stack on :8801); a packaged app ignores it.
 */
export function installStoredServerAddress(opts: { userData: () => string; isPackaged: boolean; env?: NodeJS.ProcessEnv }): void {
  const env = opts.env ?? process.env;
  const dev = opts.isPackaged ? undefined : env.FOS_DEFAULT_API_URL?.trim();
  useStoredServerAddress(() => readStoredServer(opts.userData()), dev && /^https?:\/\/[^\s]+$/.test(dev) ? dev.replace(/\/+$/, "") : undefined);
}

/** Can the app use this server? The address rules, then the D9 check. */
export async function testServerAddress(raw: unknown, fetchImpl: Fetch): Promise<TestResult> {
  const check = checkServerAddress(raw);
  if (!check.ok) return { ok: false, reason: "invalid", error: check.error };
  const served = await checkWebServer(check.url, fetchImpl);
  if (!served.ok) return { ok: false, reason: served.reason, error: served.error };
  return { ok: true, url: check.url };
}
