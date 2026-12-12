// The packaged visual run (W03-23), FounderOS-added in an upstream area
// (docs/founderos/CHANGES.md). Launches the packaged app hidden
// (FOS_HIDE_WINDOW=1) through a clone with the inspector fuse back on
// (test-copy.ts), with background throttling off from the test.
//
// Under D9 (W02-19) the page comes from its server, so the test serves web/dist
// plus /health on a loopback port (web/tests/visual/serve-dist.mjs) as
// FOUNDEROS_API_URL and answers /api/** with the e2e mocks. On every route, in
// both modes, it runs the DOM probes: frost scope at rest, frost change on
// overlay triggers, bounce, layout shift and clip, plus the fit probe at zoom
// 1.0, 1.1, 1.25 and 1.5 on a 1024 x 700 content size. The shared frame's
// triggers run once per module, on its representative route, as in the
// browser (CR30). The window composites on the GPU, so its frame numbers are
// checked against perf-gl's GPU rows, not the software browser (CR31, below).
//
// The guard: requestAnimationFrame must fire at least 50 times a second in the
// hidden window, else the bounce probe polls every 16 ms and the report says
// so. Verdicts go to test-results/visual/packaged.json; where the browser run
// (web/test-results/visual/report.json) has the same route and mode, every
// DOM verdict must match, and differences are listed and fail.
//
// A packaged build from before D9 loads app://localhost, not the server: the
// run is skipped with that reason until W02-22's refreshed build exists.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { inspectableCopy } from "./test-copy";
import { interceptFileChoosers } from "../file-chooser";
import { judgeCheckerboard, type CheckerFrame } from "./checkerboard";

const desktopDir = path.resolve(__dirname, "../../..");
const webDir = path.resolve(desktopDir, "../web");
const target = `${process.platform}-${process.arch}`;
const appBundle = process.env.FOS_PACKAGED_APP || path.join(desktopDir, "out", `FounderOS-${target}`, "FounderOS.app");
const resultsDir = process.env.FOS_VISUAL_RESULTS ? path.resolve(process.env.FOS_VISUAL_RESULTS) : path.join(webDir, "test-results/visual");
const ZOOMS = [1, 1.1, 1.25, 1.5];
/**
 * Which routes: by default the three W03-30 names (Connections, Settings,
 * Agents), which keep `test:packaged` inside W03-25's 15 minutes; every route
 * crawls about 2,000 triggers one window at a time (about 5 minutes a route).
 * FOS_VISUAL_ROUTES=all runs every route; FOS_VISUAL_ROUTES=/a,/b those (a shard).
 */
const ROUTES_ENV = process.env.FOS_VISUAL_ROUTES?.trim() || "/connections,/settings,/agents";
const ONLY = ROUTES_ENV === "all" ? null : ROUTES_ENV.split(",").map((s) => s.trim()).filter(Boolean);
const MODES = ["grey", "white"] as const;

type Verdict = { route: string; mode: string; probe: string; trigger: string; fail: boolean; detail?: string };

let server: { url: string; close: () => Promise<void> };
let app: ElectronApplication;
let win: Page;
/** File choosers the run intercepted (each an upload control the crawler pressed). */
let choosers = 0;
let d9 = false;
let rafRate = 0;
const verdicts: Verdict[] = [];

// web's harness, loaded once the server's URL (the API under D9) is known. Loaded by computed path, so
// desktop's typecheck (no DOM lib) never compiles web's browser-side files; they are typed in web.
/* The harness's modules are typed in web/; here they're used through this thin, loose shape. */
type Loose = any; // eslint-disable-line @typescript-eslint/no-explicit-any
let H: Loose;
let R: Loose;
let C: Loose;
let M: Loose;
const fromWeb = (p: string): Promise<Loose> => import(path.join(webDir, p));

