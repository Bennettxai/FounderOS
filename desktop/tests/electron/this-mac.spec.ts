// W13-18 (the Electron half), W13-10, W13-19 in the real main process,
// hidden: This Mac's terminal runs a real local PTY, reached only over IPC
// from the FounderOS window, and only while the (stub) server says this is
// local operator mode; the editor saves inside its root and nowhere else.
// No shell is ever reachable over the network here: the stub API serves
// only JSON and pages.

import fs from "node:fs";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { launch, tempDir } from "./helpers";
import { apiStub, secretFile, type Stub } from "./w13-stubs";

type Local = {
  pty: {
    available(): Promise<boolean>;
    create(o: { cols: number; rows: number; cwd?: string }): Promise<{ id: string }>;
    input(id: string, data: string): Promise<void>;
    kill(id: string): Promise<void>;
    onData(cb: (e: { id: string; data: string }) => void): () => void;
  };
  fs: {
    root(): Promise<{ root: string; name: string }>;
    list(p: string): Promise<{ items: { name: string }[] }>;
    read(p: string): Promise<{ text?: string; etag?: string; error?: string }>;
    write(p: string, t: string, e: string): Promise<{ etag?: string; error?: string }>;
  };
};

let app: ElectronApplication;
let api: Stub;
let main: Page;
let operator = true;
let home: string;

test.beforeAll(async () => {
  const s = secretFile();
  api = await apiStub({ secret: s.secret, operator: () => operator });
  home = tempDir("fos-home");
  fs.writeFileSync(path.join(home, "notes.md"), "# notes\n");
  fs.writeFileSync(path.join(path.dirname(home), "outside-this-mac.txt"), "outside");
  ({ app } = await launch({
    FOS_WEB_URL: `${api.url}/`,
    FOUNDEROS_API_URL: api.url,
    FOS_OPERATOR_SECRET_FILE: s.file,
    FOUNDEROS_HOME: home,
  }));
  await expect.poll(() => app.windows().some((w) => w.url().startsWith(api.url)), { timeout: 15_000 }).toBe(true);
  main = app.windows().find((w) => w.url().startsWith(api.url))!;
  await main.waitForLoadState("domcontentloaded");
});

test.afterAll(async () => {
  await app?.close();
  await api?.close();
});

test("terminal runs echo", async () => {
  operator = true;
  const out = await main.evaluate(async () => {
    const local = (globalThis as unknown as { fos: { local: Local } }).fos.local;
    if (!(await local.pty.available())) return { available: false, text: "" };
    let text = "";
    const { id } = await local.pty.create({ cols: 100, rows: 30 });
    const off = local.pty.onData((e) => {
      if (e.id === id) text += e.data;
    });
    await local.pty.input(id, "echo fos-this-mac-$((40+2))\r");
    const deadline = Date.now() + 20_000;
    while (!text.includes("fos-this-mac-42") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    off();
    await local.pty.kill(id);
    return { available: true, text };
  });
  expect(out.available).toBe(true);
  expect(out.text).toContain("fos-this-mac-42");
  // The operator check reached the server with the header, from main.
  expect(api.seen.some((s) => s.path === "/api/v1/fos/local/operator" && s.headers["x-fos-operator"])).toBe(true);
});

test("terminal refuses when the server says this isn't operator mode", async () => {
  operator = false;
  const out = await main.evaluate(async () => {
    const local = (globalThis as unknown as { fos: { local: Local } }).fos.local;
    const available = await local.pty.available();
    const create = await local.pty.create({ cols: 80, rows: 24 }).then(
      () => "created",
      (e: Error) => e.message,
    );
    const files = await local.fs.list("").then(
      () => "listed",
      (e: Error) => e.message,
    );
    return { available, create, files };
  });
  expect(out.available).toBe(false);
  expect(out.create).toContain("install operator");
  expect(out.files).toContain("install operator");
  operator = true;
});

test("editor saves inside root", async () => {
  operator = true;
  const out = await main.evaluate(async () => {
    const f = (globalThis as unknown as { fos: { local: Local } }).fos.local.fs;
    const root = await f.root();
    const list = await f.list("");
    const read = await f.read("notes.md");
    const saved = await f.write("notes.md", "# notes\nsaved from the editor\n", read.etag!);
    const stale = await f.write("notes.md", "lost", read.etag!);
    const created = await f.write("new-file.txt", "hello", "new");
    const outside = await f.write("../outside-this-mac.txt", "overwritten", "new").then(
      () => "written",
      (e: Error) => e.message,
    );
    const absolute = await f.read("/etc/hosts").then(
      () => "read",
      (e: Error) => e.message,
    );
    return { root, names: list.items.map((i) => i.name), saved, stale, created, outside, absolute };
  });
  expect(out.root.root).toBe(home);
  expect(out.names).toContain("notes.md");
  expect(out.saved.etag).toBeTruthy();
  expect(out.stale).toEqual({ error: "file_changed", currentEtag: out.saved.etag });
  expect(out.created.etag).toBeTruthy();
  expect(out.outside).toContain("outside the folder");
  expect(out.absolute).toContain("outside the folder");
  expect(fs.readFileSync(path.join(home, "notes.md"), "utf8")).toBe("# notes\nsaved from the editor\n");
  expect(fs.readFileSync(path.join(home, "new-file.txt"), "utf8")).toBe("hello");
  expect(fs.readFileSync(path.join(path.dirname(home), "outside-this-mac.txt"), "utf8")).toBe("outside");
});
