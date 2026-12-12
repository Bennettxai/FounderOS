// FounderOS W13-02: the desktop build FounderOS serves talks only to its own origin.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

async function loadRuntime() {
  vi.resetModules();
  return import("./runtime");
}

describe("FounderOS same-origin desktop build", () => {
  beforeEach(() => {
    localStorage.clear();
    Reflect.deleteProperty(window, "electron");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    Reflect.deleteProperty(window, "electron");
  });

  it("same origin when flagged", async () => {
    vi.stubEnv("VITE_FOS_SAME_ORIGIN", "1");
    const rt = await loadRuntime();
    const origin = window.location.origin;

    expect(rt.FOS_SAME_ORIGIN).toBe(true);
    expect(rt.LOCAL_BACKEND_URL).toBe("");
    expect(rt.getBackendUrl()).toBe(origin);
    expect(rt.getDefaultCloudBackendUrl()).toBe(origin);
    expect(rt.getApiBaseUrl()).toBe("/api/v1");
    expect(rt.getLegacyApiBaseUrl()).toBe("/api");
    expect(rt.getWsBaseUrl()).toBe(origin.replace(/^http/, "ws"));
    expect(rt.getWsBaseUrl()).not.toContain("8801");
  });

  it("same origin when flagged, even in the Electron desktop window in local or cloud mode", async () => {
    vi.stubEnv("VITE_FOS_SAME_ORIGIN", "1");
    const rt = await loadRuntime();
    Object.defineProperty(window, "electron", { configurable: true, value: { terminal: {} } });

    for (const mode of ["local", "cloud"]) {
      localStorage.setItem("businessos_mode", mode);
      localStorage.setItem("businessos_cloud_url", "https://example.invalid");
      expect(rt.getBackendUrl()).toBe(window.location.origin);
      expect(rt.getApiBaseUrl()).toBe("/api/v1");
      expect(rt.getLegacyApiBaseUrl()).toBe("/api");
    }
  });

  it("derives wss from an https origin", async () => {
    const rt = await loadRuntime();
    expect(rt.toWebSocketBase("https://founderos.example")).toBe("wss://founderos.example");
    expect(rt.toWebSocketBase("http://127.0.0.1:5273")).toBe("ws://127.0.0.1:5273");
  });

  it("leaves upstream's behaviour unchanged when not flagged", async () => {
    vi.stubEnv("VITE_FOS_SAME_ORIGIN", "");
    const rt = await loadRuntime();

    expect(rt.FOS_SAME_ORIGIN).toBe(false);
    expect(rt.LOCAL_BACKEND_URL).toBe(import.meta.env.VITE_LOCAL_BACKEND_URL || "http://localhost:8801");
    expect(rt.getBackendUrl()).toBe(rt.LOCAL_BACKEND_URL);
    expect(rt.getApiBaseUrl()).toBe("/api/v1");

    Object.defineProperty(window, "electron", { configurable: true, value: {} });
    localStorage.setItem("businessos_mode", "local");
    expect(rt.getApiBaseUrl()).toBe(`${rt.LOCAL_OSA_URL}/api/v1`);
  });
});
