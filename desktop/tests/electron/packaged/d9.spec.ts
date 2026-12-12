// W02-19 (D9) in the packaged app, hidden: the window loads the web app from
// the server it talks to, after checking it (GET /health, then GET / must be
// text/html). When it can't, it shows app://localhost/connect, "can't reach
// your server", with the address, the reason and the real error, and Retry
// loads the server's page once the server is up.

import { expect, test } from "@playwright/test";
import { diag, launchPackaged, mainUrl } from "./launch";
import { freePort, startServer, type TestServer } from "./server";

test.describe.configure({ mode: "serial" });

test("a dead port: /connect shows the address and unreachable; Retry after the server starts loads / from it", async () => {
  test.setTimeout(900_000);
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const { app, logs } = await launchPackaged({ FOUNDEROS_API_URL: url });
  let server: TestServer | undefined;
  try {
    const page = await app.firstWindow();
    await expect.poll(() => mainUrl(app), { timeout: 30_000 }).toMatch(/^app:\/\/localhost\/connect\?/);
    await page.waitForLoadState("domcontentloaded");
    const connect = page.getByTestId("connect-page");
    await expect(connect).toHaveAttribute("data-reason", "unreachable");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("FounderOS can't reach your server");
    await expect(page.getByTestId("connect-server")).toHaveText(url);
    await expect(page.getByTestId("connect-error")).not.toBeEmpty();
    expect(await diag(app, (d) => d.webTarget())).toEqual({ kind: "server", baseUrl: `${url}/` });
    expect(await diag(app, (d) => d.serverProblem()?.reason)).toBe("unreachable");

    // Retry while it is still down: the page stays, with the new error.
    await page.getByTestId("connect-retry").click();
    await expect(page.getByTestId("connect-retry")).toBeEnabled({ timeout: 15_000 });
    await expect(connect).toHaveAttribute("data-reason", "unreachable");

    // The server comes up on that port; Retry loads its page.
    server = await startServer({ port });
    await page.getByTestId("connect-retry").click();
    await expect.poll(() => mainUrl(app), { timeout: 30_000 }).toMatch(new RegExp(`^${url}/`));
    const served = await app.firstWindow();
    await expect(served.getByRole("heading", { name: /Sign in|Create your account/ })).toBeVisible({ timeout: 30_000 });
    // The page is the server's own origin, and so is the API (CR17, D9).
    expect(await served.evaluate(() => { const g = globalThis as unknown as { location: { origin: string }; fos: { apiUrl: string } }; return [g.location.origin, g.fos.apiUrl]; })).toEqual([url, url]);
    expect(await diag(app, (d) => d.serverProblem())).toBeNull();
  } catch (e) {
    console.log(logs.join(""));
    throw e;
  } finally {
    await app.close();
    await server?.stop();
  }
});

test("a server without FOS_WEB_DIR: /connect says no_web", async () => {
  test.setTimeout(900_000);
  const server = await startServer({ web: false });
  const { app, logs } = await launchPackaged({ FOUNDEROS_API_URL: server.url });
  try {
    const page = await app.firstWindow();
    await expect.poll(() => mainUrl(app), { timeout: 30_000 }).toMatch(/^app:\/\/localhost\/connect\?/);
    await expect(page.getByTestId("connect-page")).toHaveAttribute("data-reason", "no_web");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your server isn't serving FounderOS");
    await expect(page.getByTestId("connect-server")).toHaveText(server.url);
    await expect(page.getByTestId("connect-error")).toContainText("GET / answered HTTP 404");
    // app:// serves only /connect: no other app route runs off the server's origin.
    const other = await page.evaluate(async () => (await fetch("app://localhost/settings")).status);
    expect(other).toBe(404);
  } catch (e) {
    console.log(logs.join(""));
    throw e;
  } finally {
    await app.close();
    await server.stop();
  }
});
