// W02-20, the proof of D9: the packaged app, hidden, against a real Go server
// (server.ts: this checkout, its own database, fakes on, FOS_WEB_DIR on a
// production build), with upstream's cookie code unchanged. Sign up the first
// owner and set up two-step sign-in at /mfa (W01-SEC-06b), sign out, sign in
// with the password and a code; the session cookie is the server's; a CSRF-
// protected write answers 200; the notification stream opens; no CSP
// violation; quit and relaunch: still signed in, on the configured landing
// (FOS_LANDING: Work by default, Home when set to home; P-17).

import { expect, test, type Page } from "@playwright/test";
import { diag, launchPackaged, mainUrl, tempDir } from "./launch";
import { enterTwoStepCode, setUpTwoStep } from "./mfa";
import { startServer, type TestServer } from "./server";

let server: TestServer;

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  test.setTimeout(900_000);
  server = await startServer();
});
test.afterAll(async () => {
  await server?.stop();
});

async function watchCsp(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const g = globalThis as unknown as { __csp?: string[]; document: { addEventListener(t: string, l: (e: { violatedDirective: string; blockedURI: string }) => void): void } };
    g.__csp = [];
    g.document.addEventListener("securitypolicyviolation", (e) => g.__csp!.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  return () => page.evaluate(() => (globalThis as unknown as { __csp: string[] }).__csp);
}

test("packaged sign-in works on the server's origin and stays signed in across a relaunch", async () => {
  test.setTimeout(600_000);
  const userData = tempDir("signin");
  const email = "owner@packaged.test";
  const password = "Packaged-pass-1!";
  let { app, logs } = await launchPackaged({ FOUNDEROS_API_URL: server.url }, { userData });
  try {
    let page = await app.firstWindow();
    const refused: string[] = [];
    const onConsole = (m: { text(): string }) => {
      if (/Content Security Policy|Refused to/i.test(m.text())) refused.push(m.text());
    };
    page.on("console", onConsole);
    await expect.poll(() => mainUrl(app), { timeout: 60_000 }).toMatch(new RegExp(`^${server.url}/login`));
    // D9: the server target, loaded from the server (no /connect problem).
    expect(await diag(app, (d) => d.webTarget())).toEqual({ kind: "server", baseUrl: `${server.url}/` });
    expect(await diag(app, (d) => d.serverProblem())).toBeNull();
    let csp = await watchCsp(page);

    // Sign up the first owner.
    await page.getByRole("button", { name: "Create an account" }).click();
    await page.getByLabel("Name").fill("Packaged Owner");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Create account" }).click();
    // An owner sets up two-step sign-in before any workspace route answers.
    const factor = await setUpTwoStep(page);
    await page.waitForURL(/\/welcome/, { timeout: 60_000 });

    // The session cookie belongs to the server's origin.
    const cookies = await app.evaluate(({ session }, url) => session.defaultSession.cookies.get({ url }), server.url);
    expect(cookies.map((c) => c.name)).toContain("better-auth.session_token");

    // A CSRF-protected write, from the page, same origin: 200.
    const write = await page.evaluate(async () => {
      const ws = localStorage.getItem("fos-workspace-id");
      const csrf = (await (await fetch("/api/v1/auth/csrf", { credentials: "include" })).json()) as { csrf_token: string };
      const res = await fetch("/api/v1/fos/settings/profile", {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf.csrf_token, "X-Workspace-ID": ws ?? "" },
        body: JSON.stringify({ name: "Packaged Workspace" }),
      });
      return { status: res.status, ws };
    });
    expect(write.ws).toBeTruthy();
    expect(write.status).toBe(200);

    // The notification stream opens as an event stream.
    const stream = await page.evaluate(async () => {
      const ctl = new AbortController();
      const res = await fetch("/api/v1/notifications/stream", { credentials: "include", signal: ctl.signal });
      const type = res.headers.get("content-type");
      ctl.abort();
      return { status: res.status, type };
    });
    expect(stream.status).toBe(200);
    expect(stream.type).toContain("text/event-stream");

    // Sign out, then sign in through the page.
    await page.evaluate(async () => {
      const csrf = (await (await fetch("/api/v1/auth/csrf", { credentials: "include" })).json()) as { csrf_token: string };
      await fetch("/api/v1/auth/sign-out", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf.csrf_token }, body: "{}" });
    });
    await page.goto(`${server.url}/`);
    await page.waitForURL(/\/login/);
    csp = await watchCsp(page);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    // The password alone gives a challenge, not a session; the code completes it.
    await enterTwoStepCode(page, factor);
    await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60_000 });
    await expect(page.locator("main").first()).toBeVisible();
    expect(await csp()).toEqual([]);

    // Quit and relaunch on the same profile: still signed in, on the configured
    // landing. The window loads /, which redirects to FOS_LANDING (P-16, P-17).
    await app.evaluate(({ session }) => session.defaultSession.cookies.flushStore());
    await app.close();
    ({ app, logs } = await launchPackaged({ FOUNDEROS_API_URL: server.url }, { userData }));
    page = await app.firstWindow();
    page.on("console", onConsole);
    await expect.poll(() => mainUrl(app), { timeout: 60_000 }).toBe(`${server.url}/`);
    const landing = process.env.FOS_LANDING === "home" ? "/home" : "/work";
    await expect.poll(() => new URL(page.url()).pathname, { timeout: 60_000 }).toMatch(new RegExp(`^${landing}(/|$)`));
    await expect(page.locator("main").first()).toBeVisible({ timeout: 60_000 });
    csp = await watchCsp(page);
    await page.waitForTimeout(1000);
    expect(await csp()).toEqual([]);
    expect(refused).toEqual([]);
  } catch (e) {
    console.log(logs.join(""));
    console.log(server.logs.join("").slice(-3000));
    throw e;
  } finally {
    await app.close();
  }
});
