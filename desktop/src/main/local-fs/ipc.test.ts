import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createTrustedIpc, REFUSED_SENDER, type DesktopSender, type SenderEventLike } from "../ipc/sender";
import { registerLocalFs } from "./ipc";
import { MAX_TEXT_BYTES, etagOf } from "./files";

// W13-19: This Mac's editor over fos:local-fs:*. The sender check, then
// operator mode, then every path confined to the root by realpath.

const WEB = "http://127.0.0.1:5300";
const DESKTOP = "http://127.0.0.1:5273";
type Handler = (e: SenderEventLike, ...a: unknown[]) => unknown;

function setup(opts: { operator?: boolean } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fos-localfs-")));
  const root = path.join(base, "FounderOS");
  const outside = path.join(base, "outside");
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "secret.txt"), "not yours");
  fs.writeFileSync(path.join(root, "notes.md"), "# hello\n");
  const handlers = new Map<string, Handler>();
  const ipc = { handle: (c: string, l: Handler) => void handlers.set(c, l), on: () => undefined };
  const desktopWc = { mainFrame: { url: `${DESKTOP}/window` } };
  const desktop: DesktopSender = { origin: () => DESKTOP, isDesktopContents: (s) => s === desktopWc };
  registerLocalFs(createTrustedIpc(ipc, () => WEB, desktop), {
    root: async () => root,
    isOperator: async () => opts.operator !== false,
  });
  const main = { mainFrame: { url: `${WEB}/compute/this-mac` } };
  const ev = (w: { mainFrame: { url: string } }, sub = false): SenderEventLike => ({ senderFrame: sub ? { url: w.mainFrame.url } : w.mainFrame, sender: w });
  const call = (channel: string, e: SenderEventLike, a?: unknown) => (async () => handlers.get(channel)!(e, a))();
  return { root, outside, call, mainEvent: ev(main), desktopEvent: ev(desktopWc), subframeEvent: ev(main, true), webviewEvent: ev({ mainFrame: { url: "https://example.com/" } }) };
}

test("refuses ../", async () => {
  const s = setup();
  for (const p of ["../outside/secret.txt", "a/../../outside/secret.txt", "..", "/etc/passwd", s.outside + "/secret.txt", "..\\outside\\secret.txt", "notes.md\0"]) {
    await assert.rejects(s.call("fos:local-fs:read", s.mainEvent, { path: p }), /outside the folder|doesn't exist/, p);
    await assert.rejects(s.call("fos:local-fs:write", s.mainEvent, { path: p, text: "x", etag: "new" }), /outside the folder|Choose a file|doesn't exist|folder/, p);
  }
  await assert.rejects(s.call("fos:local-fs:list", s.mainEvent, { path: "../outside" }), /outside the folder/);
  assert.equal(fs.readFileSync(path.join(s.outside, "secret.txt"), "utf8"), "not yours");
});

test("refuses symlink escape", async () => {
  const s = setup();
  fs.symlinkSync(path.join(s.outside, "secret.txt"), path.join(s.root, "link.txt"));
  fs.symlinkSync(s.outside, path.join(s.root, "linkdir"));
  await assert.rejects(s.call("fos:local-fs:read", s.mainEvent, { path: "link.txt" }), /outside the folder/);
  await assert.rejects(s.call("fos:local-fs:list", s.mainEvent, { path: "linkdir" }), /outside the folder/);
  const etag = etagOf(Buffer.from("not yours"));
  await assert.rejects(s.call("fos:local-fs:write", s.mainEvent, { path: "link.txt", text: "overwritten", etag }), /outside the folder/);
  // A new file under a symlinked parent folder lands outside: refused.
  await assert.rejects(s.call("fos:local-fs:write", s.mainEvent, { path: "linkdir/new.txt", text: "x", etag: "new" }), /outside the folder/);
  assert.equal(fs.existsSync(path.join(s.outside, "new.txt")), false);
  assert.equal(fs.readFileSync(path.join(s.outside, "secret.txt"), "utf8"), "not yours");
});

test("refuses webview sender", async () => {
  const s = setup();
  for (const e of [s.webviewEvent, s.subframeEvent, s.desktopEvent]) {
    for (const c of ["fos:local-fs:root", "fos:local-fs:list", "fos:local-fs:read", "fos:local-fs:write"]) {
      await assert.rejects(s.call(c, e, { path: "notes.md", text: "x", etag: "new" }), new RegExp(REFUSED_SENDER.replace(/[.]/g, "\\.")), c);
    }
  }
  // The desktop window's allowance is fos:local-pty:* only: it can't read files.
});

test("refuses over 2 MB", async () => {
  const s = setup();
  fs.writeFileSync(path.join(s.root, "big.log"), Buffer.alloc(MAX_TEXT_BYTES + 1, 97));
  assert.deepEqual(await s.call("fos:local-fs:read", s.mainEvent, { path: "big.log" }), { error: "too_large", size: MAX_TEXT_BYTES + 1 });
  await assert.rejects(s.call("fos:local-fs:write", s.mainEvent, { path: "huge.txt", text: "a".repeat(MAX_TEXT_BYTES + 1), etag: "new" }), /at most 2 MB/);
  fs.writeFileSync(path.join(s.root, "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 13]));
  assert.deepEqual(await s.call("fos:local-fs:read", s.mainEvent, { path: "image.png" }), { error: "binary", size: 8 });
});

test("refuses non-operator, and saves inside the root with the etag", async () => {
  const off = setup({ operator: false });
  await assert.rejects(off.call("fos:local-fs:list", off.mainEvent, { path: "" }), /install operator/);
  const s = setup();
  const list = (await s.call("fos:local-fs:list", s.mainEvent, { path: "" })) as { items: { name: string }[] };
  assert.deepEqual(list.items.map((i) => i.name), ["notes.md"]);
  const read = (await s.call("fos:local-fs:read", s.mainEvent, { path: "notes.md" })) as { text: string; etag: string };
  assert.equal(read.text, "# hello\n");
  const saved = (await s.call("fos:local-fs:write", s.mainEvent, { path: "notes.md", text: "# changed\n", etag: read.etag })) as { etag: string };
  assert.equal(fs.readFileSync(path.join(s.root, "notes.md"), "utf8"), "# changed\n");
  // The old etag is now stale: file_changed, nothing written.
  assert.deepEqual(await s.call("fos:local-fs:write", s.mainEvent, { path: "notes.md", text: "lost", etag: read.etag }), { error: "file_changed", currentEtag: saved.etag });
  assert.equal(fs.readFileSync(path.join(s.root, "notes.md"), "utf8"), "# changed\n");
  // "new" creates once.
  await s.call("fos:local-fs:write", s.mainEvent, { path: "todo.txt", text: "a", etag: "new" });
  assert.equal((await s.call("fos:local-fs:write", s.mainEvent, { path: "todo.txt", text: "b", etag: "new" }) as { error: string }).error, "file_changed");
});
