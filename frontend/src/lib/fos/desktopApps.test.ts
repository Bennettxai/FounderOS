// FounderOS W13-05, W13-06: deep links and app curation in the desktop.
import { afterEach, describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";
import {
  FAIL_CLOSED_SHOWN,
  appIdForModule,
  desktopApps,
  installOpenGate,
  isModuleShown,
  knownAppIds,
  loadDesktopApps,
  moduleShownNow,
  parseDeepLink,
  resetDesktopApps,
} from "./desktopApps";

const curatedNotReady = { curated: true, ready: false, shown: FAIL_CLOSED_SHOWN, failedClosed: null };

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

afterEach(() => resetDesktopApps());

describe("deep links", () => {
  it("open=terminal opens the terminal", () => {
    expect(parseDeepLink("?open=terminal")).toEqual({ open: "terminal", app: null });
    expect(parseDeepLink("?open=notes&app=a1b2")).toEqual({ open: "notes", app: "a1b2" });
    expect(parseDeepLink("?open=tasks").open).toBe("tasks");
  });

  it("unknown open is ignored", () => {
    expect(parseDeepLink("?open=rm%20-rf").open).toBeNull();
    expect(parseDeepLink("?open=javascript:alert(1)").open).toBeNull();
    expect(parseDeepLink("?open=__proto__").open).toBeNull();
    expect(parseDeepLink("?open=constructor").open).toBeNull();
    expect(parseDeepLink("?app=../../etc").app).toBeNull();
    expect(parseDeepLink("").open).toBeNull();
  });

  it("knows the registry ids and the shell apps", () => {
    const ids = knownAppIds();
    for (const id of ["terminal", "notes", "tasks", "crm", "code", "osa-apps"]) expect(ids).toContain(id);
  });
});

describe("curation", () => {
  it("maps window modules to their app", () => {
    expect(appIdForModule("canvas-note-123")).toBe("notes");
    expect(appIdForModule("workspace-app-x")).toBe("apps");
    expect(appIdForModule("osa-app-9")).toBe("osa-apps");
    expect(appIdForModule("folder-1")).toBe("folder");
    expect(appIdForModule("terminal")).toBe("terminal");
  });

  it("shows only what FounderOS marks shown", async () => {
    resetDesktopApps(curatedNotReady);
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, {
        available: true,
        url: "http://127.0.0.1:5273/window",
        reason: null,
        apps: [
          { id: "terminal", shown: true, reason: null },
          { id: "notes", shown: true, reason: null },
          { id: "crm", shown: false, reason: "Its routes aren't mounted." },
          { id: "tasks", shown: false, reason: "Its routes aren't mounted." },
        ],
      }),
    );
    const s = await loadDesktopApps(fetchImpl);
    expect(fetchImpl).toHaveBeenCalledWith("/api/v1/fos/desktop/apps", expect.objectContaining({ credentials: "include" }));
    expect(s.failedClosed).toBeNull();
    expect(isModuleShown(s, "terminal")).toBe(true);
    expect(isModuleShown(s, "canvas-note-1")).toBe(true);
    expect(isModuleShown(s, "crm")).toBe(false);
    expect(isModuleShown(s, "tasks")).toBe(false);
    expect(isModuleShown(s, "agents")).toBe(false); // not listed: hidden
    expect(isModuleShown(s, "desktop-settings")).toBe(true); // the desktop itself
    expect(isModuleShown(s, "folder-a")).toBe(true);
  });

  it("fails closed to the desktop and the Terminal when the route fails", async () => {
    for (const fetchImpl of [
      vi.fn(async () => jsonResponse(404, { error: { code: "not_found" } })),
      vi.fn(async () => jsonResponse(200, { nope: true })),
      vi.fn(async () => {
        throw new TypeError("network down");
      }),
    ]) {
      resetDesktopApps(curatedNotReady);
      const s = await loadDesktopApps(fetchImpl);
      expect(s.ready).toBe(true);
      expect(s.failedClosed).not.toBeNull();
      expect(isModuleShown(s, "terminal")).toBe(true);
      expect(isModuleShown(s, "notes")).toBe(true);
      expect(isModuleShown(s, "crm")).toBe(false);
      expect(isModuleShown(s, "workspace-app-1")).toBe(false);
    }
  });

  it("before FounderOS answers, the fail-closed set applies", () => {
    resetDesktopApps(curatedNotReady);
    expect(moduleShownNow("terminal")).toBe(true);
    expect(moduleShownNow("projects")).toBe(false);
  });

  it("upstream's own build is not curated", async () => {
    resetDesktopApps({ curated: false, ready: true, shown: FAIL_CLOSED_SHOWN, failedClosed: null });
    const fetchImpl = vi.fn();
    await loadDesktopApps(fetchImpl as never);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(moduleShownNow("crm")).toBe(true);
  });

  it("the open gate refuses hidden apps whoever asks", () => {
    resetDesktopApps(curatedNotReady);
    const opened: string[] = [];
    const store = { ...writable(0), openWindow: (m: string) => void opened.push(m) };
    installOpenGate(store);
    installOpenGate(store); // idempotent: one wrapper
    store.openWindow("crm");
    store.openWindow("terminal");
    store.openWindow("canvas-note-5");
    expect(opened).toEqual(["terminal", "canvas-note-5"]);
    expect(get(desktopApps).curated).toBe(true);
  });
});
