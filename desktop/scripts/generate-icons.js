#!/usr/bin/env node
// Generates every FounderOS icon from Brody's brand assets (W02-02, CR15).
//
// Nothing is drawn: the outputs composite the byte copies in
// desktop/resources/brand/ (W02-01, sources.json), scaled and clipped.
// Deterministic: no fonts, no timestamps, no random input, and every
// downscale halves step by step with high-quality smoothing before a last
// step to the exact size, so two runs give byte-identical files
// (tests/icons.test.ts). The .icns needs Apple's iconutil (macOS).
//
// Writes, relative to the repo root (or to --out <dir>):
//   desktop/resources/icons/icon.icns          macOS app icon, 10 iconset entries, from the tile
//   desktop/resources/icons/icon.png           512, deb/rpm/Linux window, the tile
//   desktop/resources/icons/icon.ico           Squirrel, PNG entries 16 to 256, the tile
//   desktop/resources/icons/tray-icon.png      22, menu-bar template: the mark's alpha in black
//   desktop/resources/icons/tray-icon@2x.png   44, the same
//   desktop/resources/dmg-background.png       720 x 540, plain (no monogram, no text)
//   desktop/resources/dmg-background@2x.png    1440 x 1080
//   web/public/favicon.ico                     16, 32, 48: the app icon full bleed, corners rounded 22%
//   web/public/favicon-16.png, favicon-32.png  the same
//   web/public/apple-touch-icon.png            180, opaque, full bleed (iOS rounds it)
//   web/public/icon-192.png, icon-512.png      the app icon rounded 22% (PWA manifest, W14)
//   web/public/icon-maskable-512.png           512, opaque, the mark inside the central 80% circle
//   web/public/badge-72.png                    72, the mark's alpha in white (Web Push badge, W14)
//   desktop/resources/icons/ICONS.sha256       sha256 of every file above
//
// The macOS tile follows Apple's grid: a 1024 canvas, an 824 x 824 tile at a
// 100 px inset, corner radius 185, transparent outside.
//
// Run: npm run generate:icons [-- --out <dir>]   (needs the canvas dev dependency)

const { createCanvas, loadImage } = require("canvas");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const desktopDir = path.resolve(__dirname, "..");
const repoDir = path.resolve(desktopDir, "..");
const brandDir = path.join(desktopDir, "resources", "brand");

const outArg = process.argv.indexOf("--out");
const outRoot = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : repoDir;

const OUT = {
  icons: path.join(outRoot, "desktop", "resources", "icons"),
  resources: path.join(outRoot, "desktop", "resources"),
  web: path.join(outRoot, "web", "public"),
};

// Apple's macOS icon grid at 1024 px.
const TILE = { canvas: 1024, inset: 100, size: 824, radius: 185 };
// Web icons: full bleed with 22% corners.
const WEB_RADIUS = 0.22;
// The DMG window's ground and the arrow between the app (200, 280) and
// Applications (520, 280) (MakerDMG contents in forge.config.ts).
const DMG = { w: 720, h: 540, ground: "#f6f6f7", arrow: "#a1a1aa" };

function canvasOf(w, h) {
  const c = createCanvas(w, h);
  const ctx = c.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.quality = "best";
  ctx.patternQuality = "best";
  return { c, ctx };
}

// An image (or canvas) scaled to w x h: halve while the result stays at or
// above the target, then one last step to the exact size.
function scaled(src, w, h) {
  let cur = src;
  let cw = src.width;
  let ch = src.height;
  while (Math.round(cw / 2) >= w && Math.round(ch / 2) >= h) {
    cw = Math.round(cw / 2);
    ch = Math.round(ch / 2);
    const { c, ctx } = canvasOf(cw, ch);
    ctx.drawImage(cur, 0, 0, cw, ch);
    cur = c;
  }
  if (cw === w && ch === h) return cur;
  const { c, ctx } = canvasOf(w, h);
  ctx.drawImage(cur, 0, 0, w, h);
  return c;
}

function roundedClip(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.clip();
}

// The macOS master: the app icon at 824, clipped to the tile, on a
// transparent 1024 canvas.
function macTile(appIcon) {
  const { c, ctx } = canvasOf(TILE.canvas, TILE.canvas);
  roundedClip(ctx, TILE.inset, TILE.inset, TILE.size, TILE.size, TILE.radius);
  ctx.drawImage(scaled(appIcon, TILE.size, TILE.size), TILE.inset, TILE.inset);
  return c;
}

// The app icon full bleed at `size`, corners rounded by `radius` x size (0: square, opaque).
function webIcon(appIcon, size, radius) {
  const { c, ctx } = canvasOf(size, size);
  if (radius > 0) roundedClip(ctx, 0, 0, size, size, size * radius);
  ctx.drawImage(scaled(appIcon, size, size), 0, 0);
  return c;
}