// With FOS_VISUAL_ROUTES=all the route tests take hours; a shard or the default three fit the budget.
const ROUTE_TIMEOUT = ROUTES_ENV === "all" ? 6 * 60 * 60_000 : 60 * 60_000;
test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(10 * 60_000);
  if (!fs.existsSync(path.join(appBundle, "Contents", "MacOS", "FounderOS"))) throw new Error(`No packaged app at ${appBundle}. Build it with npm run make.`);
  const { serveDist } = (await import(path.join(webDir, "tests/visual/serve-dist.mjs"))) as {
    serveDist: (o: { dir: string }) => Promise<{ url: string; close: () => Promise<void> }>;
  };
  // FOS_VISUAL_WEB_DIR: the web build to serve (web/dist by default; the browser harness's dist-visual works too)
  server = await serveDist({ dir: process.env.FOS_VISUAL_WEB_DIR ? path.resolve(process.env.FOS_VISUAL_WEB_DIR) : path.join(webDir, "dist") });
  process.env.FOS_E2E_API_URL = server.url;
  process.env.FOS_VISUAL_BASE_URL = server.url;
  H = await fromWeb("tests/visual/harness.ts");
  R = await fromWeb("tests/visual/routes.ts");
  C = await fromWeb("tests/visual/crawl.ts");
  M = await fromWeb("tests/e2e/mock-api.ts");
  const A = await fromWeb("tests/visual/probes/agent.ts");
  const { WELCOME_CHECK_KEY } = await fromWeb("src/lib/welcome-check.ts");
  const executable = await inspectableCopy(appBundle);
  const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), `fos-pkg-vis-${p}-`));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith("FOUNDEROS_") || k.startsWith("OPTIMAL_") || ["FOS_WEB_URL", "FOS_WEB_PORT", "FOS_RENDERER_DIR", "ELECTRON_RUN_AS_NODE"].includes(k)) continue;
    env[k] = v;
  }
  app = await electron.launch({
    executablePath: executable,
    args: [],
    env: { ...env, FOUNDEROS_API_URL: server.url, FOUNDEROS_USER_DATA_DIR: tmp("profile"), FOUNDEROS_HOME: tmp("home"), FOUNDEROS_NO_GLOBAL_SHORTCUTS: "1", FOS_HIDE_WINDOW: "1" },
  });
  // Never the native file picker on the owner's screen (file-chooser.ts): the crawler presses every upload
  // control, and in Electron that click is a real gesture. Intercepted, the trigger still counts as exercised.
  interceptFileChoosers(app, () => void (choosers += 1));
  win = await app.firstWindow();
  await win.waitForLoadState("domcontentloaded");
  d9 = new URL(win.url()).origin === new URL(server.url).origin;
  // One window for the whole run, so its init scripts go in once: the probe agent, the workspace and the
  // welcome check, and a document-start reset of the stored appearance so the cookie set per load decides it.
  await win.addInitScript(A.installAgent, A.AGENT_CONFIG);
  await win.addInitScript(
    ([ws, key, sid]: string[]) => {
      const ls = (globalThis as Loose).localStorage;
      ls.removeItem("fos-appearance");
      ls.setItem("fos-workspace-id", ws);
      ls.setItem(key, sid);
    },
    [M.E2E_WORKSPACE_ID, WELCOME_CHECK_KEY, M.E2E_SESSION_ID],
  );
  win.on("dialog", (d) => void d.dismiss().catch(() => undefined));
  // The window loaded the server's page before the mocks and the probe agent existed: load a route again,
  // mocks first, so every test starts on a page that has both.
  if (d9) {
    const home = R.PROBED_ROUTES.find((r: Loose) => r.pattern === "/");
    await prime(home, "grey");
    await H.load(win, home);
  }
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) {
      w.webContents.setBackgroundThrottling(false);
      w.setContentSize(1400, 900);
    }
  });
});

