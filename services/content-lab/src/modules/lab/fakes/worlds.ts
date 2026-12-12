import { embed } from "../gen/embed";
import { runRules } from "../gen/rules";
import { MEASURE_VERSION, type LabMeasure } from "../measure/compute";
import type { LabPlatform } from "../measure/types";
import { emptyWorld, type LabWorld, type WorldPost, type WorldSource } from "../view/world";

/**
 * Fixture worlds (M03 §6.12, ported from GladOS LAB_FIXTURE_SCENARIO):
 * full, thin, fresh, quiet, blocked, running, degraded. Deterministic: the
 * same scenario always builds the same world. They feed the fork's own view
 * tests and, through scripts/gen-fixtures.ts, the Go fake's fixtures, so the
 * fake serves exactly what the fork's builders produce.
 */
export const SCENARIOS = ["full", "thin", "fresh", "quiet", "blocked", "running", "degraded"] as const;
export type Scenario = (typeof SCENARIOS)[number];
export const FIXTURE_AS_OF = "2026-11-20T12:00:00.000Z";

const H = 3_600_000;
const D = 24 * H;
const asOfMs = Date.parse(FIXTURE_AS_OF);
const iso = (ms: number) => new Date(ms).toISOString();
// Fixture ids are uuids (Go validates path ids): kind code, then the number.
const KIND: Record<string, string> = { src_: "001", post_: "002", idea_: "003", pred_: "004", script_: "005", test_: "006", evt_: "007", fc_: "008", run_: "009" };
export const fid = (p: string, i: number) => `00000000-0000-4000-8${KIND[p] ?? "fff"}-${String(i).padStart(12, "0")}`;
const id = fid;
/** Named fixture ids the tests and the Go fake refer to. */
export const FIXTURE_IDS = {
  gemini4: fid("evt_", 1), skills: fid("evt_", 2), sora2: fid("evt_", 3), tinyagent: fid("evt_", 4),
  script: fid("script_", 1), test: fid("test_", 1), runningRun: fid("run_", 1), predSh: fid("pred_", 99),
};

function src(i: number, platform: LabPlatform, handle: string, kind: WorldSource["kind"], followers: number): WorldSource {
  return { id: id("src_", i), platform, handle, kind, paused: false, label: null, followers: [{ capturedAt: iso(asOfMs - 120 * D), followers }] };
}

function post(n: number, s: WorldSource, daysAgo: number, views: number, caption: string, format: string | null, hook: string): WorldPost {
  const posted = asOfMs - daysAgo * D;
  const reads = [6, 24, 72, 168, 336].filter((a) => posted + a * H <= asOfMs).map((a) => ({ capturedAt: iso(posted + a * H), views: Math.round(views * Math.min(1, 0.35 + a / 240)), likes: Math.round(views * 0.04), comments: Math.round(views * 0.004), shares: Math.round(views * 0.002), saves: s.platform === "tiktok" ? Math.round(views * 0.006) : null }));
  return {
    id: id("post_", n), sourceId: s.id, platform: s.platform, contentType: s.platform === "instagram" ? "reel" : s.platform === "youtube" ? "short" : null, postedAt: iso(posted),
    caption, thumbUrl: null, postUrl: `https://example.invalid/${s.platform}/${s.handle}/${n}`, owned: s.kind === "owned", exoReason: null, exoNote: null, reads,
    analysis: format ? { format, hookForm: hook, topics: [format.toLowerCase(), ...TOPICS.filter((t) => caption.includes(t))], beats: [0.1, 0.25, 0.5, 0.15], wpm: 160 + (n % 5) * 8, durationS: 30 + (n % 7) * 5, features: { hook_form: hook, has_number: n % 2 ? "yes" : "no" } } : null,
  };
}

