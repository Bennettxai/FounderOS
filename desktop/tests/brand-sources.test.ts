import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

// W02-01: Brody's brand assets are byte copies, never redrawn, and their
// provenance is recorded (spec/v2/workstreams/W02-shell.md §5.1).

const desktopDir = path.resolve(__dirname, "..");
const repo = path.resolve(desktopDir, "..");
const brandDir = path.join(desktopDir, "resources/brand");
const sources = JSON.parse(fs.readFileSync(path.join(brandDir, "sources.json"), "utf8")) as {
  files: { file: string; sha256: string; bytes: number; width: number; height: number; alpha: boolean; alsoAt?: string }[];
};

// The values read from ~/Desktop/FOUNDEROS/Presentables/02 · Brand/current/ on 2026-11-23 (W02 §5.1).
const SPEC = {
  "founderos-app-icon.png": { sha256: "e9fd4753b166bdba1e3ae2b1f286cfe9e06329850a7bcad00313c2b4d6e644bd", width: 1254, height: 1254, alpha: false },
  "founderos-mark.png": { sha256: "a55d6d7ffbd6cb83824fc59e78dfb64e2bd2e8653f0c3168b4fcecf61bda5d3a", width: 267, height: 267, alpha: true },
  "founderos-mark-dark.png": { sha256: "8af9ca2b5705adf9623dc62230141f235c30554f4be6146edfe07eeee1f5805d", width: 267, height: 267, alpha: true },
} as const;

const sha256 = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

// Width, height and whether the PNG carries alpha (colour types 4 and 6, or a tRNS chunk).
function png(file: string): { width: number; height: number; alpha: boolean } {
  const b = fs.readFileSync(file);
  assert.equal(b.subarray(1, 4).toString("latin1"), "PNG", `${file} is a PNG`);
  const colourType = b[25];
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), alpha: colourType === 4 || colourType === 6 || b.includes(Buffer.from("tRNS")) };
}

test("sources.json lists exactly the three assets, with the spec's hashes", () => {
  assert.deepEqual(sources.files.map((f) => f.file).sort(), Object.keys(SPEC).sort());
  for (const f of sources.files) {
    const want = SPEC[f.file as keyof typeof SPEC];
    assert.equal(f.sha256, want.sha256, f.file);
    assert.deepEqual({ width: f.width, height: f.height, alpha: f.alpha }, { width: want.width, height: want.height, alpha: want.alpha }, f.file);
  }
});

test("every copy's sha256, size and alpha match sources.json", () => {
  for (const f of sources.files) {
    const file = path.join(brandDir, f.file);
    assert.equal(sha256(file), f.sha256, f.file);
    assert.equal(fs.statSync(file).size, f.bytes, f.file);
    assert.deepEqual(png(file), { width: f.width, height: f.height, alpha: f.alpha }, f.file);
  }
});

test("the app icon is 1254 x 1254 with no alpha; both marks are 267 x 267 with alpha", () => {
  assert.deepEqual(png(path.join(brandDir, "founderos-app-icon.png")), { width: 1254, height: 1254, alpha: false });
  assert.deepEqual(png(path.join(brandDir, "founderos-mark.png")), { width: 267, height: 267, alpha: true });
  assert.deepEqual(png(path.join(brandDir, "founderos-mark-dark.png")), { width: 267, height: 267, alpha: true });
});

test("the web/public/brand copies equal the desktop ones byte for byte", () => {
  for (const name of ["founderos-mark.png", "founderos-mark-dark.png"]) {
    assert.ok(fs.readFileSync(path.join(repo, "web/public/brand", name)).equals(fs.readFileSync(path.join(brandDir, name))), name);
  }
});

test("nothing in web/src or web/public references the wordmark (founderos-logo)", () => {
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const hits = [...walk(path.join(repo, "web/src")), ...walk(path.join(repo, "web/public"))].filter(
    (f) => /founderos-logo/.test(path.basename(f)) || (/\.(tsx?|css|html|json)$/.test(f) && fs.readFileSync(f, "utf8").includes("founderos-logo")),
  );
  assert.deepEqual(hits.map((f) => path.relative(repo, f)), []);
});