test.afterAll(async () => {
  console.log(`[visual] file choosers intercepted: ${choosers}`);
  await app?.close().catch(() => undefined);
  await server?.close().catch(() => undefined);
  if (verdicts.length) {
    fs.mkdirSync(resultsDir, { recursive: true });
    fs.writeFileSync(path.join(resultsDir, "packaged.json"), JSON.stringify({ at: new Date().toISOString(), d9, rafRate, polled: rafRate < 50, verdicts }, null, 1));
  }
});

async function setZoom(z: number) {
  await app.evaluate(({ BrowserWindow }, f) => BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(f), z);
}

async function setContent(w: number, h: number) {
  await app.evaluate(({ BrowserWindow }, [cw, ch]) => BrowserWindow.getAllWindows()[0]?.setContentSize(cw, ch), [w, h] as const);
}

/** Fresh mocks (new server state) on the window, the ground's cookie, and the server's own files passed through. */
async function prime(route: Loose, ground: "grey" | "white") {
  await win.unrouteAll({ behavior: "ignoreErrors" });
  await win.context().clearCookies();
  await M.mockApi(win, { ...route.api, welcomeChecked: false });
  await win.context().addCookies([{ name: "fos-appearance", value: encodeURIComponent(JSON.stringify(H.appearanceValue(ground))), url: server.url }]);
  // Last registered runs first: the page, its assets and /health go to serve-dist; /api/** falls back to the mocks.
  await win.route(`${server.url}/**`, (r) => (new URL(r.request().url()).pathname.startsWith("/api/") ? r.fallback() : r.continue()));
}

test("the hidden window draws frames (the rAF guard)", async () => {
  test.skip(!d9, "this packaged build predates D9 (W02-19): it loads app://localhost, not the server. Waits on W02-22's refreshed build");
  rafRate = await win.evaluate(() => (globalThis as Loose).__vis.rafRate(1000));
  test.info().annotations.push({ type: "raf", description: `${Math.round(rafRate)} frames a second${rafRate < 50 ? "; the bounce probe polls every 16 ms" : ""}` });
  expect(rafRate).toBeGreaterThan(0);
});

for (const mode of MODES) {
  test(`every route · ${mode} · DOM probes in the packaged app`, async () => {
    test.skip(!d9, "this packaged build predates D9 (W02-19). Waits on W02-22's refreshed build");
    test.setTimeout(ROUTE_TIMEOUT);
    const poll = rafRate < 50;
    for (const route of R.PROBED_ROUTES.filter((r: Loose) => !ONLY || ONLY.includes(r.pattern))) {
      await setZoom(1);
      await setContent(1400, 900);
      await prime(route, mode);
      await H.load(win, route);
      const scope = await win.evaluate(() => (globalThis as Loose).__vis.frostScope());
      verdicts.push({ route: route.pattern, mode, probe: "frost-scope", trigger: "(rest)", fail: scope.outside.length > 0 || scope.count > 3, detail: `${scope.count} frosted` });
      const clips = await win.evaluate(() => (globalThis as Loose).__vis.clip());
      verdicts.push({ route: route.pattern, mode, probe: "clip", trigger: "(rest)", fail: clips.length > 0, detail: `${clips.length} cut` });
      // CR30: the shared frame's triggers once per module, on its representative route, as in the browser run
      const triggers = (await C.enumerateTriggers(win)).filter((t: Loose) => !t.skip && R.probesFrameHere(route.pattern, t.landmark));
      for (const t of triggers) {
        await prime(route, mode);
        const r = await H.runTrigger(win, route, t, { poll });
        const p = r.probes;
        if (!p) continue;
        const overlay = p.newPopups.length > 0;
        const cross = H.moduleOf(p.pathAfter) !== H.moduleOf(p.pathBefore);
        verdicts.push({ route: route.pattern, mode, probe: "frost-change", trigger: t.key, fail: overlay && p.frostChanged.length > 0 });
        verdicts.push({ route: route.pattern, mode, probe: "bounce", trigger: t.key, fail: p.bounced.some((b: Loose) => !(cross && b.inMain)) });
        verdicts.push({ route: route.pattern, mode, probe: "layout-shift", trigger: t.key, fail: overlay && p.shift > 0.01 });
        verdicts.push({ route: route.pattern, mode, probe: "clip", trigger: t.key, fail: p.newClips.length > 0 });
      }
      for (const z of ZOOMS) {
        await setContent(1024, 700);
        await setZoom(z);
        await prime(route, mode);
        await H.load(win, route);
        const fit = await win.evaluate(() => (globalThis as Loose).__vis.fit());
        verdicts.push({ route: route.pattern, mode, probe: "fit", trigger: `(fit zoom ${z})`, fail: fit.length > 0, detail: fit.slice(0, 3).map((f: Loose) => f.check).join("; ") });
      }
    }
  });
}

