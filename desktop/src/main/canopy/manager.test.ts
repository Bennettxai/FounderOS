import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { canopyEnv, canopyPreflight, canopyReleaseBin, CanopyManager, healthy, loadOrCreateSecretKeyBase } from "./manager";

// W13-33's code path (the packaged proof waits on a Postgres the packaged
// app can reach, CR9): Canopy starts only beside the app's own server, with
// its release and a reachable database; its env carries no app secrets and
// keeps MIOSA off.

test("preflight names why Canopy can't start here", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fos-canopy-"));
  const bin = canopyReleaseBin(dir, "darwin", "arm64");
  assert.equal(bin, path.join(dir, "canopy", "darwin-arm64", "bin", "canopy"));
  assert.match((await canopyPreflight({ localServer: false, releaseBin: bin, databaseUrl: "postgres://x@127.0.0.1/canopy" }))!, /local server/);
  assert.match((await canopyPreflight({ localServer: true, releaseBin: bin, databaseUrl: "postgres://x@127.0.0.1/canopy" }))!, /isn't in this build/);
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(bin, "#!/bin/sh\n", { mode: 0o755 });
  assert.match((await canopyPreflight({ localServer: true, releaseBin: bin, databaseUrl: undefined }))!, /CANOPY_DATABASE_URL is not set/);
  assert.match((await canopyPreflight({ localServer: true, releaseBin: bin, databaseUrl: "mysql://x" }))!, /not a postgres/);
  assert.match((await canopyPreflight({ localServer: true, releaseBin: bin, databaseUrl: "postgres://x@127.0.0.1:1/c", canConnect: async () => false }))!, /nothing answers/);
  assert.equal(await canopyPreflight({ localServer: true, releaseBin: bin, databaseUrl: "postgres://x@127.0.0.1/c", canConnect: async () => true }), undefined);
});

test("canopy's env: loopback, its secret, MIOSA off, none of the app's keys", () => {
  const env = canopyEnv({
    port: 9295,
    secret: "s".repeat(43),
    databaseUrl: "postgres://canopy_app@127.0.0.1:25432/canopy",
    secretKeyBase: "k".repeat(64),
    base: { PATH: "/usr/bin", HOME: "/Users/x", FOS_OPERATOR_SECRET: "op", ANTHROPIC_API_KEY: "sk-ant", DATABASE_URL: "postgres://fos" },
  });
  assert.equal(env.PORT, "9295");
  assert.equal(env.PHX_HOST, "127.0.0.1");
  assert.equal(env.PHX_BIND_IP, undefined, "loopback is Canopy's default bind");
  assert.equal(env.CANOPY_SHARED_SECRET, "s".repeat(43));
  assert.equal(env.MIOSA_API_URL, "");
  assert.equal(env.MIOSA_API_KEY, "");
  assert.equal(env.DATABASE_URL, "postgres://canopy_app@127.0.0.1:25432/canopy");
  assert.equal(env.FOS_OPERATOR_SECRET, undefined);
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.PATH, "/usr/bin");
});

test("not_available_here without a local server, and the Go server gets nothing", async () => {
  const m = new CanopyManager({ resourcesPath: os.tmpdir(), dataDir: os.tmpdir(), localServer: () => false, databaseUrl: () => undefined });
  const st = await m.start();
  assert.equal(st.state, "not_available_here");
  assert.match(st.reason!, /local server/);
  assert.deepEqual(m.getBackendEnv(), {});
});

test("healthy needs the shared secret; SECRET_KEY_BASE is kept at 0600", async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(req.headers["x-canopy-secret"] === "right" ? 200 : 401);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  try {
    assert.equal(await healthy(`http://127.0.0.1:${port}`, "right"), true);
    assert.equal(await healthy(`http://127.0.0.1:${port}`, "wrong"), false);
  } finally {
    server.close();
  }
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fos-canopy-")), "canopy");
  const a = loadOrCreateSecretKeyBase(dir);
  assert.equal(loadOrCreateSecretKeyBase(dir), a);
  assert.equal(fs.statSync(path.join(dir, "secret_key_base")).mode & 0o777, 0o600);
});
