// W01-SEC-05g (research 06 F-10): a deep link or a dev-relay callback the
// app didn't start never touches the cookie jar. Upstream installed any
// founderos://auth/callback?token= as the session, so any web page could sign
// the app into an attacker's account. The window stays hidden.

import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { fixtureDir, launch, serveStatic, type MainDiagnostics } from "./helpers";

test("unsolicited ?token=x and ?code=x&state=y leave the cookie jar unchanged", async () => {
  const web = await serveStatic(fixtureDir);
  const { app, logs } = await launch({ FOS_WEB_URL: web.url });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    const jar = () => app.evaluate(({ session }) => session.defaultSession.cookies.get({}));
    const before = await jar();
    const startUrl = page.url();

    const emit = (url: string) =>
      app.evaluate(({ app: electronApp }, link) => {
        electronApp.emit("open-url", { preventDefault() {} }, link);
      }, url);
    await emit("founderos://auth/callback?token=attacker-session");
    await emit("founderos://auth/callback?code=x&state=y");
    await emit("founderos://auth/callback?code=0123456789abcdef0123&state=never-issued");
    await emit("founderos://auth/callback");

    // The dev relay follows the same rule.
    // The relay logs its address once it is listening, which can be after the window loads.
    const RELAY = /development OAuth relay listening at (\S+)/;
    await expect.poll(() => RELAY.test(logs.join(""))).toBe(true);
    const relay = logs.join("").match(RELAY)![1];
    for (const q of ["token=attacker-session", "code=x&state=y"]) {
      const res = await fetch(`${relay}?${q}`);
      expect(res.status, q).toBe(403);
    }

    await expect.poll(() => logs.join("").match(/callback dropped/g)?.length ?? 0).toBe(6);
    expect(await jar()).toEqual(before);
    expect(await app.evaluate(() => (globalThis as unknown as { __fosMainDiagnostics: MainDiagnostics }).__fosMainDiagnostics.pendingSignIns())).toBe(0);
    // The window was never sent anywhere.
    expect(page.url()).toBe(startUrl);
    expect(logs.join("")).toContain("token callbacks are not accepted");
    expect(logs.join("")).toContain("unknown or used state");
  } finally {
    await app.close();
    await web.close();
  }
});

test("founderos://connections/<slug> still opens Connections (M10-U04 unchanged)", async () => {
  const web = await serveStatic(fixtureDir);
  const { app } = await launch({ FOS_WEB_URL: web.url });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    await app.evaluate(({ app: electronApp }) => {
      electronApp.emit("open-url", { preventDefault() {} }, "founderos://connections/gmail");
    });
    await page.waitForURL(/\/connections#gmail$/);
  } finally {
    await app.close();
    await web.close();
  }
});