test("the packaged verdicts match the browser's", async () => {
  test.skip(!d9, "this packaged build predates D9 (W02-19). Waits on W02-22's refreshed build");
  const reportFile = path.join(resultsDir, "report.json");
  test.skip(!fs.existsSync(reportFile), "no browser run in this results folder (npm --prefix web run test:visual first)");
  type Part = { route: string; mode: string; probes: string[]; findings: { probe: string; trigger: string }[]; coverage?: unknown };
  const report = JSON.parse(fs.readFileSync(reportFile, "utf8")) as { parts: Part[] };
  const browserFails = new Set(report.parts.flatMap((p) => p.findings.map((f) => `${f.probe}|${p.route}|${p.mode}|${f.trigger}`)));
  const covered = new Set(report.parts.flatMap((p) => p.probes.map((pr) => `${pr}|${p.route}|${p.mode}`)));
  const diffs: string[] = [];
  for (const v of verdicts) {
    if (v.probe === "fit") continue; // the browser sweeps CSS sizes, the app real zoom factors: compared by hand in the report
    if (!covered.has(`${v.probe}|${v.route}|${v.mode}`)) continue;
    const k = `${v.probe}|${v.route}|${v.mode}|${v.trigger}`;
    if (v.fail !== browserFails.has(k)) diffs.push(`${k}: packaged ${v.fail ? "fails" : "passes"}, browser ${v.fail ? "passes" : "fails"}`);
  }
  expect(diffs).toEqual([]);
});

// ---- CR31 (W03-30): the packaged window's frames against perf-gl's GPU rows ----
//
// The hidden packaged window composites on the GPU, so its frame numbers are
// compared with perf-gl's GPU rows (W03-32, web/tests/visual/gpu) for the same
// route and action, within perf-gl's budgets: frame time p95 <= 16.7 ms on the
// 60 Hz grid, dropped <= 1 %, render passes a frame and checkerboarding within
// the row's own budget. CR35: a checkerboarded frame counts only when it hurts
// smoothness or a visible tile isn't ready in it (needs_raster here, see
// checkerboard.ts); a needs_record-only frame is listed in the row's
// `checkerboardExcused` with its reason. A measure over budget is tolerated only where the GPU
// row is over on the same measure and known-failures.json lists that row (its
// library request, CR20c). A pair with no GPU row is reported as unmatched and
// doesn't fail. The GPU rows come from FOS_VISUAL_GPU_RESULTS (a gpu.json), or
// gpu.json in the results folder; with neither, the check is skipped and says so.
// FOS_VISUAL_FRAME_TRIAL=1 also scores the pixel probe on every overlay trigger
// the browser scored; perf-gl has no pixel rows, so those are reported unmatched.
const TRIAL = process.env.FOS_VISUAL_FRAME_TRIAL === "1";
const GPU_FILE = process.env.FOS_VISUAL_GPU_RESULTS ? path.resolve(process.env.FOS_VISUAL_GPU_RESULTS) : path.join(resultsDir, "gpu.json");
const TRACE_CATEGORIES = ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame", "loading", "cc", "viz", "benchmark"];
const FRAME_MS = 1000 / 60;

