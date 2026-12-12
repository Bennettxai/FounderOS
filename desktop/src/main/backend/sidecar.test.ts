import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { shouldStartBundledEngine } from "../engine/policy.ts";
import {
  lastLogLine,
  postgresTarget,
  readDotenvValue,
  sidecarBinaryPath,
  sidecarEnabled,
  sidecarEnv,
  sidecarPreflight,
  sidecarWebDir,
  sidecarWebEnv,
  tcpReachable,
} from "./sidecar.ts";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "fos-sidecar-"));
}

test("the local server is opt-in and packaged only (X32)", () => {
  assert.equal(sidecarEnabled({}, true), false);
  assert.equal(sidecarEnabled({ FOUNDEROS_ENABLE_LOCAL_BACKEND: "1" }, true), true);
  assert.equal(sidecarEnabled({ FOUNDEROS_ENABLE_LOCAL_BACKEND: "1" }, false), false);
  assert.equal(sidecarEnabled({ FOUNDEROS_ENABLE_LOCAL_BACKEND: "true" }, true), false);
});

test("the bundled engine starts with the local server or on request, never in dev", () => {
  assert.equal(shouldStartBundledEngine({}, true), false);
  assert.equal(shouldStartBundledEngine({ FOUNDEROS_ENABLE_LOCAL_BACKEND: "1" }, true), true);
  assert.equal(shouldStartBundledEngine({ FOUNDEROS_BUNDLED_ENGINE: "1" }, true), true);
  assert.equal(
    shouldStartBundledEngine({ FOUNDEROS_ENABLE_LOCAL_BACKEND: "1", FOUNDEROS_BUNDLED_ENGINE: "0" }, true),
    false,
  );
  assert.equal(shouldStartBundledEngine({ FOUNDEROS_BUNDLED_ENGINE: "1" }, false), false);
});

test("the binary is founderos-server under resources/bin/<platform>-<arch>", () => {
  assert.equal(
    sidecarBinaryPath("/r", "darwin", "arm64"),
    path.join("/r", "bin", "darwin-arm64", "founderos-server"),
  );
  assert.equal(
    sidecarBinaryPath("/r", "win32", "x64"),
    path.join("/r", "bin", "win32-x64", "founderos-server.exe"),
  );
});

test("postgresTarget reads host and port, defaulting to 5432", () => {
  assert.deepEqual(postgresTarget("postgres://u:p@127.0.0.1:25432/db"), { host: "127.0.0.1", port: 25432 });
  assert.deepEqual(postgresTarget("postgresql://db.example.test/db"), { host: "db.example.test", port: 5432 });
  assert.throws(() => postgresTarget("mysql://x/y"));
});

test("preflight names the missing binary, DATABASE_URL and an unreachable Postgres", async () => {
  const dir = tempDir();
  const binary = path.join(dir, "founderos-server");
  assert.match(
    (await sidecarPreflight({ binaryPath: binary, databaseUrl: "postgres://x/y" })) ?? "",
    /not in this build/,
  );
  fs.writeFileSync(binary, "");
  assert.match((await sidecarPreflight({ binaryPath: binary, databaseUrl: undefined })) ?? "", /DATABASE_URL is not set/);
  assert.match(
    (await sidecarPreflight({ binaryPath: binary, databaseUrl: "http://x" })) ?? "",
    /not a postgres:\/\/ URL/,
  );
  const down = await sidecarPreflight({
    binaryPath: binary,
    databaseUrl: "postgres://user:secret@127.0.0.1:1/db",
    canConnect: async () => false,
  });
  assert.match(down ?? "", /nothing answers at 127\.0\.0\.1:1/);
  assert.doesNotMatch(down ?? "", /secret/);
  assert.equal(
    await sidecarPreflight({ binaryPath: binary, databaseUrl: "postgres://x/y", canConnect: async () => true }),
    undefined,
  );
});

test("tcpReachable sees a listening port and a closed one", async () => {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  assert.equal(await tcpReachable({ host: "127.0.0.1", port }), true);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  assert.equal(await tcpReachable({ host: "127.0.0.1", port }), false);
});

