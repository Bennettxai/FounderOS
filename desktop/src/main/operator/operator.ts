// Local operator mode on the Electron side (W01-SEC-07a, W13 §4.2, CR4).
//
// The server decides operator mode (GET /api/v1/fos/local/operator): a
// loopback bind, not production, the install operator signed in, and the
// request carrying X-FOS-Operator equal to this launch's
// FOS_OPERATOR_SECRET. This file is the Electron half:
//
// - the secret: generated per launch by main when the app starts its own
//   local server (packaged), or read from <repo>/.run/operator-secret, which
//   scripts/fos/dev.sh writes at 0600 for each backend start (dev stack). It
//   never goes into process.env (terminals and agents inherit that), never
//   into a page, and never into a log;
// - which requests get the header: only the operator route, FounderOS's
//   Canopy routes and the /canopy proxy, only on the API's own origin (http
//   and its ws twin, so the Canopy socket upgrade gets it), and only from
//   FounderOS's own windows (operatorHeaderApplies, installOperatorHeader);
// - the check main runs before any fos:local-pty:* or fos:local-fs:* IPC
//   (checkOperator), with the session's cookies and the header.
//
// No electron import except types, so the tests run under plain Node.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const OPERATOR_HEADER = "X-FOS-Operator";
export const OPERATOR_ROUTE = "/api/v1/fos/local/operator";

// The server refuses a secret shorter than 32 characters (security.Operator).
const MIN_SECRET = 32;

export function generateOperatorSecret(): string {
  return crypto.randomBytes(32).toString("base64url");
}

// Where the dev stack's secret lives: FOS_OPERATOR_SECRET_FILE, else
// <repo>/.run/operator-secret (the repo is desktop/..).
export function devSecretFile(env: NodeJS.ProcessEnv, desktopDir: string): string {
  const explicit = env.FOS_OPERATOR_SECRET_FILE?.trim();
  return explicit ? path.resolve(explicit) : path.join(path.resolve(desktopDir, ".."), ".run", "operator-secret");
}

// Reads a secret file only when it is a regular file no one else can read
// (0600 or tighter, as dev.sh writes it) and holds a usable secret.
export function readSecretFile(file: string): string | null {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile()) return null;
    if (process.platform !== "win32" && (st.mode & 0o077) !== 0) {
      console.warn(`[operator] ${file} is readable by others; not using it (chmod 600 it)`);
      return null;
    }
    const value = fs.readFileSync(file, "utf8").trim();
    return value.length >= MIN_SECRET && /^[\x21-\x7e]+$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

export interface OperatorSecretSource {
  // The secret for this launch, or null when there is none (no operator mode).
  current(): string | null;
  // The value main passes to the local server it starts (packaged).
  forSidecar(): string;
}

// own: the app starts its own server (packaged with the local server), so it
// makes the secret. Otherwise the dev stack's file, re-read when it changes
// (dev.sh writes a fresh one per backend start).
export function createOperatorSecretSource(opts: { own: boolean; file: string }): OperatorSecretSource {
  const generated = generateOperatorSecret();
  let cached: { mtimeMs: number; value: string | null } | null = null;
  return {
    current() {
      if (opts.own) return generated;
      try {
        const mtimeMs = fs.statSync(opts.file).mtimeMs;
        if (!cached || cached.mtimeMs !== mtimeMs) cached = { mtimeMs, value: readSecretFile(opts.file) };
        return cached.value;
      } catch {
        cached = null;
        return null;
      }
    },
    forSidecar() {
      return generated;
    },
  };
}

function normalisedOrigin(u: URL): string {
  const scheme = u.protocol === "ws:" ? "http:" : u.protocol === "wss:" ? "https:" : u.protocol;
  return `${scheme}//${u.host}`;
}

// True when a request to `url` should carry the operator header: the API's
// own origin (its ws twin included) and one of W13's paths. Nothing else,
// ever: not another port, host or scheme, not another path.
export function operatorHeaderApplies(url: string, apiOrigin: string): boolean {
  let u: URL;
  let api: URL;
  try {
    u = new URL(url);
    api = new URL(apiOrigin);
  } catch {
    return false;
  }
  if (!["http:", "https:", "ws:", "wss:"].includes(u.protocol)) return false;
  if (u.username || u.password) return false;
  if (normalisedOrigin(u) !== `${api.protocol}//${api.host}`) return false;
  const p = u.pathname;
  return (
    p === OPERATOR_ROUTE ||
    p.startsWith("/api/v1/fos/canopy/") ||
    p === "/canopy" ||
    p.startsWith("/canopy/") ||
    // 2.2 T (T-24, Q-T-8): Terminals' routes, where Go serves this Mac's
    // paths only to the operator on this machine.
    p.startsWith(TERMINALS_PREFIX)
  );
}

