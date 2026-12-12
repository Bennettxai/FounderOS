#!/usr/bin/env node
// The demo workspace's filming media pack (W12 §3.9, W12-14).
//
//   node scripts/fos/demo/build-media.mjs [--port 8958]
//
// 1. Starts a throwaway Go server of its own (scripts/fos/test-server.mjs:
//    its own test database on the test cluster, named with
//    FOS_TEST_DB_PREFIX, its own Redis and storage, a loopback port that is
//    never the running stack's) serving a production web build made in a
//    temp folder, never web/dist.
// 2. Signs up an owner, sets up two-step sign-in, makes the real workspace,
//    turns the demo workspace on and waits for it to be ready.
// 3. Records scripted tours of the demo workspace's own screens in headless
//    Chromium, at 1920 x 1080 and at a 9:16 phone size (432 x 768, the phone
//    layout), each a pause, a slow scroll down, and back up.
// 4. Draws each tour's title card on the app's own page, with the kit's
//    tokens and fonts (--g-bg, --g-ink, --g-font-sans), and cuts card plus
//    tour with ffmpeg into 1920 x 1080 and 1080 x 1920 H.264 edits; then a
//    poster (PNG) and a thumbnail (JPEG) from each. ffmpeg runs one encode
//    at a time at nice 15, because the Mac it runs on renders too.
// 5. With FOS_DEMO_MEDIA_DIR (a folder of Brody's own non-client clips), each
//    clip is also cut to a 1080 x 1920 footage item with its poster. Unset,
//    the pack is screen tours only.
// 6. Writes the pack to .fos-data/demo-media/<world_version>/ (or
//    FOS_DEMO_MEDIA_OUT/<world_version>/) with manifest.json: each item's id,
//    kind, duration and sha256. The pack is gitignored and never committed;
//    the manifest is also written to
//    desktop/backend-go/internal/founderos/demo/media/manifests/v<N>.json,
//    which is, and which media.Load checks every file against before the
//    demo's Studio uses the pack (TestDemoMediaFromManifest).
// It stops everything it starts and drops its database.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildWebInto, startTestServer } from "../test-server.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const PORT = Number(arg("--port") || process.env.FOS_DEMO_MEDIA_PORT || 8958);
const OUT_ROOT = process.env.FOS_DEMO_MEDIA_OUT || path.join(ROOT, ".fos-data", "demo-media");
const CLIPS_DIR = process.env.FOS_DEMO_MEDIA_DIR || "";
const COMMITTED = path.join(ROOT, "desktop/backend-go/internal/founderos/demo/media/manifests");
const say = (m) => console.log(`[media] ${m}`);

// The tours: the demo workspace's own screens, in the sidebar's order.
const TOURS = [
  { id: "home", title: "Home", path: "/" },
  { id: "studio", title: "Studio", path: "/studio/queue" },
  { id: "library", title: "Studio library", path: "/studio/library" },
  { id: "lab", title: "Content Lab", path: "/lab" },
  { id: "funnel", title: "Funnel", path: "/funnel" },
  { id: "agents", title: "Agents", path: "/agents" },
  { id: "brain", title: "Brain", path: "/brain" },
  { id: "usage", title: "Usage", path: "/usage" },
  { id: "compute", title: "Compute", path: "/compute" },
];
const ASPECTS = [
  { key: "16x9", kind: "tour_16x9", viewport: { width: 1920, height: 1080 }, out: { w: 1920, h: 1080 }, mobile: false },
  { key: "9x16", kind: "tour_9x16", viewport: { width: 432, height: 768 }, out: { w: 1080, h: 1920 }, mobile: true },
];
const CARD_S = 2;

function ffmpeg(args, what) {
  const r = spawnSync("nice", ["-n", "15", "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", ...args], { encoding: "utf8", maxBuffer: 16 << 20 });
  if (r.status !== 0) throw new Error(`ffmpeg (${what}) failed: ${(r.stderr || "").trim().split("\n").slice(-6).join("\n")}`);
}

function probe(file) {
  const r = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", file], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`ffprobe ${file}: ${r.stderr}`);
  const j = JSON.parse(r.stdout);
  return { width: j.streams?.[0]?.width ?? 0, height: j.streams?.[0]?.height ?? 0, duration: Number(j.format?.duration ?? 0) };
}

function item(dir, id, kind, file, extra = {}) {
  const p = path.join(dir, file);
  const b = fs.readFileSync(p);
  const { width, height, duration } = probe(p);
  const out = { id, kind, file, ...extra, width, height, bytes: b.length, sha256: crypto.createHash("sha256").update(b).digest("hex") };
  if (kind === "tour_16x9" || kind === "tour_9x16" || kind === "footage") out.duration_s = Math.round(duration * 1000) / 1000;
  return out;
}

