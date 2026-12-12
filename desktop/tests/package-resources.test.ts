// X32: a package carries the web app, the local server and OptimalEngine for
// its own target, and refuses to start without them.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { missingResources, pruneOtherTargets, requiredResources } from "../scripts/package-resources.ts";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "fos-package-"));
}

function touch(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "");
}

test("a darwin-arm64 package needs web/dist, founderos-server, the engine launcher and the PTY daemon's runtime", () => {
  const desktop = tempDir();
  const web = path.join(desktop, "web-dist");
  const required = requiredResources(desktop, web, "darwin", "arm64");
  assert.deepEqual(
    required.map((r) => path.relative(desktop, r.path)),
    [
      path.join("web-dist", "index.html"),
      path.join("resources", "bin", "darwin-arm64", "founderos-server"),
      path.join("resources", "engine", "darwin-arm64", "bin", "optimal"),
      path.join("resources", "pty-daemon", "darwin-arm64", "node"),
    ],
  );
  const missing = missingResources(required);
  assert.equal(missing.length, 4);
  assert.match(missing.join("\n"), /npm run stage:pty-daemon/);
  assert.match(missing.join("\n"), /npm run build:frontend/);
  assert.match(missing.join("\n"), /npm run build:backend -- darwin-arm64/);
  assert.match(missing.join("\n"), /npm run build:engine/);
  for (const r of required) touch(r.path);
  assert.deepEqual(missingResources(required), []);
});

test("the package keeps only its own target's server and engine", () => {
  const res = tempDir();
  for (const t of ["darwin-arm64", "darwin-x64", "linux-x64"]) {
    touch(path.join(res, "bin", t, "founderos-server"));
    touch(path.join(res, "engine", t, "bin", "optimal"));
  }
  const removed = pruneOtherTargets(res, "darwin", "arm64");
  assert.equal(removed.length, 4);
  assert.deepEqual(fs.readdirSync(path.join(res, "bin")), ["darwin-arm64"]);
  assert.deepEqual(fs.readdirSync(path.join(res, "engine")), ["darwin-arm64"]);
});

// W02-05: every icon the forge config names exists and is one of the
// generated files listed in ICONS.sha256 (W02-02), so a package can't ship a
// stale or placeholder icon.
test("every icon path in forge.config.ts exists and is in ICONS.sha256", async () => {
  const { createHash } = await import("node:crypto");
  const desktop = path.resolve(__dirname, "..");
  const forge = fs.readFileSync(path.join(desktop, "forge.config.ts"), "utf8");
  const manifest = new Map(
    fs
      .readFileSync(path.join(desktop, "resources/icons/ICONS.sha256"), "utf8")
      .trim()
      .split("\n")
      .map((l) => [l.slice(66), l.slice(0, 64)] as const),
  );
  const named = [...forge.matchAll(/"\.\/(resources\/(?:icons\/[^"]+|dmg-background[^"]*))"/g)].map((m) => m[1]);
  // packagerConfig.icon names the base; packager adds .icns on macOS, .ico on Windows.
  const files = named.flatMap((p) => (path.extname(p) ? [p] : [`${p}.icns`, `${p}.ico`, `${p}.png`]));
  assert.ok(files.includes("resources/icons/icon.icns"), "the app icon");
  assert.ok(files.includes("resources/icons/icon.ico"), "the Squirrel icon");
  assert.ok(files.includes("resources/dmg-background.png"), "the DMG background");
  for (const rel of new Set(files)) {
    const file = path.join(desktop, rel);
    assert.ok(fs.existsSync(file), `${rel} exists`);
    const sha = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    assert.equal(manifest.get(`desktop/${rel}`), sha, `${rel} is the generated file`);
  }
  // The tray loads resources/icons/tray-icon.png (popup/chat-popup.ts) as a template.
  assert.ok(manifest.has("desktop/resources/icons/tray-icon.png"));
  assert.ok(manifest.has("desktop/resources/icons/tray-icon@2x.png"));
});