function measure(p: WorldPost, ratio: number | null, n: number, o: Partial<LabMeasure> = {}): LabMeasure {
  return {
    postId: p.id, measureVersion: MEASURE_VERSION, judgeAgeH: ratio === null ? null : 24, ratio, ratioLo: ratio === null ? null : ratio * 0.76, ratioHi: ratio === null ? null : ratio * 1.31,
    robustZ: ratio === null ? null : Math.log10(ratio) / 0.17, confidence: n >= 30 ? "high" : n >= 5 ? "ok" : "low", baselineSource: ratio === null ? null : "matched", baselineN: n,
    volatility: 0.17, volatilityClass: "normal", maxOverMedian: 4.1, nicheRatio: null, nicheN: 0, dualHigh: false, isBreakout: false,
    depth: (p.reads[p.reads.length - 1]?.likes ?? 0) / Math.max(1, p.reads[p.reads.length - 1]?.views ?? 1), sharesPerView: null, savesPerView: null,
    trajectoryClass: null, exoAuto: false, quadrant: null, basis: "views", ages: {}, computedAt: FIXTURE_AS_OF, ...o,
  };
}

const FORMATS = ["AI tool tutorials", "News recap", "Screen recording"];
const HOOKS = ["results_first", "contrarian", "question", "story", "demo"];
const TOPICS = ["agents", "video models", "coding tools", "automation"];