test("sidecarEnv drops the SQLite keys the Go server never read and sets port, DB and engine", () => {
  const env = sidecarEnv(
    { PATH: "/bin", DATABASE_MODE: "sqlite", DATABASE_PATH: "/x.db", DATABASE_URL: "postgres://old/db" },
    { port: 8899, databaseUrl: "postgres://new/db", engine: { OPTIMAL_ENGINE_URL: "http://127.0.0.1:4201" } },
  );
  assert.equal(env.DATABASE_MODE, undefined);
  assert.equal(env.DATABASE_PATH, undefined);
  assert.equal(env.SERVER_PORT, "8899");
  assert.equal(env.DATABASE_URL, "postgres://new/db");
  assert.equal(env.OPTIMAL_ENGINE_URL, "http://127.0.0.1:4201");
  assert.equal(env.PATH, "/bin");
});

test("readDotenvValue reads one key; lastLogLine masks credentials", () => {
  const dir = tempDir();
  const file = path.join(dir, ".env");
  fs.writeFileSync(file, "# c\nOTHER=1\nexport DATABASE_URL=\"postgres://a/b\"\n");
  assert.equal(readDotenvValue(file, "DATABASE_URL"), "postgres://a/b");
  assert.equal(readDotenvValue(file, "MISSING"), undefined);
  assert.equal(readDotenvValue(path.join(dir, "none"), "DATABASE_URL"), undefined);
  assert.equal(
    lastLogLine(["boot", "failed postgres://user:hunter2@127.0.0.1:5432/db password=hunter2", ""]),
    "failed postgres://***@127.0.0.1:5432/db password=***",
  );
  assert.equal(lastLogLine([]), undefined);
});

// W02-19 (D9): the local server serves the package's web build.
test("FOS_WEB_DIR is in the sidecar env: the package's build, copied out of the asar once", () => {
  const renderer = tempDir();
  fs.mkdirSync(path.join(renderer, "assets"));
  fs.writeFileSync(path.join(renderer, "index.html"), "<html>v1</html>");
  fs.writeFileSync(path.join(renderer, "assets", "index-a.js"), "a");
  const userData = tempDir();
  const extra = sidecarWebEnv({}, renderer, userData);
  assert.deepEqual(extra, { FOS_WEB_DIR: sidecarWebDir(userData) });
  assert.equal(fs.readFileSync(path.join(extra.FOS_WEB_DIR, "assets", "index-a.js"), "utf8"), "a");
  const env = sidecarEnv({ PATH: "/bin" }, { port: 8899, databaseUrl: "postgres://x/y", engine: { OPTIMAL_ENGINE_URL: "http://127.0.0.1:1", ...extra } });
  assert.equal(env.FOS_WEB_DIR, sidecarWebDir(userData));
  assert.equal(env.SERVER_PORT, "8899");

  // Same build: not copied again (a marker file survives).
  fs.writeFileSync(path.join(extra.FOS_WEB_DIR, "marker"), "x");
  sidecarWebEnv({}, renderer, userData);
  assert.equal(fs.existsSync(path.join(extra.FOS_WEB_DIR, "marker")), true);
  // A new build replaces the copy whole.
  fs.writeFileSync(path.join(renderer, "index.html"), "<html>v2</html>");
  sidecarWebEnv({}, renderer, userData);
  assert.equal(fs.readFileSync(path.join(extra.FOS_WEB_DIR, "index.html"), "utf8"), "<html>v2</html>");
  assert.equal(fs.existsSync(path.join(extra.FOS_WEB_DIR, "marker")), false);

  // The user's own FOS_WEB_DIR wins; no build gives nothing.
  assert.deepEqual(sidecarWebEnv({ FOS_WEB_DIR: "/srv/web" }, renderer, userData), { FOS_WEB_DIR: "/srv/web" });
  assert.deepEqual(sidecarWebEnv({}, path.join(renderer, "missing"), tempDir()), {});
  assert.deepEqual(sidecarWebEnv({}, undefined, userData), {});
});