// The mark's alpha in one colour, `content` px wide, centred on a size x size canvas.
function markGlyph(mark, size, content, colour) {
  const h = Math.round((content * mark.height) / mark.width);
  const glyph = scaled(mark, content, h);
  const { c, ctx } = canvasOf(size, size);
  ctx.drawImage(glyph, Math.round((size - content) / 2), Math.round((size - h) / 2));
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = colour;
  ctx.fillRect(0, 0, size, size);
  return c;
}

function dmgBackground(scale) {
  const { c, ctx } = canvasOf(DMG.w * scale, DMG.h * scale);
  ctx.scale(scale, scale);
  ctx.fillStyle = DMG.ground;
  ctx.fillRect(0, 0, DMG.w, DMG.h);
  ctx.strokeStyle = DMG.arrow;
  ctx.fillStyle = DMG.arrow;
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(300, 280);
  ctx.lineTo(412, 280);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(424, 280);
  ctx.lineTo(406, 268);
  ctx.lineTo(406, 292);
  ctx.closePath();
  ctx.fill();
  return c;
}

const written = [];

function write(file, buf) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  written.push(file);
}

const png = (canvas) => canvas.toBuffer("image/png", { compressionLevel: 9, filters: canvas.PNG_ALL_FILTERS });

// ICO with PNG-compressed entries (valid since Windows Vista).
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + 16 * images.length;
  for (const { size, data } of images) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(entry);
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

// icns through Apple's iconutil from a temporary .iconset of the tile.
function icns(tile) {
  if (process.platform !== "darwin") throw new Error("icon.icns needs macOS (iconutil)");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fos-icon-"));
  const iconset = path.join(tmp, "icon.iconset");
  fs.mkdirSync(iconset);
  for (const base of [16, 32, 128, 256, 512]) {
    fs.writeFileSync(path.join(iconset, `icon_${base}x${base}.png`), png(scaled(tile, base, base)));
    fs.writeFileSync(path.join(iconset, `icon_${base}x${base}@2x.png`), png(scaled(tile, base * 2, base * 2)));
  }
  const out = path.join(tmp, "icon.icns");
  execFileSync("iconutil", ["-c", "icns", iconset, "-o", out]);
  const buf = fs.readFileSync(out);
  fs.rmSync(tmp, { recursive: true, force: true });
  return buf;
}

async function main() {
  const appIcon = await loadImage(path.join(brandDir, "founderos-app-icon.png"));
  const mark = await loadImage(path.join(brandDir, "founderos-mark.png"));

  const tile = macTile(appIcon);
  write(path.join(OUT.icons, "icon.icns"), icns(tile));
  write(path.join(OUT.icons, "icon.png"), png(scaled(tile, 512, 512)));
  write(path.join(OUT.icons, "icon.ico"), ico([16, 24, 32, 48, 64, 128, 256].map((s) => ({ size: s, data: png(scaled(tile, s, s)) }))));
  write(path.join(OUT.icons, "tray-icon.png"), png(markGlyph(mark, 22, 18, "#000000")));
  write(path.join(OUT.icons, "tray-icon@2x.png"), png(markGlyph(mark, 44, 36, "#000000")));
  write(path.join(OUT.resources, "dmg-background.png"), png(dmgBackground(1)));
  write(path.join(OUT.resources, "dmg-background@2x.png"), png(dmgBackground(2)));

  write(path.join(OUT.web, "favicon.ico"), ico([16, 32, 48].map((s) => ({ size: s, data: png(webIcon(appIcon, s, WEB_RADIUS)) }))));
  write(path.join(OUT.web, "favicon-16.png"), png(webIcon(appIcon, 16, WEB_RADIUS)));
  write(path.join(OUT.web, "favicon-32.png"), png(webIcon(appIcon, 32, WEB_RADIUS)));
  write(path.join(OUT.web, "apple-touch-icon.png"), png(webIcon(appIcon, 180, 0)));
  write(path.join(OUT.web, "icon-192.png"), png(webIcon(appIcon, 192, WEB_RADIUS)));
  write(path.join(OUT.web, "icon-512.png"), png(webIcon(appIcon, 512, WEB_RADIUS)));
  // The source's mark already sits inside the central 80% circle at full
  // bleed (farthest point 175 of 204.8 px at 512), so the maskable icon is the
  // app icon, square and opaque; icons.test.ts checks the circle.
  write(path.join(OUT.web, "icon-maskable-512.png"), png(webIcon(appIcon, 512, 0)));
  write(path.join(OUT.web, "badge-72.png"), png(markGlyph(mark, 72, 60, "#ffffff")));

  const lines = written
    .map((f) => `${createHash("sha256").update(fs.readFileSync(f)).digest("hex")}  ${path.relative(outRoot, f)}`)
    .sort((a, b) => a.slice(66).localeCompare(b.slice(66)));
  write(path.join(OUT.icons, "ICONS.sha256"), `${lines.join("\n")}\n`);
  for (const f of written) console.log(`wrote ${path.relative(outRoot, f)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
