import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  checkWebServer,
  connectUrl,
  DEFAULT_DEV_WEB_URL,
  isConnectPageRequest,
  isWebAppUrl,
  resolveWebTarget,
  urlOrigin,
  WEB_ROUTES,
  webAppOrigin,
  webUrl,
} from "./web-target";

const packagedRendererRoot = "/app/.vite/renderer/main_window";

test("development loads the web dev server on 127.0.0.1:5300 by default", () => {
  const target = resolveWebTarget({ isPackaged: false, packagedRendererRoot, env: {} });
  assert.deepEqual(target, { kind: "dev-server", baseUrl: DEFAULT_DEV_WEB_URL });
  assert.equal(webUrl(target), "http://127.0.0.1:5300/");
});

test("FOS_WEB_URL overrides the dev URL and FOS_WEB_PORT the port", () => {
  const byUrl = resolveWebTarget({
    isPackaged: false,
    packagedRendererRoot,
    env: { FOS_WEB_URL: "http://localhost:6000/app", FOS_WEB_PORT: "7000" },
  });
  assert.equal(byUrl.baseUrl, "http://localhost:6000/app/");
  assert.equal(webUrl(byUrl, WEB_ROUTES.connections), "http://localhost:6000/app/connections");

  const byPort = resolveWebTarget({ isPackaged: false, packagedRendererRoot, env: { FOS_WEB_PORT: "7000" } });
  assert.equal(byPort.baseUrl, "http://127.0.0.1:7000/");
  assert.throws(() =>
    resolveWebTarget({ isPackaged: false, packagedRendererRoot, env: { FOS_WEB_URL: "file:///x" } }),
  );
});

// D9 (W02-19): packaged, the page comes from the server the app talks to.
test("packaged gives the server kind on FOUNDEROS_API_URL, whatever the dev variables say", () => {
  const target = resolveWebTarget({
    isPackaged: true,
    packagedRendererRoot,
    env: { FOUNDEROS_API_URL: "http://127.0.0.1:8898", FOS_WEB_URL: "http://127.0.0.1:5300", FOS_RENDERER_DIR: "/elsewhere" },
  });
  assert.deepEqual(target, { kind: "server", baseUrl: "http://127.0.0.1:8898/", rendererRoot: packagedRendererRoot });
  assert.equal(webUrl(target, WEB_ROUTES.chat), "http://127.0.0.1:8898/chat");
  // The default is the dev-local server.
  const byDefault = resolveWebTarget({ isPackaged: true, packagedRendererRoot, env: {} });
  assert.equal(byDefault.baseUrl, "http://127.0.0.1:8801/");
  // A hosted server with a path keeps it.
  const hosted = resolveWebTarget({ isPackaged: true, packagedRendererRoot, env: { FOUNDEROS_API_URL: "https://app.example.test/fos/" } });
  assert.equal(webUrl(hosted, WEB_ROUTES.settings), "https://app.example.test/fos/settings");
});

test("FOS_RENDERER_DIR serves a build over app:// in development", () => {
  const target = resolveWebTarget({
    isPackaged: false,
    packagedRendererRoot,
    env: { FOS_RENDERER_DIR: "fixture" },
  });
  assert.equal(target.kind, "app-protocol");
  assert.equal(target.kind === "app-protocol" && target.rendererRoot, path.resolve("fixture"));
});

test("isWebAppUrl matches scheme and host, not string prefixes", () => {
  const dev = resolveWebTarget({ isPackaged: false, packagedRendererRoot, env: {} });
  assert.equal(isWebAppUrl(dev, "http://127.0.0.1:5300/settings"), true);
  assert.equal(isWebAppUrl(dev, "http://127.0.0.1:53001/"), false);
  assert.equal(isWebAppUrl(dev, "https://example.com/"), false);
  assert.equal(isWebAppUrl(dev, "file:///etc/passwd"), false);
  const rendered = resolveWebTarget({ isPackaged: false, packagedRendererRoot, env: { FOS_RENDERER_DIR: "/r" } });
  assert.equal(isWebAppUrl(rendered, "app://localhost/brain"), true);
  assert.equal(isWebAppUrl(rendered, "app://other/"), false);
  assert.equal(isWebAppUrl(rendered, "not a url"), false);
  const packaged = resolveWebTarget({ isPackaged: true, packagedRendererRoot, env: { FOUNDEROS_API_URL: "http://127.0.0.1:8801" } });
  assert.equal(isWebAppUrl(packaged, "http://127.0.0.1:8801/brain"), true);
  assert.equal(isWebAppUrl(packaged, "app://localhost/brain"), false, "app:// is only the /connect fallback");
});

