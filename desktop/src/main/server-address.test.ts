import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DEFAULT_API_URL, resolveApiUrl } from "./api-url";
import {
  checkServerAddress,
  readStoredServer,
  resolveServerAddress,
  serverFilePath,
  testServerAddress,
  writeStoredServer,
} from "./server-address";

// W15-08: env, then <userData>/server.json (0600), then the default; https,
// or http on this Mac only.

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "fos-server-address-"));
}

test("an address must be https, or http on a loopback host", () => {
  const ok = (raw: string, url: string) => assert.deepEqual(checkServerAddress(raw), { ok: true, url }, raw);
  const no = (raw: unknown, re: RegExp) => {
    const r = checkServerAddress(raw);
    assert.equal(r.ok, false, String(raw));
    if (!r.ok) assert.match(r.error, re, String(raw));
  };
  ok("https://app.example.com", "https://app.example.com");
  ok("https://app.example.com/", "https://app.example.com");
  ok("  https://app.example.com:8443/fos/  ", "https://app.example.com:8443/fos");
  ok("http://127.0.0.1:8801", "http://127.0.0.1:8801");
  ok("http://localhost:8801/", "http://localhost:8801");
  ok("http://[::1]:8801", "http://[::1]:8801");
  ok("http://127.8.9.10:1234", "http://127.8.9.10:1234");
  no("http://example.com", /https:\/\/ for a server on another machine/);
  no("http://10.0.0.5:8801", /https:\/\//);
  no("http://127.0.0.1.example.com", /https:\/\//);
  no("ftp://example.com", /must start with https/);
  no("javascript:alert(1)", /must start with https/);
  no("file:///etc/passwd", /must start with https/);
  no("https://user:pw@app.example.com", /user name and password/);
  no("https://app.example.com/?next=x", /after \? or #/);
  no("https://app.example.com/#x", /after \? or #/);
  no("not a url", /isn't a web address/);
  no("", /Enter the server's address/);
  no(42, /Enter the server's address/);
  no(`https://a.example.com/${"x".repeat(600)}`, /too long/);
});

test("set writes server.json at mode 0600 and get reads it back", () => {
  const dir = tmp();
  const r = writeStoredServer(dir, "https://app.example.com/");
  assert.deepEqual(r, { ok: true, url: "https://app.example.com" });
  const st = fs.statSync(serverFilePath(dir));
  assert.equal(st.mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(serverFilePath(dir), "utf8")).url, "https://app.example.com");
  assert.equal(readStoredServer(dir), "https://app.example.com");
  // A second save replaces it, still 0600, with no temp file left behind.
  writeStoredServer(dir, "http://127.0.0.1:9999");
  assert.equal(readStoredServer(dir), "http://127.0.0.1:9999");
  assert.equal(fs.statSync(serverFilePath(dir)).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(dir), ["server.json"]);
});

test("set refuses a bad address and leaves the file as it was", () => {
  const dir = tmp();
  writeStoredServer(dir, "https://app.example.com");
  for (const bad of ["http://example.com", "ftp://x", "https://u:p@x.example.com"]) {
    assert.equal(writeStoredServer(dir, bad).ok, false, bad);
  }
  assert.equal(readStoredServer(dir), "https://app.example.com");
  const empty = tmp();
  assert.equal(writeStoredServer(empty, "http://example.com").ok, false);
  assert.equal(fs.existsSync(serverFilePath(empty)), false);
});

test("a file holding an unusable address, or not JSON, is ignored", () => {
  const dir = tmp();
  fs.writeFileSync(serverFilePath(dir), JSON.stringify({ url: "http://example.com" }), { mode: 0o600 });
  assert.equal(readStoredServer(dir), undefined);
  fs.writeFileSync(serverFilePath(dir), "{nope", { mode: 0o600 });
  assert.equal(readStoredServer(dir), undefined);
  assert.equal(readStoredServer(path.join(dir, "missing")), undefined);
});

test("the order is env, then the file, then the default", () => {
  const dir = tmp();
  assert.deepEqual(resolveServerAddress({}, dir), { url: DEFAULT_API_URL, source: "default" });
  writeStoredServer(dir, "https://saved.example.com");
  assert.deepEqual(resolveServerAddress({}, dir), { url: "https://saved.example.com", source: "file" });
  assert.deepEqual(resolveServerAddress({ FOUNDEROS_API_URL: "http://127.0.0.1:7000/" }, dir), { url: "http://127.0.0.1:7000", source: "env" });
  // An unusable env value is skipped, not obeyed.
  assert.deepEqual(resolveServerAddress({ FOUNDEROS_API_URL: "ftp://x" }, dir), { url: "https://saved.example.com", source: "file" });
  assert.deepEqual(resolveServerAddress({}, tmp(), "http://127.0.0.1:9"), { url: "http://127.0.0.1:9", source: "default" });

  // resolveApiUrl keeps the same order with the saved address handed to it.
  const saved = () => "https://saved.example.com";
  assert.equal(resolveApiUrl({}, saved), "https://saved.example.com");
  assert.equal(resolveApiUrl({ FOUNDEROS_API_URL: "https://env.example.com" }, saved), "https://env.example.com");
  assert.equal(resolveApiUrl({ FOUNDEROS_API_URL: "not a url" }, saved), "https://saved.example.com");
  assert.equal(resolveApiUrl({}, () => undefined), DEFAULT_API_URL);
});

test("test checks the address rules, then /health and the web app, from main", async () => {
  const seen: string[] = [];
  const fetchFor = (health: number, page: string) => async (url: string) => {
    seen.push(url);
    const isHealth = url.endsWith("/health");
    return {
      ok: isHealth ? health < 300 : true,
      status: isHealth ? health : 200,
      headers: { get: (n: string) => (n.toLowerCase() === "content-type" ? page : null) },
    };
  };
  assert.deepEqual(await testServerAddress("http://example.com", fetchFor(200, "text/html")), {
    ok: false,
    reason: "invalid",
    error: "Use https:// for a server on another machine. Plain http:// works only for this Mac (127.0.0.1 or localhost).",
  });
  assert.equal(seen.length, 0, "an invalid address is never fetched");
  assert.deepEqual(await testServerAddress("https://app.example.com/", fetchFor(200, "text/html; charset=utf-8")), { ok: true, url: "https://app.example.com" });
  assert.deepEqual(seen, ["https://app.example.com/health", "https://app.example.com/"]);
  const down = await testServerAddress("https://app.example.com", fetchFor(503, "text/html"));
  assert.equal(down.ok, false);
  if (!down.ok) assert.equal(down.reason, "unreachable");
  const api = await testServerAddress("https://app.example.com", fetchFor(200, "application/json"));
  assert.equal(api.ok, false);
  if (!api.ok) assert.equal(api.reason, "no_web");
});
