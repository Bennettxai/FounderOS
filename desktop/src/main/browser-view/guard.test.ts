import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { FOS_INVOKE_CHANNELS } from "../ipc/registry";
import { decideWindowOpen, isAllowedTopLevelUrl } from "../security/browser-local";
import { BROWSER_VIEW_CHANNELS, registerBrowserView } from "./host";

/**
 * C-52's rules: http and https only, popups in the same view or the system
 * browser (S's decideWindowOpen), operator only, a UUID window id, one
 * native view live at a time.
 */

type Handler = (event: unknown, payload: unknown) => Promise<unknown>;

function harness(operator = true) {
  const handlers = new Map<string, Handler>();
  const ipc = { handle: (c: string, h: Handler) => void handlers.set(c, h), on: () => {} };
  const children = new Set<unknown>();
  const win = {
    isDestroyed: () => false,
    getContentSize: () => [1440, 852],
    contentView: { addChildView: (v: unknown) => void children.add(v), removeChildView: (v: unknown) => void children.delete(v) },
  };
  const made: Array<{ closed: number; bounds: unknown[] }> = [];
  const host = registerBrowserView(ipc as never, {
    isOperator: async () => operator,
    window: () => win as never,
    create: () => {
      const rec = { closed: 0, bounds: [] as unknown[] };
      made.push(rec);
      return {
        setBounds: (b: unknown) => void rec.bounds.push(b),
        getBounds: () => ({ width: 1, height: 1 }),
        webContents: { close: () => void rec.closed++, isDestroyed: () => false },
      } as never;
    },
    navigate: (_v, url) => isAllowedTopLevelUrl(url),
  });
  const call = (c: string, p: unknown) => handlers.get(c)!({}, p);
  return { handlers, host, call, children, made };
}

const A = "01900000-0000-7000-8000-00000000000a";
const B = "01900000-0000-7000-8000-00000000000b";
const live = { rect: { x: 10, y: 10, w: 800, h: 600 }, zoom: 1, focused: true, dragging: false };

describe("browser_local host (C-52)", () => {
  test("registers exactly the five fos:browser-view channels, all listed in the registry", () => {
    const { handlers } = harness();
    assert.deepEqual([...handlers.keys()].sort(), [...BROWSER_VIEW_CHANNELS].sort());
    for (const c of BROWSER_VIEW_CHANNELS) assert.ok((FOS_INVOKE_CHANNELS as readonly string[]).includes(c), c);
  });

  test("loads http and https only", async () => {
    const { call } = harness();
    assert.deepEqual(await call("fos:browser-view:open", { windowId: A, url: "https://example.com" }), { ok: true });
    for (const url of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "chrome://settings"]) {
      assert.deepEqual(await call("fos:browser-view:open", { windowId: A, url }), { ok: false, reason: "refused" });
    }
  });

  test("popups open in the same view or the system browser, never a new window", () => {
    assert.equal(decideWindowOpen("https://example.com/x").action, "same-view");
    // Anything else is handed to openExternalSafely (https and mailto only), never a new FounderOS window.
    assert.notEqual(decideWindowOpen("javascript:alert(1)").action, "same-view");
  });

  test("refuses outside local operator mode and a bad window id", async () => {
    await assert.rejects(harness(false).call("fos:browser-view:open", { windowId: A, url: "https://example.com" }), /owner's Mac/);
    await assert.rejects(harness().call("fos:browser-view:open", { windowId: "../../etc", url: "https://example.com" }), /window id/);
  });

  test("one native view is live at a time; hidden when zoomed; closed on close", async () => {
    const { call, children, host, made } = harness();
    await call("fos:browser-view:open", { windowId: A, url: "https://a.example" });
    await call("fos:browser-view:open", { windowId: B, url: "https://b.example" });
    assert.equal(((await call("fos:browser-view:bounds", { windowId: A, ...live })) as { live: boolean }).live, true);
    assert.equal(((await call("fos:browser-view:bounds", { windowId: B, ...live })) as { live: boolean }).live, true);
    assert.equal(children.size, 1);
    assert.equal(host.live(), B);
    assert.deepEqual(await call("fos:browser-view:bounds", { windowId: B, ...live, zoom: 0.5 }), { live: false });
    assert.equal(children.size, 0);
    await call("fos:browser-view:close", { windowId: A });
    assert.equal(made[0].closed, 1);
    assert.equal(host.views.has(A), false);
  });

  test("a yes from the operator check stands for 2 s per workspace (bounds every frame never floods Go); a no is asked again", async () => {
    const handlers = new Map<string, Handler>();
    const ipc = { handle: (c: string, h: Handler) => void handlers.set(c, h), on: () => {} };
    let asked = 0;
    let answer = true;
    let t = 0;
    const win = { isDestroyed: () => false, getContentSize: () => [1440, 852], contentView: { addChildView: () => {}, removeChildView: () => {} } };
    registerBrowserView(ipc as never, {
      isOperator: async () => (asked++, answer),
      window: () => win as never,
      now: () => t,
      create: () => ({ setBounds: () => {}, getBounds: () => ({ width: 1, height: 1 }), webContents: { close: () => {}, isDestroyed: () => false } }) as never,
      navigate: () => true,
    });
    const call = (c: string, p: unknown) => handlers.get(c)!({}, p);
    await call("fos:browser-view:open", { windowId: A, url: "https://example.com", workspace: "w1" });
    for (let i = 0; i < 60; i++) await call("fos:browser-view:bounds", { windowId: A, ...live, workspace: "w1" });
    assert.equal(asked, 1);
    t = 2001;
    await call("fos:browser-view:bounds", { windowId: A, ...live, workspace: "w1" });
    assert.equal(asked, 2);
    answer = false;
    t = 5000;
    await assert.rejects(call("fos:browser-view:bounds", { windowId: A, ...live, workspace: "w1" }));
    await assert.rejects(call("fos:browser-view:bounds", { windowId: A, ...live, workspace: "w1" }));
    assert.equal(asked, 4);
  });
});