// CR17: the sender check and the navigation lock trust webAppOrigin().
test("webAppOrigin follows the target: the dev server, FOS_WEB_URL, app://", () => {
  const dev = resolveWebTarget({ isPackaged: false, packagedRendererRoot: "/r", env: {} });
  assert.equal(webAppOrigin(dev), "http://127.0.0.1:5300");
  const url = resolveWebTarget({ isPackaged: false, packagedRendererRoot: "/r", env: { FOS_WEB_URL: "http://127.0.0.1:8801/" } });
  assert.equal(webAppOrigin(url), "http://127.0.0.1:8801");
  const rendered = resolveWebTarget({ isPackaged: false, packagedRendererRoot: "/r", env: { FOS_RENDERER_DIR: "/r" } });
  assert.equal(webAppOrigin(rendered), "app://localhost");
  // D9: the server's own origin.
  const packaged = resolveWebTarget({ isPackaged: true, packagedRendererRoot: "/r", env: { FOUNDEROS_API_URL: "https://app.example.test/fos" } });
  assert.equal(webAppOrigin(packaged), "https://app.example.test");
  assert.equal(webAppOrigin(resolveWebTarget({ isPackaged: true, packagedRendererRoot: "/r", env: {} })), "http://127.0.0.1:8801");
  assert.equal(urlOrigin("http://127.0.0.1:18801/x"), "http://127.0.0.1:18801");
  assert.notEqual(urlOrigin("http://127.0.0.1:88011/"), webAppOrigin(url), "88011 is no port at all");
  assert.equal(isWebAppUrl(url, "http://127.0.0.1:88011/"), false);
  assert.equal(urlOrigin("about:blank"), "");
  assert.equal(urlOrigin("nope"), "");
});

// D9 start-up (W02-19): GET /health within 3 s, then GET / must be text/html.
type FakeAnswer = { status: number; type?: string } | Error | "hang";
function fakeFetch(answers: Record<string, FakeAnswer>) {
  const seen: string[] = [];
  const impl = async (url: string, init?: { signal?: AbortSignal }) => {
    seen.push(url);
    const a = answers[new URL(url).pathname];
    if (a === undefined) throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } } as ErrorOptions);
    if (a instanceof Error) throw a;
    if (a === "hang") {
      return new Promise<never>((_r, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    }
    return { ok: a.status >= 200 && a.status < 300, status: a.status, headers: { get: (n: string) => (n.toLowerCase() === "content-type" ? a.type ?? null : null) } };
  };
  return { impl, seen };
}

test("checkWebServer: health, then the page", async () => {
  const good = fakeFetch({ "/health": { status: 200, type: "application/json" }, "/": { status: 200, type: "text/html; charset=utf-8" } });
  assert.deepEqual(await checkWebServer("http://127.0.0.1:8898", good.impl), { ok: true });
  assert.deepEqual(good.seen, ["http://127.0.0.1:8898/health", "http://127.0.0.1:8898/"]);

  const dead = await checkWebServer("http://127.0.0.1:9", fakeFetch({}).impl);
  assert.equal(dead.ok, false);
  assert.equal(!dead.ok && dead.reason, "unreachable");
  assert.match(!dead.ok ? dead.error : "", /ECONNREFUSED/);

  const sick = await checkWebServer("http://127.0.0.1:9", fakeFetch({ "/health": { status: 503 } }).impl);
  assert.deepEqual(sick, { ok: false, reason: "unreachable", error: "GET /health answered HTTP 503" });

  // A server without FOS_WEB_DIR: the firewall's 404 on /.
  const noWeb = await checkWebServer("http://127.0.0.1:9", fakeFetch({ "/health": { status: 200 }, "/": { status: 404, type: "text/plain" } }).impl);
  assert.deepEqual(noWeb, { ok: false, reason: "no_web", error: "GET / answered HTTP 404 (text/plain), not the web app" });
  const json = await checkWebServer("http://127.0.0.1:9", fakeFetch({ "/health": { status: 200 }, "/": { status: 200, type: "application/json" } }).impl);
  assert.equal(!json.ok && json.reason, "no_web");

  // A path prefix is kept.
  const prefixed = fakeFetch({ "/fos/health": { status: 200 }, "/fos/": { status: 200, type: "text/html" } });
  assert.deepEqual(await checkWebServer("https://app.example.test/fos", prefixed.impl), { ok: true });
});

test("checkWebServer gives up after its timeout", async () => {
  const started = Date.now();
  const hung = await checkWebServer("http://127.0.0.1:9", fakeFetch({ "/health": "hang" }).impl, 200);
  assert.equal(!hung.ok && hung.reason, "unreachable");
  assert.match(!hung.ok ? hung.error : "", /no answer within/);
  assert.ok(Date.now() - started < 2000);
});

test("connectUrl and what app:// serves in server mode", () => {
  const u = new URL(connectUrl("unreachable", "http://127.0.0.1:8801/", "fetch failed: ECONNREFUSED"));
  assert.equal(`${u.protocol}//${u.host}${u.pathname}`, "app://localhost/connect");
  assert.equal(u.searchParams.get("reason"), "unreachable");
  assert.equal(u.searchParams.get("server"), "http://127.0.0.1:8801");
  assert.equal(u.searchParams.get("error"), "fetch failed: ECONNREFUSED");
  assert.equal(new URL(connectUrl("no_web", "http://x", "e".repeat(900))).searchParams.get("error")!.length, 500);
  assert.equal(isConnectPageRequest("app://localhost/connect?reason=no_web"), true);
  assert.equal(isConnectPageRequest("app://localhost/assets/index-abc.js"), true);
  assert.equal(isConnectPageRequest("app://localhost/brand/founderos-mark.png"), true);
  assert.equal(isConnectPageRequest("app://localhost/"), false);
  assert.equal(isConnectPageRequest("app://localhost/settings"), false);
  assert.equal(isConnectPageRequest("app://localhost/connections"), false);
  assert.equal(isConnectPageRequest("nope"), false);
});
