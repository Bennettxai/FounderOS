import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createCanvas, loadImage } from "canvas";

// W02-02 (CR15): every icon comes from Brody's assets through the
// deterministic script, and none of them is the old drawn "F".

const desktopDir = path.resolve(__dirname, "..");
const repo = path.resolve(desktopDir, "..");
const mac = process.platform === "darwin";

// The placeholder files' hashes (spec/v2/workstreams/W02-shell.md §5.3).
const PLACEHOLDERS = new Set([
  "3f2c64268f5b0f6e71de4ef8acaf1bf1c6861f202a8b7a5b02f9954ca551983b", // icon.icns
  "be9f5ed08f1c319e666715fbb64ae596d36955e444fd2f59146ab6a8e964d0e4", // icon.png
  "8eb967fa6f2271236cffddf6416717211f939e28e449a1dbb883a664e68481eb", // icon.ico
  "6b7300c52237d12f159e96ca6233423503da67d7c2f0efbc20b033e0a140050f", // tray-icon.png
  "e77933a5930c58ce65e96651b99a2fea240e3eeda769c9150819dfee6c06c518", // tray-icon@2x.png
]);

const OUTPUTS = [
  "desktop/resources/dmg-background.png",
  "desktop/resources/dmg-background@2x.png",
  "desktop/resources/icons/icon.icns",
  "desktop/resources/icons/icon.ico",
  "desktop/resources/icons/icon.png",
  "desktop/resources/icons/tray-icon.png",
  "desktop/resources/icons/tray-icon@2x.png",
  "web/public/apple-touch-icon.png",
  "web/public/badge-72.png",
  "web/public/favicon-16.png",
  "web/public/favicon-32.png",
  "web/public/favicon.ico",
  "web/public/icon-192.png",
  "web/public/icon-512.png",
  "web/public/icon-maskable-512.png",
];

const sha = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), `fos-icons-${p}-`));

function manifest(root: string): Map<string, string> {
  const lines = fs.readFileSync(path.join(root, "desktop/resources/icons/ICONS.sha256"), "utf8").trim().split("\n");
  return new Map(lines.map((l) => [l.slice(66), l.slice(0, 64)]));
}

async function pixels(file: string) {
  const img = await loadImage(file);
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext("2d");
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, img.width, img.height).data;
  return { w: img.width, h: img.height, at: (x: number, y: number) => Array.from(d.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)) };
}

function iconset(icns: string): string {
  const dir = path.join(tmp("iconset"), "out.iconset");
  execFileSync("iconutil", ["-c", "iconset", icns, "-o", dir]);
  return dir;
}

test("two runs into temp dirs are byte-identical and equal the committed files and ICONS.sha256", { skip: !mac && "needs iconutil" }, () => {
  const a = tmp("a");
  const b = tmp("b");
  for (const out of [a, b]) execFileSync("node", [path.join(desktopDir, "scripts/generate-icons.js"), "--out", out], { stdio: "pipe" });
  const committed = manifest(repo);
  assert.deepEqual([...committed.keys()].sort(), [...OUTPUTS].sort());
  for (const rel of [...OUTPUTS, "desktop/resources/icons/ICONS.sha256"]) {
    const fa = fs.readFileSync(path.join(a, rel));
    assert.ok(fa.equals(fs.readFileSync(path.join(b, rel))), `${rel}: run 1 and run 2 differ`);
    assert.ok(fa.equals(fs.readFileSync(path.join(repo, rel))), `${rel}: differs from the committed file (rerun npm run generate:icons)`);
  }
  for (const rel of OUTPUTS) assert.equal(sha(path.join(repo, rel)), committed.get(rel), rel);
});

test("no output is a placeholder (the drawn F)", () => {
  for (const rel of OUTPUTS) assert.equal(PLACEHOLDERS.has(sha(path.join(repo, rel))), false, rel);
});

test("icon.icns holds exactly the 10 iconset entries", { skip: !mac && "needs iconutil" }, () => {
  const dir = iconset(path.join(repo, "desktop/resources/icons/icon.icns"));
  assert.deepEqual(fs.readdirSync(dir).sort(), [
    "icon_128x128.png",
    "icon_128x128@2x.png",
    "icon_16x16.png",
    "icon_16x16@2x.png",
    "icon_256x256.png",
    "icon_256x256@2x.png",
    "icon_32x32.png",
    "icon_32x32@2x.png",
    "icon_512x512.png",
    "icon_512x512@2x.png",
  ]);
});