// ---- the API, as the web app calls it ----
function client(base) {
  const jar = new Map();
  let csrf = "";
  let workspace = "";
  async function call(method, p, body) {
    const headers = { Accept: "application/json", Origin: base };
    if (jar.size) headers.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    if (method !== "GET") headers["X-CSRF-Token"] = csrf;
    if (workspace) headers["X-Workspace-ID"] = workspace;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`${base}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const m = /^([^=]+)=([^;]*)/.exec(c);
      if (m) jar.set(m[1], m[2]);
    }
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, json, text };
  }
  return {
    call,
    jar,
    setWorkspace: (w) => (workspace = w),
    async refreshCsrf() {
      const c = await call("GET", "/api/v1/auth/csrf");
      csrf = c.json?.csrf_token || jar.get("csrf_token") || csrf;
    },
  };
}

// RFC 6238 TOTP (SHA-1, 30 s, 6 digits), as an authenticator app computes it.
function totp(base32, at = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of base32.replace(/\s+/g, "").toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = crypto.createHmac("sha1", key).update(counter).digest();
  const off = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 1_000_000).padStart(6, "0");
}

async function setup(base) {
  const api = client(base);
  await api.refreshCsrf();
  const email = `owner-${crypto.randomBytes(3).toString("hex")}@pinecrest.studio`;
  const up = await api.call("POST", "/api/v1/auth/sign-up/email", { email, password: `Media-${crypto.randomBytes(12).toString("hex")}`, name: "Pack Owner" });
  if (up.status >= 300) throw new Error(`sign-up: HTTP ${up.status} ${up.text.slice(0, 200)}`);
  await api.refreshCsrf();
  const begin = await api.call("POST", "/api/v1/fos/account/mfa/totp", {});
  if (begin.status !== 200 || !begin.json?.secret) throw new Error(`start two-step sign-in: HTTP ${begin.status}`);
  const confirm = await api.call("POST", "/api/v1/fos/account/mfa/totp/confirm", { code: totp(begin.json.secret) });
  if (confirm.status !== 200) throw new Error(`confirm two-step sign-in: HTTP ${confirm.status}`);
  await api.refreshCsrf();
  const w = await api.call("POST", "/api/v1/workspaces", { name: "Owner workspace", slug: `owner-${crypto.randomBytes(3).toString("hex")}` });
  const real = w.json?.id || w.json?.workspace?.id || w.json?.data?.id;
  if (!real) throw new Error(`no real workspace: HTTP ${w.status} ${w.text.slice(0, 200)}`);
  api.setWorkspace(real);
  const on = await api.call("PUT", "/api/v1/fos/settings/demo", { on: true });
  if (on.status !== 202) throw new Error(`turning the demo workspace on: HTTP ${on.status} ${on.text.slice(0, 300)}`);
  const until = Date.now() + 600_000;
  for (;;) {
    const st = await api.call("GET", "/api/v1/fos/settings/demo");
    if (st.json?.state === "ready") {
      const cookies = [...api.jar].map(([name, value]) => ({ name, value, domain: "127.0.0.1", path: "/", httpOnly: true, secure: false, sameSite: "Lax" }));
      return { demo: st.json.workspace.id, name: st.json.workspace.name ?? "", worldVersion: st.json.world_version, cookies };
    }
    if (st.json?.state === "failed" || Date.now() > until) throw new Error(`demo workspace: ${st.text.slice(0, 300)}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

// The page's largest scrolling area: main's scroller, or the window.
const SCROLL = `(() => {
  const els = [document.scrollingElement, ...document.querySelectorAll('main, main *')].filter((e) => e && e.scrollHeight > e.clientHeight + 40 && /(auto|scroll)/.test(getComputedStyle(e).overflowY + (e === document.scrollingElement ? 'auto' : '')));
  els.sort((a, b) => b.scrollHeight - a.scrollHeight);
  return els[0] || document.scrollingElement;
})()`;

async function tourOf(browser, base, s, tour, aspect, work) {
  const dir = path.join(work, "rec", `${tour.id}-${aspect.key}`);
  const ctx = await browser.newContext({
    viewport: aspect.viewport,
    deviceScaleFactor: 1,
    isMobile: aspect.mobile,
    hasTouch: aspect.mobile,
    colorScheme: "dark",
    recordVideo: { dir, size: aspect.viewport },
  });
  await ctx.addCookies(s.cookies.map((c) => ({ ...c, domain: new URL(base).hostname })));
  await ctx.addInitScript((id) => localStorage.setItem("fos-workspace-id", id), s.demo);
  const page = await ctx.newPage();
  const started = Date.now();
  await page.goto(`${base}${tour.path}`);
  await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => undefined);
  await page.locator("main").first().waitFor({ state: "visible", timeout: 20_000 });
  await page.waitForTimeout(1500);
  const settled = (Date.now() - started) / 1000;
  await page.waitForTimeout(1500);
  // Down in steps over about 6 s, a breath, then back up.
  const steps = 24;
  for (let i = 1; i <= steps; i++) {
    await page.evaluate(([sel, f]) => {
      const el = eval(sel);
      el.scrollTo({ top: (el.scrollHeight - el.clientHeight) * f, behavior: "instant" });
    }, [SCROLL, i / steps]);
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(1200);
  for (let i = steps - 1; i >= 0; i -= 3) {
    await page.evaluate(([sel, f]) => {
      const el = eval(sel);
      el.scrollTo({ top: (el.scrollHeight - el.clientHeight) * f, behavior: "instant" });
    }, [SCROLL, i / steps]);
    await page.waitForTimeout(200);
  }
  await page.waitForTimeout(1200);
  const text = await page.locator("main").innerText().catch(() => "");
  if (/something went wrong/i.test(text)) throw new Error(`${tour.path}: the page shows an error`);
  const video = page.video();
  await ctx.close();
  return { file: await video.path(), from: Math.max(0, settled - 0.2) };
}

// The title card, drawn on the app's own page with the kit's tokens and fonts.
async function cardOf(browser, base, s, tour, aspect, file) {
  const scale = aspect.out.w / aspect.viewport.width;
  const ctx = await browser.newContext({ viewport: aspect.viewport, deviceScaleFactor: scale, colorScheme: "dark" });
  await ctx.addCookies(s.cookies.map((c) => ({ ...c, domain: new URL(base).hostname })));
  await ctx.addInitScript((id) => localStorage.setItem("fos-workspace-id", id), s.demo);
  const page = await ctx.newPage();
  await page.goto(`${base}/`);
  await page.locator("main").first().waitFor({ state: "visible", timeout: 20_000 });
  await page.evaluate(
    ([title, name, mobile]) => {
      const card = document.createElement("div");
      card.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:0.6em;background:var(--g-bg);color:var(--g-ink);font-family:var(--g-font-sans);";
      const h = document.createElement("div");
      h.textContent = title;
      h.style.cssText = `font-size:${mobile ? 44 : 88}px;font-weight:300;letter-spacing:-0.02em;line-height:1.05;text-align:center;padding:0 0.5em;`;
      const sub = document.createElement("div");
      sub.textContent = name;
      sub.style.cssText = `font-size:${mobile ? 16 : 26}px;color:var(--g-muted);letter-spacing:0.02em;`;
      card.append(h);
      if (name) card.append(sub);
      document.body.append(card);
    },
    [tour.title, s.name, aspect.mobile],
  );
  await page.waitForTimeout(300);
  await page.screenshot({ path: file });
  const bg = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--g-bg").trim());
  await ctx.close();
  return /^#[0-9a-f]{6}$/i.test(bg) ? bg : "#030304";
}

async function main() {
  for (const t of ["ffmpeg", "ffprobe"]) if (spawnSync(t, ["-version"]).status !== 0) throw new Error(`${t} not found`);
  const work = fs.mkdtempSync(path.join(process.env.FOS_DEMO_MEDIA_TMP || os.tmpdir(), "fos-media-"));
  let srv;
  let browser;
  try {
    const webDir = await buildWebInto(path.join(work, "dist"), say);
    srv = await startTestServer({
      port: PORT,
      webDir,
      prefix: `${process.env.FOS_TEST_DB_PREFIX || "fos_w12"}media`,
      fakes: "",
      log: say,
      env: { FOS_DEMO_WORKSPACE: "allow", TOKEN_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64") },
    });
    const s = await setup(srv.url);
    if (!Number.isInteger(s.worldVersion) || s.worldVersion < 1) throw new Error(`the demo answered world_version ${s.worldVersion}`);
    say(`the demo workspace is ready (world version ${s.worldVersion})`);
    const { chromium } = await import(path.join(ROOT, "web/node_modules/@playwright/test/index.mjs"));
    browser = await chromium.launch({ headless: true });

    // Record everything first, then encode one at a time.
    const recs = [];
    for (const tour of TOURS) {
      for (const aspect of ASPECTS) {
        const rec = await tourOf(browser, srv.url, s, tour, aspect, work);
        const card = path.join(work, `card-${tour.id}-${aspect.key}.png`);
        const bg = await cardOf(browser, srv.url, s, tour, aspect, card);
        recs.push({ tour, aspect, rec, card, bg });
        say(`recorded ${tour.path} at ${aspect.key}`);
      }
    }
    await browser.close();
    browser = null;

    const pack = path.join(work, "pack");
    fs.mkdirSync(pack);
    const items = [];
    for (const { tour, aspect, rec, card, bg } of recs) {
      const { w, h } = aspect.out;
      const name = `tour-${tour.id}-${aspect.key}`;
      const file = `${name}.mp4`;
      ffmpeg(
        [
          "-loop", "1", "-framerate", "30", "-t", String(CARD_S), "-i", card,
          "-ss", rec.from.toFixed(2), "-i", rec.file,
          "-filter_complex",
          `[0:v]scale=${w}:${h},setsar=1,format=yuv420p[c];[1:v]fps=30,scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=${bg},setsar=1,format=yuv420p[t];[c][t]concat=n=2:v=1:a=0[v]`,
          "-map", "[v]", "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-movflags", "+faststart", "-map_metadata", "-1",
          path.join(pack, file),
        ],
        name,
      );
      const v = item(pack, name, aspect.kind, file, { title: tour.title });
      items.push(v);
      const at = (CARD_S + (v.duration_s - CARD_S) * 0.25).toFixed(2);
      ffmpeg(["-ss", at, "-i", path.join(pack, file), "-frames:v", "1", path.join(pack, `${name}-poster.png`)], `${name} poster`);
      items.push(item(pack, `poster-${tour.id}-${aspect.key}`, "poster", `${name}-poster.png`, { of: name }));
      ffmpeg(["-ss", at, "-i", path.join(pack, file), "-frames:v", "1", "-vf", aspect.key === "16x9" ? "scale=480:-2" : "scale=-2:480", "-q:v", "3", path.join(pack, `${name}-thumb.jpg`)], `${name} thumbnail`);
      items.push(item(pack, `thumb-${tour.id}-${aspect.key}`, "thumbnail", `${name}-thumb.jpg`, { of: name }));
      say(`cut ${file} (${v.duration_s} s)`);
    }

    // Brody's own clips, when given: footage for the shoots.
    if (CLIPS_DIR) {
      const clips = fs.readdirSync(CLIPS_DIR).filter((f) => /\.(mp4|mov|m4v)$/i.test(f)).sort();
      if (!clips.length) throw new Error(`FOS_DEMO_MEDIA_DIR has no .mp4, .mov or .m4v files: ${CLIPS_DIR}`);
      clips.forEach((f, i) => {
        const name = `footage-${String(i + 1).padStart(2, "0")}`;
        ffmpeg(
          ["-i", path.join(CLIPS_DIR, f), "-vf", "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-map_metadata", "-1", path.join(pack, `${name}.mp4`)],
          name,
        );
        const v = item(pack, name, "footage", `${name}.mp4`);
        items.push(v);
        ffmpeg(["-ss", (v.duration_s * 0.3).toFixed(2), "-i", path.join(pack, `${name}.mp4`), "-frames:v", "1", path.join(pack, `${name}-poster.png`)], `${name} poster`);
        items.push(item(pack, `poster-${name}`, "poster", `${name}-poster.png`, { of: name }));
        say(`cut footage ${name}`);
      });
    } else {
      say("FOS_DEMO_MEDIA_DIR is unset: screen tours only");
    }

    const manifest = { world_version: s.worldVersion, built_at: new Date().toISOString(), items };
    const json = `${JSON.stringify(manifest, null, 1)}\n`;
    fs.writeFileSync(path.join(pack, "manifest.json"), json);
    // Replace the old pack for this version in one step.
    const dest = path.join(OUT_ROOT, String(s.worldVersion));
    fs.mkdirSync(OUT_ROOT, { recursive: true });
    const old = `${dest}.old-${process.pid}`;
    if (fs.existsSync(dest)) fs.renameSync(dest, old);
    fs.cpSync(pack, dest, { recursive: true });
    fs.rmSync(old, { recursive: true, force: true });
    fs.mkdirSync(COMMITTED, { recursive: true });
    fs.writeFileSync(path.join(COMMITTED, `v${s.worldVersion}.json`), json);
    const bytes = items.reduce((n, i) => n + i.bytes, 0);
    const seconds = items.filter((i) => i.duration_s).reduce((n, i) => n + i.duration_s, 0);
    say(`wrote ${items.length} items (${(bytes / 1e6).toFixed(1)} MB, ${seconds.toFixed(0)} s of video) to ${path.relative(ROOT, dest)}; manifest committed at ${path.relative(ROOT, path.join(COMMITTED, `v${s.worldVersion}.json`))}`);
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    if (srv) await srv.stop();
    if (!process.env.FOS_DEMO_MEDIA_KEEP) fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(`[media] FAIL: ${e.message}`);
  process.exit(1);
});