function rich(opts: { tracked: number; postsPer: number; breakoutsNow: number; breakoutsPrev: number; nicheN: number; events: boolean }): LabWorld {
  const w = emptyWorld(FIXTURE_AS_OF, { apify: true, gemini: true, stt: true });
  w.syncedAt = iso(asOfMs - 2 * H);
  w.checklist.firstRunConfirmed = true;
  // The free sources read an hour ago; LAB_CONTACT_URL and RSSHUB_URL unset (Wikipedia and the RSSHub pages say Not set up).
  w.radar.status = Object.fromEntries(["hn", "hf", "github", "vendor"].map((k) => [k, { okAt: iso(asOfMs - H), error: null, items: 20 }]));
  const meIg = src(1, "instagram", "brodyautomates", "owned", 120_000);
  const meTt = src(2, "tiktok", "brodyautomates", "owned", 80_000);
  w.sources.push(meIg, meTt);
  const plats: LabPlatform[] = ["instagram", "tiktok", "youtube"];
  for (let i = 0; i < opts.tracked; i++) w.sources.push(src(10 + i, plats[i % 3], `creator${i + 1}`, "tracked", 20_000 + i * 7_000));
  const measures: LabMeasure[] = [];
  let n = 1;
  // Owned: this period [0.6, 0.9, 1.1, 1.4, 1.4, 1.8, 2.3] (Hero A 1.4x), previous median 1.19 (+18%).
  [0.6, 0.9, 1.1, 1.4, 1.4, 1.8, 2.3].forEach((r, i) => {
    const p = post(n++, i % 2 ? meTt : meIg, 2 + i * 4, 30_000 * r, `My post ${i + 1}: an agent that ${["books calls", "edits video", "writes emails", "files invoices", "scrapes leads", "answers DMs", "plans posts"][i]}`, FORMATS[i % 3], HOOKS[i % 5]);
    w.posts.push(p);
    measures.push(measure(p, r, 12));
  });
  [0.8, 1.0, 1.19, 1.3, 1.5].forEach((r, i) => {
    const p = post(n++, meIg, 32 + i * 5, 30_000 * r, `Earlier post ${i + 1}`, FORMATS[i % 3], HOOKS[i % 5]);
    w.posts.push(p);
    measures.push(measure(p, r, 12));
  });
  // Older owned posts that the frozen predictions grade against (6 of 9 above).
  const predicted: WorldPost[] = [];
  [2.0, 2.2, 1.8, 2.5, 1.6, 2.9, 1.0, 0.9, 4.0].forEach((r, i) => {
    const p = post(n++, meIg, 70 + i * 3, 30_000 * r, `Predicted post ${i + 1}`, FORMATS[0], HOOKS[0]);
    w.posts.push(p);
    predicted.push(p);
    measures.push(measure(p, r, 12));
  });
  // Tracked: breakouts in the last 7 days and the 7 before.
  const trackedSources = w.sources.filter((s) => s.kind === "tracked");
  let bNow = opts.breakoutsNow;
  let bPrev = opts.breakoutsPrev;
  trackedSources.forEach((s, si) => {
    for (let k = 0; k < opts.postsPer; k++) {
      const daysAgo = 1 + ((k * 3 + si) % 28);
      const fmt = FORMATS[(si + k) % 3];
      let ratio = 0.5 + ((si * 7 + k * 3) % 10) / 8;
      let isBreakout = false;
      if (daysAgo <= 7 && bNow > 0 && k % 2 === 0) {
        ratio = 3.2 + (bNow % 4);
        isBreakout = true;
        bNow--;
      } else if (daysAgo > 7 && daysAgo <= 14 && bPrev > 0 && k % 2 === 1) {
        ratio = 3.1 + (bPrev % 3);
        isBreakout = true;
        bPrev--;
      } else if (k % 5 === 0 && fmt === FORMATS[0]) {
        ratio = 3.4;
        isBreakout = true;
      }
      const p = post(n++, s, daysAgo, 40_000 * ratio, `${s.handle}: ${TOPICS[(si + k) % 4]} ${["first look", "how to", "vs", "I spent 10 hours"][k % 4]} ${k}`, fmt, HOOKS[(si + k) % 5]);
      w.posts.push(p);
      const nicheRatio = opts.nicheN >= 20 ? ratio * 0.95 : null;
      measures.push(measure(p, ratio, 10 + (k % 20), { isBreakout, nicheN: opts.nicheN, nicheRatio, dualHigh: nicheRatio !== null && ratio >= 3 && nicheRatio >= 3, quadrant: ratio >= 1.2 ? (k % 3 ? "ideal" : "clickbait") : k % 2 ? "loyal" : "dud" }));
    }
  });
  w.measures = measures;
  // Post embeddings for the tracked posts (local-hash-v1 over the analysed topics): the creator network's topic links.
  for (const p of w.posts) if (!p.owned && p.analysis) w.postVectors[p.id] = embed(p.analysis.topics.join(" "));
  w.topics = Array.from({ length: 12 }, (_, wk) => TOPICS.map((t, ti) => ({ week: iso(asOfMs - (11 - wk) * 7 * D).slice(0, 10), topic: t, count: 3 + ((wk * (ti + 1)) % 7) + (ti === 1 ? wk : 0) }))).flat();
  if (opts.events) {
    w.events.push(
      { id: FIXTURE_IDS.gemini4, name: "Gemini 4", klass: "spike", novelty: "new_flagship", opensAt: iso(asOfMs - 30 * H), firstSeenAt: iso(asOfMs - 34 * H), activeTracked: trackedSources.length, coveredCreators: 2, dismissed: false, status: "confirmed" },
      { id: FIXTURE_IDS.skills, name: "Claude Code skills", klass: "adopted", novelty: "new_surface", opensAt: iso(asOfMs - 200 * H), firstSeenAt: iso(asOfMs - 210 * H), activeTracked: trackedSources.length, coveredCreators: 3, dismissed: false, status: "confirmed" },
      { id: FIXTURE_IDS.sora2, name: "Sora 2", klass: "spike", novelty: "new_flagship", opensAt: iso(asOfMs - 400 * H), firstSeenAt: iso(asOfMs - 410 * H), activeTracked: trackedSources.length, coveredCreators: 8, dismissed: false, status: "confirmed" },
      { id: FIXTURE_IDS.tinyagent, name: "tinyagent", klass: "unknown", novelty: "ecosystem", opensAt: iso(asOfMs - 10 * H), firstSeenAt: iso(asOfMs - 10 * H), activeTracked: trackedSources.length, coveredCreators: 0, dismissed: false, status: "candidate" },
    );
    for (const [eid, sources, ago] of [[FIXTURE_IDS.gemini4, ["hn", "vendor", "x", "github", "hf"], 34], [FIXTURE_IDS.skills, ["vendor", "hn", "x"], 210], [FIXTURE_IDS.sora2, ["vendor", "x", "tiktok"], 410], [FIXTURE_IDS.tinyagent, ["github"], 10]] as const) {
      sources.forEach((s, i) => {
        for (let k = 0; k <= i; k++) w.pings.push({ eventId: eid, source: s, at: iso(asOfMs - (ago - k * 6) * H) });
      });
    }
    const tp = w.posts.filter((p) => !p.owned);
    w.coverage.push(
      { eventId: FIXTURE_IDS.gemini4, postId: tp[0].id, angle: "first_look", isBreakout: true, isOwned: false, confidence: "high", confirmed: true },
      { eventId: FIXTURE_IDS.gemini4, postId: tp[2].id, angle: "first_look", isBreakout: true, isOwned: false, confidence: "high", confirmed: false },
      { eventId: FIXTURE_IDS.gemini4, postId: tp[4].id, angle: "how_to", isBreakout: true, isOwned: false, confidence: "high", confirmed: false },
      { eventId: FIXTURE_IDS.skills, postId: tp[6].id, angle: "how_to", isBreakout: true, isOwned: false, confidence: "high", confirmed: true },
    );
    w.brief = { day: FIXTURE_AS_OF.slice(0, 10), lines: ["Gemini 4 opened a window 30 hours ago; 2 tracked creators covered it, first looks broke out.", "Your last post ran at 0.6x your normal, inside your usual swing.", "3 ideas are grounded and waiting for a script."] };
  }
  const tp = w.posts.filter((p) => !p.owned && measures.find((m) => m.postId === p.id)?.isBreakout).map((p) => p.id);
  const idea = (i: number, title: string, angle: string, eventId: string | null, state: "open" | "used" | "dismissed", hookForm: string) => ({
    id: id("idea_", i), title, angle, eventId, hookForm, trigger: "curiosity", state, grounding: tp.slice(i, i + 2), tension: { belief: "You need a team to ship this", reframe: "One agent does the first draft in minutes" },
    hookRecs: ["Lead with the number", "Show the result in the first second"], variants: [`${title}, the 60 second version`], notes: null, createdAt: iso(asOfMs - i * 5 * H), vector: embed(`${title}. ${angle}.`), studioIdeaId: null as string | null,
  });
  if (tp.length >= 2) {
    w.ideas.push(
      idea(1, "Gemini 4 vs Claude for real client work", "comparison", opts.events ? FIXTURE_IDS.gemini4 : null, "open", "contrarian"),
      idea(2, "How to set up Claude Code skills in 5 minutes", "how_to", opts.events ? FIXTURE_IDS.skills : null, "open", "demo"),
      idea(3, "I let an agent run my inbox for a week", "hours_spent", null, "open", "story"),
      idea(4, "The automation that saved me 10 hours", "money", null, "open", "results_first"),
      idea(5, "Five agents I use every day", "real_examples", null, "open", "question"),
      idea(6, "Sora 2 first look", "first_look", opts.events ? FIXTURE_IDS.sora2 : null, "dismissed", "results_first"),
      idea(7, "My editing agent, start to finish", "how_to", null, "used", "demo"),
    );
    const sections = [
      { type: "hook", spoken: "I set up Claude Code skills in 5 minutes and it now edits my videos", startPct: 0, endPct: 10 },
      { type: "setup", spoken: "Here is the folder with three skill files", startPct: 10, endPct: 35 },
      { type: "demo", spoken: "Watch it read the skill and cut the silence from the clip", startPct: 35, endPct: 72 },
      { type: "payoff", spoken: "The trick is one skill per job, so it never guesses", startPct: 72, endPct: 92 },
      { type: "cta", spoken: "Comment skills and I will send the folder", startPct: 92, endPct: 100 },
    ];
    const body = { platform: "instagram", sections: sections as never, loops: [{ id: "L1", question: "How?", answer: "the skill cut silence", opens: 0, closes: 2 }], withheld: "one skill per job", peakSection: 3, endType: "payoff" as const, cta: "Comment skills." };
    w.scripts.push({ id: FIXTURE_IDS.script, ideaId: id("idea_", 2), platform: "instagram", durationS: 45, currentVersion: 2, versions: [1, 2].map((v) => ({ version: v, sections, rules: runRules(body), model: "claude-sonnet-5-5", createdBy: v === 1 ? "agent" : "user", createdAt: iso(asOfMs - (3 - v) * H) })), judge: [{ variant: "Hook A", lean: 0.75, comparisons: 4 }, { variant: "Hook B", lean: 0.25, comparisons: 4 }] });
  }
  predicted.forEach((p, i) => w.predictions.push({ id: id("pred_", i + 1), predictor: "brody", subjectKind: "post", subjectId: p.id, band: "above", score: 2, frozenAt: iso(Date.parse(p.postedAt) - 2 * H), voided: false, postId: p.id }));
  w.predictions.push({ id: FIXTURE_IDS.predSh, predictor: "sh_24h", subjectKind: "post", subjectId: predicted[0].id, band: "above", score: 1.8, frozenAt: iso(Date.parse(predicted[0].postedAt) + 24 * H - D), voided: false, postId: predicted[0].id });
  w.evals.push({ predictor: "brody", n: 9, lo: -0.1, hi: 0.4, value: 0.67 }, { predictor: "sh_24h", n: 7, lo: null, hi: null, value: null });
  w.tests.push({ id: FIXTURE_IDS.test, hypothesis: "Numbers in the hook lift reels", arms: [{ label: "Number", posts: [predicted[0].id] }, { label: "No number", posts: [predicted[6].id] }], state: "closed", verdict: "Inconclusive" });
  w.forecasts.push({ id: fid("fc_", 1), kind: "run_cost", label: "Last sync run", said: 0.18, actual: 0.14 }, { id: fid("fc_", 2), kind: "month_cost", label: "This month", said: 42, actual: 31.5 });
  w.schedule = [
    { job: "sync", label: "Daily sync of your posts and tracked creators", cron: "0 5 * * *", money: true, enabled: true, line: "apify.sync" },
    { job: "snapshots", label: "Fixed-age reads of your posts", cron: "*/30 * * * *", money: true, enabled: true, line: "apify.snapshots" },
    { job: "lab-measure", label: "Measures recompute", cron: "*/30 * * * *", money: false, enabled: true, line: null },
    { job: "daily-report", label: "Daily brief", cron: "0 6 * * *", money: false, enabled: true, line: null },
    { job: "lab-radar", label: "Radar free sources", cron: "5 * * * *", money: false, enabled: true, line: null },
    { job: "lab-ledger", label: "Ledger grading", cron: "30 3 * * *", money: false, enabled: true, line: null },
  ];
  return w;
}