test("the 1024 tile: transparent outside the 824 tile at a 100 px inset, corner radius 185 ± 2", { skip: !mac && "needs iconutil" }, async () => {
  const p = await pixels(path.join(iconset(path.join(repo, "desktop/resources/icons/icon.icns")), "icon_512x512@2x.png"));
  assert.deepEqual([p.w, p.h], [1024, 1024]);
  const opaqueOutside: string[] = [];
  for (let t = 0; t < 1024; t += 8) {
    for (let m = 0; m < 100; m += 8) {
      for (const [x, y] of [[t, m], [t, 1023 - m], [m, t], [1023 - m, t]]) {
        if (p.at(x, y)[3] !== 0) opaqueOutside.push(`${x},${y}`);
      }
    }
  }
  assert.deepEqual(opaqueOutside, []);
  // The tile itself is opaque at its edges' midpoints.
  for (const [x, y] of [[512, 101], [512, 922], [101, 512], [922, 512]]) assert.equal(p.at(x, y)[3], 255, `${x},${y}`);
  // Along each corner's diagonal, a rounded corner of radius r starts r·(1 − 1/√2) in.
  for (const [cx, cy, dx, dy] of [[100, 100, 1, 1], [923, 100, -1, 1], [100, 923, 1, -1], [923, 923, -1, -1]]) {
    let t = 0;
    while (p.at(cx + dx * t, cy + dy * t)[3] < 128) t++;
    const r = t / (1 - Math.SQRT1_2);
    assert.ok(Math.abs(r - 185) <= 2, `corner at ${cx},${cy}: radius ${r.toFixed(1)}`);
  }
});

test("tray templates are 22 and 44 px, every visible pixel black", async () => {
  for (const [file, size] of [["tray-icon.png", 22], ["tray-icon@2x.png", 44]] as const) {
    const p = await pixels(path.join(repo, "desktop/resources/icons", file));
    assert.deepEqual([p.w, p.h], [size, size], file);
    let visible = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const [r, g, b, a] = p.at(x, y);
        if (a > 0) {
          visible++;
          assert.deepEqual([r, g, b], [0, 0, 0], `${file} ${x},${y}`);
        }
      }
    }
    assert.ok(visible > size * 2, `${file} draws the mark`);
  }
});

test("apple-touch-icon is 180 x 180 and opaque", async () => {
  const p = await pixels(path.join(repo, "web/public/apple-touch-icon.png"));
  assert.deepEqual([p.w, p.h], [180, 180]);
  for (let y = 0; y < 180; y++) for (let x = 0; x < 180; x++) assert.equal(p.at(x, y)[3], 255, `${x},${y}`);
});

test("icon-maskable-512: opaque, and every bright pixel sits inside the central 80% circle", async () => {
  const p = await pixels(path.join(repo, "web/public/icon-maskable-512.png"));
  assert.deepEqual([p.w, p.h], [512, 512]);
  const bg = p.at(0, 0);
  const lum = (c: number[]) => (c[0] + c[1] + c[2]) / 3;
  let bright = 0;
  const outside: string[] = [];
  for (let y = 0; y < 512; y++) {
    for (let x = 0; x < 512; x++) {
      const c = p.at(x, y);
      assert.equal(c[3], 255, `${x},${y} opaque`);
      if (lum(c) > lum(bg) + 16) {
        bright++;
        if (Math.hypot(x + 0.5 - 256, y + 0.5 - 256) > 204.8) outside.push(`${x},${y}`);
      }
    }
  }
  assert.ok(bright > 1000, "the mark is there");
  assert.deepEqual(outside, []);
});

test("the web icons have the sizes the manifest and index.html name", async () => {
  for (const [file, size] of [["favicon-16.png", 16], ["favicon-32.png", 32], ["icon-192.png", 192], ["icon-512.png", 512], ["badge-72.png", 72]] as const) {
    const p = await pixels(path.join(repo, "web/public", file));
    assert.deepEqual([p.w, p.h], [size, size], file);
  }
  // favicon.ico: 16, 32 and 48.
  const ico = fs.readFileSync(path.join(repo, "web/public/favicon.ico"));
  const count = ico.readUInt16LE(4);
  assert.deepEqual(Array.from({ length: count }, (_, i) => ico[6 + 16 * i]), [16, 32, 48]);
});
