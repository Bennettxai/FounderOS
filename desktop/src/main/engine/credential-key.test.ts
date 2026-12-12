import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { loadOrCreateBootstrapKey, loadOrCreateConnectorKey } from "./credential-key.ts";

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(path.join(tmpdir(), "founderos-engine-key-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("creates and reuses a protected connector key", () => {
  withTempDir((dir) => {
    const first = loadOrCreateConnectorKey(dir);
    const second = loadOrCreateConnectorKey(dir);
    const keyPath = path.join(dir, "connector_key");

    assert.match(first, /^[0-9a-f]{64}$/);
    assert.equal(second, first);
    assert.equal(readFileSync(keyPath, "utf8").trim(), first);

    if (process.platform !== "win32") {
      assert.equal(statSync(keyPath).mode & 0o777, 0o600);
    }
  });
});

test("uses a valid configured key without writing it to disk", () => {
  withTempDir((dir) => {
    const configured = "ab".repeat(32);
    assert.equal(loadOrCreateConnectorKey(dir, configured), configured);
    assert.throws(() => readFileSync(path.join(dir, "connector_key")));
  });
});

test("rejects an invalid persisted key instead of silently rotating it", () => {
  withTempDir((dir) => {
    writeFileSync(path.join(dir, "connector_key"), "broken-key\n", { mode: 0o600 });
    assert.throws(() => loadOrCreateConnectorKey(dir), /invalid connector key/i);
  });
});

test("creates and reuses a protected engine bootstrap key in the engine's format", () => {
  withTempDir((dir) => {
    const first = loadOrCreateBootstrapKey(dir);
    assert.match(first, /^oe_[0-9a-f]{24}_[0-9a-f]{48}$/);
    assert.equal(loadOrCreateBootstrapKey(dir), first);
    if (process.platform !== "win32") {
      assert.equal(statSync(path.join(dir, "bootstrap_key")).mode & 0o777, 0o600);
    }
  });
});

test("rejects a malformed bootstrap key instead of rotating it", () => {
  withTempDir((dir) => {
    writeFileSync(path.join(dir, "bootstrap_key"), "oe_short_key\n", { mode: 0o600 });
    assert.throws(() => loadOrCreateBootstrapKey(dir), /invalid engine bootstrap key/i);
  });
});