export const TERMINALS_PREFIX = "/api/v1/fos/terminals/";
export const MACHINE_HEADER = "X-FOS-Machine-ID";

// True for the Terminals routes, which also get this Mac's machine id.
export function machineHeaderApplies(url: string, apiOrigin: string): boolean {
  if (!operatorHeaderApplies(url, apiOrigin)) return false;
  try {
    return new URL(url).pathname.startsWith(TERMINALS_PREFIX);
  } catch {
    return false;
  }
}

// The match patterns for webRequest's filter (the code above decides).
export function operatorUrlPatterns(apiOrigin: string): string[] {
  const api = new URL(apiOrigin);
  const ws = api.protocol === "https:" ? "wss:" : "ws:";
  const out: string[] = [];
  for (const scheme of [api.protocol, ws]) {
    out.push(`${scheme}//${api.host}${OPERATOR_ROUTE}*`);
    out.push(`${scheme}//${api.host}/api/v1/fos/canopy/*`);
    out.push(`${scheme}//${api.host}/canopy*`);
    out.push(`${scheme}//${api.host}${TERMINALS_PREFIX}*`);
  }
  return out;
}

// The parts of Electron's session this needs.
export interface HeaderDetails {
  url: string;
  requestHeaders: Record<string, string>;
  webContentsId?: number;
  webContents?: { id: number };
}
export interface WebRequestLike {
  onBeforeSendHeaders(
    filter: { urls: string[] },
    listener: (details: HeaderDetails, callback: (r: { requestHeaders: Record<string, string> }) => void) => void,
  ): void;
}

// Electron allows one onBeforeSendHeaders listener per session. Nothing else
// in the app registers one (checked when W13 landed); if something does
// later, it must go through this function so the two compose.
export function installOperatorHeader(opts: {
  webRequest: WebRequestLike;
  apiOrigin: () => string;
  secret: () => string | null;
  // Is this one of FounderOS's own windows (main window, Canopy window)?
  isFounderOSContents: (id: number) => boolean;
  // This Mac's own_machine row for a workspace (T-24, Q-T-8), or null.
  machineFor?: (workspace: string) => string | null;
}): void {
  const origin = opts.apiOrigin();
  opts.webRequest.onBeforeSendHeaders({ urls: operatorUrlPatterns(origin) }, (details, callback) => {
    const id = details.webContentsId ?? details.webContents?.id;
    // Main's own requests (checkOperator) have no web contents and set the
    // header themselves: leave them as they are.
    if (id === undefined) return callback({ requestHeaders: details.requestHeaders });
    const headers = { ...details.requestHeaders };
    // A page can't set either header for itself: whatever it sent is dropped.
    const own = new Set([OPERATOR_HEADER.toLowerCase(), MACHINE_HEADER.toLowerCase()]);
    for (const k of Object.keys(headers)) if (own.has(k.toLowerCase())) delete headers[k];
    const secret = opts.secret();
    if (secret && opts.isFounderOSContents(id) && operatorHeaderApplies(details.url, opts.apiOrigin())) {
      headers[OPERATOR_HEADER] = secret;
      // The machine id for the workspace the request names (X-Workspace-ID).
      if (opts.machineFor && machineHeaderApplies(details.url, opts.apiOrigin())) {
        const wsKey = Object.keys(headers).find((k) => k.toLowerCase() === WORKSPACE_HEADER.toLowerCase());
        const ws = wsKey ? headers[wsKey] : "";
        const machine = UUID.test(ws) ? opts.machineFor(ws) : null;
        if (machine && UUID.test(machine)) headers[MACHINE_HEADER] = machine;
      }
    }
    callback({ requestHeaders: headers });
  });
}

export type HeadersLike = { get(name: string): string | null };
export type OperatorFetch = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<{ ok: boolean; status: number; headers?: HeadersLike; json(): Promise<unknown> }>;

