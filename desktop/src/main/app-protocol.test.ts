import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createAppProtocolHandler, rendererCsp, type FileFetcher } from "./app-protocol";

// Stands in for Electron's net.fetch(file://...).
const fetchFile: FileFetcher = async (fileUrl) => {
  try {
    return new Response(fs.readFileSync(fileURLToPath(fileUrl)), { status: 200 });
  } catch {
    return new Response(null, { status: 404 });
  }
};

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fos-app-protocol-"));
  fs.writeFileSync(path.join(root, "index.html"), "<!doctype html><title>FounderOS</title>");
  fs.mkdirSync(path.join(root, "assets"));
  fs.writeFileSync(path.join(root, "assets", "app.js"), "console.log('app')");
  fs.writeFileSync(path.join(root, "assets", "clip.mp4"), Buffer.from("0123456789"));
  fs.writeFileSync(path.join(path.dirname(root), "fos-outside-secret.txt"), "secret");
  return root;
}

const get = (handler: (r: Request) => Promise<Response>, url: string, headers?: Record<string, string>) =>
  handler(new Request(url, { headers }));

test("routes without an extension get index.html (SPA fallback)", async () => {
  const handler = createAppProtocolHandler({ rendererRoot: makeRoot(), fetchFile });
  for (const url of ["app://localhost/", "app://localhost/connections", "app://localhost/brain/tree?x=1"]) {
    const res = await get(handler, url);
    assert.equal(res.status, 200, url);
    assert.match(await res.text(), /<title>FounderOS<\/title>/, url);
  }
});

test("assets are served, and a missing asset falls back to index.html", async () => {
  const handler = createAppProtocolHandler({ rendererRoot: makeRoot(), fetchFile });
  assert.equal(await (await get(handler, "app://localhost/assets/app.js")).text(), "console.log('app')");
  assert.match(await (await get(handler, "app://localhost/assets/missing.js")).text(), /FounderOS/);
});

test("media honours byte ranges", async () => {
  const handler = createAppProtocolHandler({ rendererRoot: makeRoot(), fetchFile });
  const ranged = await get(handler, "app://localhost/assets/clip.mp4", { Range: "bytes=2-5" });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get("Content-Range"), "bytes 2-5/10");
  assert.equal(ranged.headers.get("Content-Type"), "video/mp4");
  assert.equal(await ranged.text(), "2345");

  const open = await get(handler, "app://localhost/assets/clip.mp4", { Range: "bytes=7-" });
  assert.equal(await open.text(), "789");

  const full = await get(handler, "app://localhost/assets/clip.mp4");
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("Accept-Ranges"), "bytes");

  const bad = await get(handler, "app://localhost/assets/clip.mp4", { Range: "bytes=50-60" });
  assert.equal(bad.status, 416);
  assert.equal(bad.headers.get("Content-Range"), "bytes */10");
});

test("requests cannot read outside the renderer root", async () => {
  const handler = createAppProtocolHandler({ rendererRoot: makeRoot(), fetchFile });
  for (const url of [
    "app://localhost/../fos-outside-secret.txt",
    "app://localhost/%2e%2e/fos-outside-secret.txt",
    "app://localhost/assets/%2e%2e%2f%2e%2e%2ffos-outside-secret.txt",
    "app://localhost/..%5cfos-outside-secret.txt",
  ]) {
    const res = await get(handler, url);
    assert.doesNotMatch(await res.text(), /secret/, url);
  }
  assert.equal((await get(handler, "app://localhost/%E0%A4%A.txt")).status, 400);
});

// W01-SEC-05c: the CSP on every app:// response, with the inline script's
// hash computed from the build's own index.html.
const WEB_INDEX = path.resolve(__dirname, "../../../web/index.html");

function sha256Source(text: string): string {
  return `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;
}

test("every app:// response carries the CSP, with the hash of web/index.html's inline script", async () => {
  const root = makeRoot();
  const html = fs.readFileSync(WEB_INDEX, "utf8");
  fs.writeFileSync(path.join(root, "index.html"), html);
  const inline = /<script id="fos-appearance-init">([\s\S]*?)<\/script>/.exec(html)?.[1];
  assert.ok(inline, "web/index.html has the fos-appearance-init script");

  const csp = rendererCsp(root, "http://127.0.0.1:8801", {});
  const handler = createAppProtocolHandler({ rendererRoot: root, fetchFile, csp });
  for (const url of ["app://localhost/", "app://localhost/studio", "app://localhost/assets/app.js", "app://localhost/assets/clip.mp4"]) {
    const res = await get(handler, url);
    assert.equal(res.headers.get("content-security-policy"), csp, url);
  }
  const directives = Object.fromEntries(csp.split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1)]));
  assert.deepEqual(directives["script-src"], ["'self'", sha256Source(inline)]);
  assert.deepEqual(directives["default-src"], ["'self'"]);
  assert.deepEqual(directives["object-src"], ["'none'"]);
  assert.deepEqual(directives["base-uri"], ["'none'"]);
  assert.deepEqual(directives["frame-ancestors"], ["'none'"]);
  assert.deepEqual(directives["connect-src"], ["'self'", "http://127.0.0.1:8801", "ws://127.0.0.1:8801"]);
  assert.deepEqual(directives["frame-src"], ["'self'", "http://127.0.0.1:8801"]);
  assert.deepEqual(directives["img-src"], ["'self'", "data:", "blob:", "http://127.0.0.1:8801"]);
  // No unsafe-inline or unsafe-eval for scripts, ever.
  assert.doesNotMatch(directives["script-src"].join(" "), /unsafe/);
});

test("the CSP follows a changed inline script, and FOS_CSP_FRAME_SRC adds frame origins", () => {
  const root = makeRoot();
  fs.writeFileSync(path.join(root, "index.html"), "<head><script>one()</script><script src=/a.js></script></head>");
  const a = rendererCsp(root, "https://api.example.com", { FOS_CSP_FRAME_SRC: "https://viewer.miosa.example, javascript:alert(1)" });
  assert.match(a, new RegExp(`script-src 'self' ${sha256Source("one()").replace(/[+/]/g, "\\$&")}(;|$)`));
  assert.match(a, /frame-src 'self' https:\/\/api\.example\.com https:\/\/viewer\.miosa\.example;/);
  assert.match(a, /connect-src 'self' https:\/\/api\.example\.com wss:\/\/api\.example\.com;/);
  assert.doesNotMatch(a, /javascript:/);
  fs.writeFileSync(path.join(root, "index.html"), "<head><script>two()</script></head>");
  assert.notEqual(rendererCsp(root, "https://api.example.com", {}), a);
});

test("without a CSP option the handler adds no header (unit use only)", async () => {
  const handler = createAppProtocolHandler({ rendererRoot: makeRoot(), fetchFile });
  assert.equal((await get(handler, "app://localhost/")).headers.get("content-security-policy"), null);
});