/** A trace over CDP (Electron has no Browser.startTracing), summarised as the browser harness does. */
async function cdpTraced(page: Page, pass: () => Promise<void>): Promise<Loose> {
  const T = await fromWeb("tests/visual/probes/trace.ts");
  const cdp = await page.context().newCDPSession(page);
  const done = new Promise<string>((resolve) => cdp.once("Tracing.tracingComplete", (e: Loose) => resolve(e.stream)));
  await cdp.send("Tracing.start", { transferMode: "ReturnAsStream", traceConfig: { includedCategories: TRACE_CATEGORIES } } as Loose);
  await pass();
  await cdp.send("Tracing.end");
  const stream = await done;
  let text = "";
  for (;;) {
    const chunk = (await cdp.send("IO.read", { handle: stream } as Loose)) as Loose;
    text += chunk.base64Encoded ? Buffer.from(chunk.data, "base64").toString() : chunk.data;
    if (chunk.eof) break;
  }
  await cdp.send("IO.close", { handle: stream } as Loose).catch(() => undefined);
  await cdp.detach().catch(() => undefined);
  const parsed = JSON.parse(text) as Loose;
  return T.summarise(Array.isArray(parsed) ? parsed : parsed.traceEvents);
}

/** rAF intervals in the window over a pass. */
async function rafDuring(page: Page, pass: () => Promise<void>): Promise<number[]> {
  await page.evaluate(() => {
    const w = globalThis as Loose;
    w.__pkgRaf = { ts: [] as number[], on: true };
    const loop = (t: number) => {
      if (!w.__pkgRaf.on) return;
      w.__pkgRaf.ts.push(t);
      w.requestAnimationFrame(loop);
    };
    w.requestAnimationFrame(loop);
  });
  await pass();
  return page.evaluate(() => {
    const w = globalThis as Loose;
    w.__pkgRaf.on = false;
    const ts: number[] = w.__pkgRaf.ts;
    return ts.slice(1).map((t, i) => t - ts[i]!);
  });
}

const frames2 = () => win.evaluate(() => new Promise<void>((r) => (globalThis as Loose).requestAnimationFrame(() => (globalThis as Loose).requestAnimationFrame(() => r()))));

/** perf-gl's actions (web/tests/visual/gpu), replayed in the packaged window. */
const GPU_ACTIONS: { pass: string; route: string; run: () => Promise<void> }[] = [
  { pass: "Connections scroll", route: "/connections", run: async () => void (await (await fromWeb("tests/visual/probes/trace.ts")).scrollPass(win)) },
  { pass: "Home scroll", route: "/", run: async () => void (await (await fromWeb("tests/visual/probes/trace.ts")).scrollPass(win)) },
  {
    pass: "Connections resize",
    route: "/connections",
    run: async () => {
      const widths: number[] = [];
      for (let w = 1380; w > 900; w -= 20) widths.push(w);
      widths.push(900);
      for (let w = 920; w < 1400; w += 20) widths.push(w);
      widths.push(1400);
      for (const w of widths) {
        await setContent(w, 900);
        await frames2();
      }
    },
  },
  {
    pass: "Connections hover across 12 cards",
    route: "/connections",
    run: async () => {
      const cards = ((await win.evaluate(() => (globalThis as Loose).__vis.rects("[data-slot=card].glass-face"))) as Loose[]).filter((r) => r.y > 60 && r.y + r.height < 900).slice(0, 12);
      for (const c of cards) {
        await win.mouse.move(c.x + c.width / 2, c.y + c.height / 2, { steps: 4 });
        await win.waitForTimeout(220);
      }
    },
  },
  {
    pass: "Connections Notifications sheet open and close",
    route: "/connections",
    run: async () => {
      await win.locator('[data-slot=app-topbar] button[aria-label="Notifications"]').click();
      await win.waitForTimeout(900);
      await win.keyboard.press("Escape");
      await win.waitForTimeout(900);
    },
  },
];