export const WORKSPACE_HEADER = "X-Workspace-ID";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The workspace a local call names (the window's, sent by the preload), or
// null when it names none or something that isn't a workspace id.
export function workspaceOf(raw: unknown): string | null {
  const w = raw && typeof raw === "object" ? (raw as { workspace?: unknown }).workspace : undefined;
  return typeof w === "string" && UUID.test(w) ? w : null;
}

// Main's own requests to the API retry a 429 (Go's per-IP limit, spent by a
// cold page load from the same loopback address): at most 3 tries, all
// started within 2 s of the first, each wait honouring Retry-After (seconds
// or an HTTP date; one longer than what is left of the 2 s ends the tries)
// and otherwise backing off 250 then 500 ms. The last answer comes back as
// it is, 429 included.
export const RETRY_429 = { tries: 3, withinMs: 2000, backoffMs: [250, 500] } as const;

export function retryAfterMs(h: HeadersLike | undefined, now: number): number | null {
  const v = h?.get("retry-after")?.trim();
  if (!v) return null;
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

export async function with429Retry<R extends { status: number; headers?: HeadersLike }>(
  send: () => Promise<R>,
  o: { sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<R> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  const deadline = now() + RETRY_429.withinMs;
  let res = await send();
  for (let attempt = 1; attempt < RETRY_429.tries && res.status === 429; attempt++) {
    const left = deadline - now();
    if (left <= 0) break;
    const asked = retryAfterMs(res.headers, now());
    // A server that asks for longer than is left gets its 429 back now,
    // never a try earlier than it asked for.
    if (asked !== null && asked > left) break;
    const wait = asked ?? Math.min(RETRY_429.backoffMs[attempt - 1] ?? RETRY_429.backoffMs[RETRY_429.backoffMs.length - 1], left);
    await sleep(wait);
    res = await send();
  }
  return res;
}

// The server's answer on operator mode. `settled` is false when the server
// couldn't say (a 429 after its retries, a 5xx, no connection): the caller
// must not keep that as "not the operator".
export type OperatorAnswer = { operator: boolean; settled: boolean };

// Asks the server whether this session is in operator mode, for the
// window's workspace when the call names one: in a demo workspace the host
// terminal resolves to its scripted fake, so the answer is
// {operator: false, reason: "demo_workspace"} and nothing local opens there
// (W12-29). A 429 is retried (with429Retry). Any failure, any answer but
// {operator: true}, or no secret is false.
export async function askOperator(
  apiUrl: string,
  secret: string | null,
  fetchFn: OperatorFetch,
  workspace?: string | null,
  retry: Parameters<typeof with429Retry>[1] = {},
): Promise<OperatorAnswer> {
  if (!secret) return { operator: false, settled: true };
  const headers: Record<string, string> = { [OPERATOR_HEADER]: secret, Accept: "application/json" };
  if (workspace && UUID.test(workspace)) headers[WORKSPACE_HEADER] = workspace;
  try {
    const res = await with429Retry(() => fetchFn(`${apiUrl.replace(/\/+$/, "")}${OPERATOR_ROUTE}`, { headers }), retry);
    if (res.status === 429 || res.status >= 500) return { operator: false, settled: false };
    if (!res.ok) return { operator: false, settled: true };
    const body = (await res.json()) as { operator?: unknown } | null;
    return { operator: body?.operator === true, settled: true };
  } catch {
    return { operator: false, settled: false };
  }
}

export async function checkOperator(apiUrl: string, secret: string | null, fetchFn: OperatorFetch, workspace?: string | null): Promise<boolean> {
  return (await askOperator(apiUrl, secret, fetchFn, workspace)).operator;
}

// The operator check with a short cache per key (window and workspace), so
// typing doesn't ask the server on every key. Only a settled answer is kept:
// a 429 or an unreachable server is "no" for this call and asked again on
// the next one, never remembered as "not the operator".
export function cachedOperatorCheck(
  ask: (workspace: string | null) => Promise<OperatorAnswer>,
  o: { ttlMs?: number; now?: () => number } = {},
): (key: string, workspace: string | null) => Promise<boolean> {
  const ttl = o.ttlMs ?? 2000;
  const now = o.now ?? Date.now;
  const cache = new Map<string, { at: number; ok: boolean }>();
  return async (key, workspace) => {
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttl) return hit.ok;
    const a = await ask(workspace);
    if (a.settled) cache.set(key, { at: now(), ok: a.operator });
    else cache.delete(key);
    return a.operator;
  };
}

export const NOT_OPERATOR =
  "This Mac's terminal and files open only for the install operator, in the FounderOS app on this Mac.";