export function fixtureWorld(s: Scenario): LabWorld {
  switch (s) {
    case "full":
      return rich({ tracked: 12, postsPer: 6, breakoutsNow: 8, breakoutsPrev: 5, nicheN: 40, events: true });
    case "running": {
      const w = rich({ tracked: 12, postsPer: 6, breakoutsNow: 8, breakoutsPrev: 5, nicheN: 40, events: true });
      w.activeRun = { id: FIXTURE_IDS.runningRun, state: "running" };
      return w;
    }
    case "degraded": {
      const w = rich({ tracked: 12, postsPer: 6, breakoutsNow: 8, breakoutsPrev: 5, nicheN: 40, events: true });
      w.configured.gemini = false;
      w.degraded = { provider: "Gemini", message: "Gemini API error: 401, the key was refused.", setup: "/connections#contentlab" };
      return w;
    }
    case "quiet": {
      const w = rich({ tracked: 5, postsPer: 4, breakoutsNow: 0, breakoutsPrev: 0, nicheN: 12, events: false });
      w.ideas = [];
      w.scripts = [];
      w.brief = null;
      return w;
    }
    case "thin": {
      const w = emptyWorld(FIXTURE_AS_OF, { apify: true, gemini: true, stt: false });
      w.syncedAt = iso(asOfMs - 5 * H);
      const me = src(1, "instagram", "brodyautomates", "owned", 4_000);
      const t1 = src(10, "instagram", "creator1", "tracked", 9_000);
      const t2 = src(11, "tiktok", "creator2", "tracked", 11_000);
      w.sources.push(me, t1, t2);
      const ms: LabMeasure[] = [];
      [1.3, 0.8, 2.0].forEach((r, i) => {
        const p = post(i + 1, me, 3 + i * 6, 2_000 * r, `My post ${i + 1}`, FORMATS[0], HOOKS[0]);
        w.posts.push(p);
        ms.push(measure(p, r, 3));
      });
      for (let k = 0; k < 6; k++) {
        const p = post(10 + k, k % 2 ? t2 : t1, 2 + k * 3, 5_000 * (k === 1 ? 4 : 1), `creator post ${k}`, FORMATS[0], HOOKS[k % 5]);
        w.posts.push(p);
        ms.push(measure(p, k === 1 ? 3.6 : 1, k < 2 ? 6 : 4, { isBreakout: k === 1 || k === 3 || k === 5, nicheN: 6 }));
      }
      w.measures = ms;
      return w;
    }
    case "fresh": {
      const w = emptyWorld(FIXTURE_AS_OF, { apify: true, gemini: true, stt: false });
      return w;
    }
    case "blocked": {
      const w = emptyWorld(FIXTURE_AS_OF, { apify: false, gemini: false, stt: false });
      return w;
    }
  }
}