/**
 * `checkerboard` is the count CR35 judges against the GPU row's budget; `checkerboardExcused` lists the
 * checkerboarded frames it doesn't count (needs_record only, smoothness unaffected), each with its reason.
 */
type Measured = { p95Ms: number; droppedPct: number; dropped: number; expected: number; passesPerFrame: number; checkerboard: number; checkerboardExcused: { t: number; reason: string }[]; presented: number };

async function measureAction(run: () => Promise<void>): Promise<Measured> {
  let deltas: number[] = [];
  const s = await cdpTraced(win, async () => {
    deltas = await rafDuring(win, run);
  });
  // the 60 Hz grid perf-gl uses (the hidden window paces rAF at 120 a second; a short interval counts as one refresh)
  const grid = deltas.map((d) => Math.max(1, Math.round(d / FRAME_MS)) * FRAME_MS);
  let dropped = 0;
  for (const d of grid) dropped += Math.max(0, Math.round(d / FRAME_MS) - 1);
  const sorted = [...grid].sort((a, b) => a - b);
  const p95 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.95 * sorted.length) - 1))]! : NaN;
  const expected = grid.length + dropped;
  // CR35: the trace doesn't carry the cc debug category here, so the smoothness flag and needs_raster decide
  const cb = judgeCheckerboard((s.checkerboarded ?? []) as CheckerFrame[]);
  return { p95Ms: Math.round(p95 * 10) / 10, droppedPct: expected ? Math.round((1000 * dropped) / expected) / 10 : 0, dropped, expected, passesPerFrame: s.passesPerFrame, checkerboard: cb.counted, checkerboardExcused: cb.excused, presented: s.presented };
}

/** The measures over perf-gl's budget (a GPU row's `budget`). */
function overBudget(m: Measured, b: { p95Ms: number; droppedPct: number; passesPerFrame: number; checkerboard: number | null }): string[] {
  const out: string[] = [];
  if (m.p95Ms > b.p95Ms) out.push("p95Ms");
  if (m.droppedPct > b.droppedPct) out.push("droppedPct");
  if (m.passesPerFrame > b.passesPerFrame) out.push("passesPerFrame");
  if (b.checkerboard !== null && m.checkerboard > b.checkerboard) out.push("checkerboard");
  return out;
}