// W01-SEC-15a (2026-11-25): the production session cookie is SameSite=Lax.
// The desktop sign-in exchange is the one flow where the cookie is set on a
// request the page didn't make: handleAuthCallback (src/main/index.ts) posts
// the code with session.defaultSession.fetch from the main process, then
// loads the web app on the server's own origin (D9). A stand-in API answers
// the exchange with the Set-Cookie the Go server writes in production
// (handlers/auth_cookie.go: Path=/, HttpOnly, Secure, SameSite=Lax), plus a
// SameSite=None probe cookie. The Lax cookie must be stored, sent on the
// window's navigation and on the page's own calls; the control, a page on
// another site (localhost, not 127.0.0.1), gets the None probe sent and the
// Lax session withheld, so the check would see a flow that needed None.
test("the desktop exchange's production cookie (Secure, HttpOnly, SameSite=Lax) signs the window in on the server's origin", async () => {
  const seen: { path: string; cookie: string }[] = [];
  const api = http.createServer((req, res) => {
    const path = new URL(req.url || "/", "http://x").pathname;
    seen.push({ path, cookie: req.headers.cookie ?? "" });
    if (req.method === "POST" && path === "/api/v1/fos/auth/desktop/exchange") {
      res.writeHead(204, {
        "Set-Cookie": [
          "better-auth.session_token=probe-token.probe-sig; Path=/; Max-Age=604800; HttpOnly; Secure; SameSite=Lax",
          "fos_probe_none=1; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=None",
        ],
      });
      res.end();
      return;
    }
    if (path === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!doctype html><title>FounderOS</title><div id=root></div>");
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("{}");
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  const port = (api.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  // The control page, on another site.
  const other = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><title>other</title><script>fetch("${origin}/api/v1/cross-site", { credentials: "include", mode: "no-cors" }).then(() => { document.title = "sent"; }, () => { document.title = "sent"; });</script>`);
  });
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
  const otherPort = (other.address() as AddressInfo).port;

  const { app } = await launch({ FOS_WEB_URL: `${origin}/`, FOUNDEROS_API_URL: origin });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    expect(new URL(page.url()).origin).toBe(origin);

    // What handleAuthCallback does: post the code from the main process.
    const status = await app.evaluate(async ({ session }, url) => {
      const res = await session.defaultSession.fetch(`${url}/api/v1/fos/auth/desktop/exchange`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "0123456789abcdef0123", code_verifier: "v".repeat(43) }),
        credentials: "include",
      });
      await session.defaultSession.cookies.flushStore();
      return res.status;
    }, origin);
    expect(status).toBe(204);

    const jar = await app.evaluate(({ session }, url) => session.defaultSession.cookies.get({ url }), origin);
    const sessionCookie = jar.find((c) => c.name === "better-auth.session_token");
    expect(sessionCookie, JSON.stringify(jar)).toBeTruthy();
    expect(sessionCookie).toMatchObject({ value: "probe-token.probe-sig", secure: true, httpOnly: true, sameSite: "lax" });

    // Then the window loads the web app on the server (a top-level navigation)
    // and the page calls its API (same origin): both carry the session.
    await page.goto(`${origin}/`);
    await page.evaluate(() => fetch("/api/v1/auth/session", { credentials: "include" }).then((r) => r.status));
    const nav = seen.filter((s) => s.path === "/").at(-1);
    const call = seen.filter((s) => s.path === "/api/v1/auth/session").at(-1);
    expect(nav?.cookie).toContain("better-auth.session_token=probe-token.probe-sig");
    expect(call?.cookie).toContain("better-auth.session_token=probe-token.probe-sig");

    // Control: a cross-site page's request carries the None probe, never the Lax session.
    await app.evaluate(async ({ BrowserWindow }, url) => {
      const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
      await w.loadURL(url);
    }, `http://localhost:${otherPort}/`);
    await expect.poll(() => seen.filter((s) => s.path === "/api/v1/cross-site").length, { timeout: 15_000 }).toBeGreaterThan(0);
    const cross = seen.filter((s) => s.path === "/api/v1/cross-site").at(-1)!;
    expect(cross.cookie).toContain("fos_probe_none=1");
    expect(cross.cookie).not.toContain("better-auth.session_token");
  } finally {
    await app.close();
    await new Promise<void>((resolve) => api.close(() => resolve()));
    await new Promise<void>((resolve) => other.close(() => resolve()));
  }
});

// W01-SEC-15a: OAuth callbacks are top-level GET navigations from the
// provider's site. A stand-in provider page on another site (localhost)
// sends the window to the sign-in callback, which sets the production cookie
// (Secure, HttpOnly, SameSite=Lax) and redirects into the app: the cookie is
// stored and sent on the redirect. A later provider return to a Connections
// callback (M10), also cross-site and top-level, carries the session too.
test("OAuth callbacks reached cross-site set and carry the SameSite=Lax session", async () => {
  const seen: { path: string; cookie: string }[] = [];
  const api = http.createServer((req, res) => {
    const path = new URL(req.url || "/", "http://x").pathname;
    seen.push({ path, cookie: req.headers.cookie ?? "" });
    if (path === "/api/v1/auth/google/callback/login") {
      res.writeHead(302, {
        Location: "/",
        "Set-Cookie": "better-auth.session_token=oauth-token.oauth-sig; Path=/; Max-Age=604800; HttpOnly; Secure; SameSite=Lax",
      });
      res.end();
      return;
    }
    if (path === "/api/v1/integrations/google/callback") {
      res.writeHead(302, { Location: "/connections" });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><title>FounderOS</title><div id=root></div>");
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  const provider = http.createServer((req, res) => {
    const next = new URL(req.url || "/", "http://x").searchParams.get("next") ?? "";
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><title>provider</title><script>location.href = ${JSON.stringify(next)};</script>`);
  });
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const providerUrl = (next: string) => `http://localhost:${(provider.address() as AddressInfo).port}/consent?next=${encodeURIComponent(next)}`;

  const { app } = await launch({ FOS_WEB_URL: `${origin}/`, FOUNDEROS_API_URL: origin });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    const visit = (url: string) =>
      app.evaluate(async ({ BrowserWindow }, u) => {
        const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
        await w.loadURL(u);
        await new Promise((r) => setTimeout(r, 1500));
        const at = w.webContents.getURL();
        w.destroy();
        return at;
      }, url);

    // Sign-in callback: set on a cross-site top-level navigation, sent on the redirect.
    expect(await visit(providerUrl(`${origin}/api/v1/auth/google/callback/login?code=c&state=s`))).toBe(`${origin}/`);
    const jar = await app.evaluate(({ session }, url) => session.defaultSession.cookies.get({ url }), origin);
    expect(jar.find((c) => c.name === "better-auth.session_token")).toMatchObject({ value: "oauth-token.oauth-sig", secure: true, httpOnly: true, sameSite: "lax" });
    const landing = seen.filter((s) => s.path === "/").at(-1);
    expect(landing?.cookie).toContain("better-auth.session_token=oauth-token.oauth-sig");

    // Connections callback: the existing Lax session rides the cross-site top-level GET.
    expect(await visit(providerUrl(`${origin}/api/v1/integrations/google/callback?code=c&state=s`))).toBe(`${origin}/connections`);
    const cb = seen.filter((s) => s.path === "/api/v1/integrations/google/callback").at(-1);
    expect(cb?.cookie).toContain("better-auth.session_token=oauth-token.oauth-sig");
  } finally {
    await app.close();
    await new Promise<void>((resolve) => api.close(() => resolve()));
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  }
});
