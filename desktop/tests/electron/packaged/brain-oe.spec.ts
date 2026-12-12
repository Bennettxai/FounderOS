// W06-51: the packaged app against a local stack, OptimalEngine for real
// (research 04 §3.4, phase 2). The app runs hidden (FOS_HIDE_WINDOW=1) on a
// Go server of this checkout (server.ts: its own database and Redis) wired to
// a scratch OptimalEngine (test-server.mjs --oe: auth on, its own key and
// data, `oe` off the fakes; never :4200 or its data), with the llm fake off
// too, so Ask is honestly Not set up. Sign in, open /brain: the state is
// live on a dev engine. Add a text note in Files, see it in Recently learned
// within 10 s, find it by search, and in Files under its node.
//
// FOS_BRAIN_GO_PORT and FOS_BRAIN_OE_PORT pin the ports (default: free ones);
// FOS_BRAIN_OE_EMBEDDER=ollama uses Ollama's embedder (default none: keyword
// search, so the spec needs no Ollama).

import crypto from "node:crypto";
import { expect, test } from "@playwright/test";
import { launchPackaged, mainUrl, tempDir } from "./launch";
import { setUpTwoStep } from "./mfa";
import { startServer, type TestServer } from "./server";

let server: TestServer;
const NO_LLM_FAKES = "miosa,cintel,zernio,apify,stripe,worker,drive";

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  // A clean checkout's first scratch engine compiles RocksDB (oe-scratch.mjs).
  test.setTimeout(3_000_000);
  server = await startServer({
    port: process.env.FOS_BRAIN_GO_PORT ? Number(process.env.FOS_BRAIN_GO_PORT) : undefined,
    fakes: NO_LLM_FAKES,
    oe: {
      port: process.env.FOS_BRAIN_OE_PORT ? Number(process.env.FOS_BRAIN_OE_PORT) : undefined,
      embedder: process.env.FOS_BRAIN_OE_EMBEDDER === "ollama" ? "ollama" : "none",
    },
  });
});
test.afterAll(async () => {
  await server?.stop();
});

test("the packaged app: sign in, the Brain is live, a text note shows in Recently learned within 10 s, search finds it, and Files lists it under its node", async () => {
  test.setTimeout(600_000);
  const { app, logs } = await launchPackaged({ FOUNDEROS_API_URL: server.url }, { userData: tempDir("brain-oe") });
  try {
    const page = await app.firstWindow();
    await expect.poll(() => mainUrl(app), { timeout: 60_000 }).toMatch(new RegExp(`^${server.url}/login`));

    // The first owner (a fresh install needs no invite).
    await page.getByRole("button", { name: "Create an account" }).click();
    await page.getByLabel("Name").fill("Brain Owner");
    await page.getByLabel("Email").fill("brain-owner@packaged.test");
    await page.getByLabel("Password").fill(`Brain-${crypto.randomBytes(8).toString("hex")}!`);
    await page.getByRole("button", { name: "Create account" }).click();
    // An owner sets up two-step sign-in before any workspace route answers (W01-SEC-06b).
    await setUpTwoStep(page);
    await page.waitForURL(/\/welcome/, { timeout: 60_000 });

    // /brain: the stage's orb reads the state, and the state is live on the dev engine.
    await page.goto(`${server.url}/brain`);
    await expect(page.getByTestId("brain-orb")).toHaveAttribute("data-state", "live", { timeout: 60_000 });
    const state = await page.evaluate(async () => {
      const ws = localStorage.getItem("fos-workspace-id") ?? "";
      const r = await fetch("/api/v1/fos/brain/state", { credentials: "include", headers: { "X-Workspace-ID": ws } });
      return (await r.json()) as { state: string; engine: { kind: string; version: string | null } | null };
    });
    expect(state.state).toBe("live");
    expect(state.engine?.kind).toBe("dev");
    expect(state.engine?.version).toBeTruthy();

    // Add a text note in Files.
    const marker = `brainoe${crypto.randomBytes(4).toString("hex")}`;
    const title = `Packaged note ${marker}`;
    const add = page.getByRole("button", { name: "Add text" });
    await add.scrollIntoViewIfNeeded();
    await add.click();
    const dialog = page.getByRole("dialog", { name: "Add text" });
    await dialog.getByLabel("Title").fill(title);
    await dialog.getByLabel("Text").fill(`Written by the packaged app's Brain spec. The marker is ${marker}.`);
    const added = Date.now();
    await dialog.getByRole("button", { name: "Add to brain" }).click();

    // Recently learned shows it, indexed, within 10 s.
    const learned = page.getByTestId("brain-learned");
    await learned.scrollIntoViewIfNeeded();
    const item = learned.getByTestId("brain-learned-item").filter({ hasText: title });
    await expect(item).toBeVisible({ timeout: 10_000 });
    await expect(item).toHaveAttribute("data-status", "indexed", { timeout: Math.max(1_000, 10_000 - (Date.now() - added)) });
    console.log(`brain-oe: in Recently learned, indexed, after ${Date.now() - added} ms`);

    // Search finds it (the Ask box's type-ahead is /brain/search).
    const box = page.getByRole("textbox", { name: "Ask the brain" });
    await box.scrollIntoViewIfNeeded();
    await box.click();
    await box.pressSequentially(marker, { delay: 20 });
    await expect(page.getByTestId("brain-hit").filter({ hasText: marker }).first()).toBeVisible({ timeout: 10_000 });
    await box.fill("");

    // Files lists it under its node: a note added without a node lands in the
    // engine's inbox, which /brain/nodes now lists (W06-48).
    await page.reload();
    const nodes = page.getByTestId("brain-nodes");
    await nodes.scrollIntoViewIfNeeded();
    await nodes.getByRole("treeitem", { name: /^Inbox/ }).click();
    await expect(page.getByTestId("brain-node-files").getByRole("treeitem", { name: new RegExp(title) })).toBeVisible({ timeout: 10_000 });
  } catch (e) {
    console.log(logs.join(""));
    console.log(server.logs.join("").slice(-3000));
    throw e;
  } finally {
    await app.close();
  }
});