test("CR31: the packaged window's frames against perf-gl's GPU rows (W03-30), and the pixel trial", async () => {
  test.skip(!d9, "this packaged build predates D9 (W02-19). Waits on W02-22's refreshed build");
  test.skip(!fs.existsSync(GPU_FILE), `no perf-gl GPU rows at ${GPU_FILE} (run perf-gl's tests/visual/gpu, or set FOS_VISUAL_GPU_RESULTS)`);
  test.setTimeout(90 * 60_000);
  const gpu = JSON.parse(fs.readFileSync(GPU_FILE, "utf8")) as Record<string, Loose>;
  const Rp = await fromWeb("tests/visual/report.ts");
  const known = (Rp.loadKnown() as Loose[]).filter((k) => k.probe === "motion" && String(k.trigger).startsWith("(gpu) "));
  const routes = R.PROBED_ROUTES.filter((r: Loose) => !ONLY || ONLY.includes(r.pattern));
  const rows: Loose[] = [];
  const failures: string[] = [];
  await setZoom(1);
  for (const route of routes) {
    for (const mode of MODES) {
      const actions = GPU_ACTIONS.filter((a) => a.route === route.pattern);
      // a route perf-gl doesn't measure still gets its scroll measured and reported, unmatched
      const list = actions.length ? actions : [{ pass: `${route.pattern} scroll`, route: route.pattern, run: GPU_ACTIONS[0]!.run }];
      for (const a of list) {
        await setContent(1400, 900);
        await prime(route, mode);
        await H.load(win, route);
        const m = await measureAction(a.run);
        const g = gpu[`${a.pass} · ${mode}`];
        if (!g) {
          rows.push({ route: route.pattern, mode, pass: a.pass, packaged: m, gpu: null, status: "unmatched" });
          continue;
        }
        const over = overBudget(m, g.budget);
        const gpuOver = new Set(overBudget(g, g.budget));
        const listed = known.some((k) => k.route === route.pattern && k.mode === mode && k.trigger === `(gpu) ${a.pass}`);
        const untolerated = over.filter((x) => !(listed && gpuOver.has(x)));
        const status = !over.length ? "within budget" : untolerated.length ? "over budget" : "over budget as the GPU row, listed";
        rows.push({ route: route.pattern, mode, pass: a.pass, packaged: m, gpu: { p95Ms: g.p95Ms, droppedPct: g.droppedPct, passesPerFrame: g.passesPerFrame, checkerboard: g.checkerboard, valid: g.valid, load: g.load }, budget: g.budget, over, status });
        if (untolerated.length) failures.push(`${a.pass} · ${mode}: ${untolerated.map((x) => `${x} ${m[x as keyof Measured]} (budget ${g.budget[x]})`).join(", ")}`);
      }
    }
  }
  await setContent(1400, 900);

  // the pixel trial: numbers only, since perf-gl has no pixel rows to compare them with
  const pixels: Loose[] = [];
  if (TRIAL) {
    const reportFile = path.join(resultsDir, "report.json");
    const report = fs.existsSync(reportFile) ? (JSON.parse(fs.readFileSync(reportFile, "utf8")) as { parts: Loose[] }) : { parts: [] };
    const P = await fromWeb("tests/visual/probes/pixels.ts");
    const X = await fromWeb("tests/visual/probes/exclusions.ts");
    for (const route of routes) {
      for (const mode of MODES) {
        const pix = report.parts.find((p) => p.project === "visual-pixels" && p.route === route.pattern && p.mode === mode);
        for (const b of (pix?.measures?.scores ?? []) as { key: string; score: number }[]) {
          await prime(route, mode);
          let mask: Loose = null;
          let sc: Loose = null;
          let trigger: Loose = null;
          const r = await H.runTrigger(win, route, { key: b.key }, {
            poll: rafRate < 50,
            before: async () => {
              mask = await P.idleMask(win, 1200, 0.25);
              const box = await win.locator("[data-vis-target]").boundingBox();
              trigger = box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
              sc = await P.startScreencast(win, { rate: 0.25 });
            },
          });
          const frames = sc ? await sc.stop() : [];
          const avatars = await P.maskSelector(win, X.AVATAR, X.AVATAR_MARGIN_PX);
          const exclude = [...(r.probes?.newPopups ?? []).map((p: Loose) => P.grow(p.rect, 56)), ...(trigger ? [P.grow(trigger, 8)] : []), ...avatars];
          const s = P.flickerScore(frames, { exclude, mask });
          pixels.push({ route: route.pattern, mode, key: b.key, packaged: Math.round(s.score * 1e5) / 1e3, browserSoftware: b.score, frames: s.frames, status: "unmatched (perf-gl has no pixel rows)" });
        }
      }
    }
  }

  const matched = rows.filter((r) => r.status !== "unmatched");
  const result = { at: new Date().toISOString(), d9, rafRate, gpuFile: GPU_FILE, pass: failures.length === 0, matched: matched.length, unmatched: rows.length - matched.length, failures, frames: rows, pixels };
  fs.mkdirSync(resultsDir, { recursive: true });
  fs.writeFileSync(path.join(resultsDir, "packaged-frames.json"), JSON.stringify(result, null, 1));
  test.info().annotations.push({ type: "CR31", description: `${matched.length} pairs matched to GPU rows (${matched.filter((r) => r.status === "within budget").length} within budget), ${rows.length - matched.length} unmatched${pixels.length ? `, ${pixels.length} pixel scores unmatched` : ""}` });
  expect(failures, "packaged frame numbers over perf-gl's budgets where the GPU row isn't").toEqual([]);
});
