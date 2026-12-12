import { cosine, spreadPct } from "../gen/embed";
import { ANGLE_LABEL, recommendAngle } from "../radar/angles";
import { closesInText } from "../radar/windows";
import { leadTimes, medianOf, type LeadEvent, type RadarFamily } from "../radar/rules";
import { sourceStates } from "../radar/sources";
import { cintelTide } from "../radar/tide";
import { calibrationSentence, hiddenPredictorLine, LEDGER_CHANCE_N, LEDGER_MIN_N, ledgerText, PREDICTOR_LABEL, verdictOf } from "../ledger/display";
import { familyProfile, gateEta, type ProfilePost } from "../playbook/profile";
import { median } from "../measure/stats";
import type { LabMeasure } from "../measure/compute";
import { LAB_COPY } from "./copy";
import { heroGraphs } from "./hero-graphs";
import { contextOf, creatorOf, DAYS_MS, frameOf, measuresOf, medianOrNull, postCard, windowOf, withinDays } from "./common";
import { count, intText, num, pctText, ratioText, signedInt, usdText } from "./format";
import type {
  BreakoutsPageView, IdeaDetail, IdeasPageView, LedgerPageView, PageName, PlaybookPageView, RadarPageView, TodayPageView,
} from "./types";
import type { LabWorld, WorldIdea } from "./world";

export type PageFilters = Record<string, string | undefined>;
type Ctx = { w: LabWorld; m: Map<string, LabMeasure>; sample: boolean; studioOff: boolean };

const toneOf = (d: number | null) => (d === null ? null : d > 0.02 ? "up" : d < -0.02 ? "down" : "flat") as "up" | "down" | "flat" | null;
const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function baseOf(c: Ctx) {
  return { frame: frameOf(c.w, c.m), sample: c.sample, as_of: c.w.asOf };
}

export function checklistOf(w: LabWorld) {
  return [
    { id: "apify", label: "Add an Apify key", done: w.configured.apify, href: "/connections#apify" },
    { id: "owned", label: "Add your own accounts", done: w.sources.some((s) => s.kind === "owned"), href: "?setup=sources" },
    { id: "tracked", label: "Track 5 creators in your niche", done: w.sources.filter((s) => s.kind === "tracked").length >= 5, href: "?setup=sources" },
    { id: "first_run", label: "Run the first sync", done: w.checklist.firstRunConfirmed, href: null },
    { id: "gemini", label: "Analysis key (Gemini) on the service", done: w.configured.gemini, href: "/connections#contentlab" },
  ];
}

// ---- Today ----
function today(c: Ctx, f: PageFilters): TodayPageView {
  const { w, m } = c;
  const period = [7, 30, 90].includes(Number(f.period)) ? Number(f.period) : 30;
  const platforms = [...new Set(w.posts.filter((p) => p.owned).map((p) => p.platform))].sort();
  const platform = f.platform && platforms.includes(f.platform as never) ? f.platform : null;
  const owned = w.posts.filter((p) => p.owned && (!platform || p.platform === platform));
  const ratiosIn = (offset: number) => owned.filter((p) => withinDays(p.postedAt, w.asOf, period, offset)).map((p) => m.get(p.id)).filter((x) => x && x.ratio !== null).map((x) => x!.ratio as number);
  const cur = ratiosIn(0);
  const prev = ratiosIn(period);
  const curMed = medianOrNull(cur);
  const prevMed = medianOrNull(prev);
  const deltaV = w.ageMatched && cur.length >= 5 && prev.length >= 5 && curMed !== null && prevMed ? curMed / prevMed - 1 : null;
  const asOfMs = Date.parse(w.asOf);
  const dots30 = (offset: number) => Array.from({ length: 30 }, (_, i) => {
    const d = dayKey(asOfMs - (offset + 29 - i) * DAYS_MS);
    const rs = owned.filter((p) => p.postedAt.slice(0, 10) === d).map((p) => m.get(p.id)?.ratio).filter((x): x is number => x != null);
    return { day: d, value: rs.length ? median(rs) : null, lit: rs.length > 0 };
  });
  const dots = dots30(0);
  const dotsPrev = dots30(30);
  const tracked = w.posts.filter((p) => !p.owned && (!platform || p.platform === platform));
  const brkIn = (offset: number) => tracked.filter((p) => withinDays(p.postedAt, w.asOf, 7, offset) && m.get(p.id)?.isBreakout).length;
  const trackedN = tracked.filter((p) => withinDays(p.postedAt, w.asOf, 7)).length;
  const dots7 = (offset: number) => Array.from({ length: 7 }, (_, i) => {
    const d = dayKey(asOfMs - (offset + 6 - i) * DAYS_MS);
    const n = tracked.filter((p) => p.postedAt.slice(0, 10) === d && m.get(p.id)?.isBreakout).length;
    return { day: d, value: n, lit: n > 0 };
  });
  const lit = (ds: { lit: boolean }[]) => ds.filter((d) => d.lit).length;
  const cloud = (id: "prev" | "cur", ds: { lit: boolean }[], what: string, when: string) => ({ id, label: `${when}: ${intText(lit(ds))} of ${intText(ds.length)} days ${what}`, total: ds.length, lit: lit(ds) });
  const bNow = brkIn(0);
  const bPrev = brkIn(7);
  const openEvents = w.events.filter((e) => !e.dismissed && e.status === "confirmed").map((e) => ({ e, win: windowOf(e, w.asOf) })).filter((x) => x.win.state !== "closed").sort((a, b) => (a.win.state === b.win.state ? b.win.progress - a.win.progress : a.win.state === "closing" ? -1 : 1));
  const urgent = openEvents[0];
  const taken = (eid: string) => [...new Set(w.coverage.filter((cv) => cv.eventId === eid && !cv.isOwned && (cv.confidence === "high" || cv.confirmed)).map((cv) => cv.angle))];
  const rec = urgent ? recommendAngle({ taken: taken(urgent.e.id), windowState: urgent.win.state }) : null;
  const analysed = w.posts.filter((p) => p.analysis).length;
  const measured = [...m.values()].filter((x) => x.ratio !== null).length;
  const judged = [...m.values()].filter((x) => x.ratio !== null && x.confidence !== "low").length;
  const steps = [
    { key: "sources", label: "Sources", v: w.sources.length },
    { key: "read", label: "Posts read", v: w.posts.length },
    { key: "analysed", label: "Analysed", v: analysed },
    { key: "measured", label: "Measured", v: measured },
    { key: "judged", label: "Judged", v: judged },
  ];
  const graded = gradedPredictions(w);
  const pairwise = w.evals.find((e) => e.predictor === "brody");
  const checklist = w.checklist.firstRunConfirmed ? null : checklistOf(w);
  const brkCited = tracked
    .filter((p) => withinDays(p.postedAt, w.asOf, 7) && m.get(p.id)?.isBreakout)
    .sort((a, b) => (m.get(b.id)?.ratio ?? 0) - (m.get(a.id)?.ratio ?? 0) || (a.id < b.id ? -1 : 1))
    .slice(0, 3)
    .map((p) => ({ post_id: p.id, caption: p.caption.slice(0, 140), ratio_text: ratioText(m.get(p.id)!.ratio as number), creator: creatorOf(w, p) }));
  const studioOf = (i: WorldIdea) => (c.studioOff ? { state: "studio_off" as const, studio_idea_id: null, text: LAB_COPY.studioOff } : i.studioIdeaId ? { state: "sent" as const, studio_idea_id: i.studioIdeaId, text: "Sent to Studio" } : { state: "not_sent" as const, studio_idea_id: null, text: "Not sent" });
  const label = `Your posts vs your normal${w.ageMatched ? "" : ` ${LAB_COPY.notAgeMatched}`}`;
  const next = openIdeas(w).slice(0, 5);
  const heroA = num(curMed, cur.length, ratioText);
  const ctx = contextOf("/lab", [...tracked.filter((p) => m.get(p.id)?.isBreakout).slice(0, 5).map((p) => p.id), ...(urgent ? [urgent.e.id] : [])], [
    `Today, ${period} days${platform ? `, ${platform}` : ""}.`,
    `${label}: ${heroA.text}.`,
    `Breakouts in your niche (7 days): ${trackedN >= 5 ? intText(bNow) : LAB_COPY.notEnough}.`,
    urgent ? `Most urgent window: ${urgent.e.name} (${urgent.win.state}).` : null,
  ]);
  return {
    page: "today",
    ...baseOf(c),
    context: ctx,
    period,
    platform,
    platforms,
    platform_label: platform ?? "All platforms",
    hero_a: {
      label,
      value: heroA,
      delta: deltaV === null || heroA.value === null ? null : { value: deltaV, n: prev.length, text: pctText(deltaV, true) },
      tone: heroA.value === null ? null : toneOf(deltaV),
      age_matched: w.ageMatched,
      dots,
      dots_prev: dotsPrev,
      clouds: [cloud("prev", dotsPrev, "with a post", "The 30 days before"), cloud("cur", dots, "with a post", "The last 30 days")],
    },
    hero_b: {
      label: "Breakouts in your niche",
      value: num(bNow, trackedN, intText),
      delta: trackedN >= 5 ? { value: bNow - bPrev, n: trackedN, text: signedInt(bNow - bPrev) } : null,
      tone: trackedN >= 5 ? (bNow > bPrev ? "up" : bNow < bPrev ? "down" : "flat") : null,
      sub: `of ${intText(trackedN)} tracked posts`,
      dots: dots7(0),
      dots_prev: dots7(7),
      clouds: [cloud("prev", dots7(7), "with a breakout", "The week before"), cloud("cur", dots7(0), "with a breakout", "This week")],
    },
    hero_graphs: heroGraphs(w, { m, sample: c.sample, window: urgent && rec ? { e: urgent.e, angleCopy: rec.copy } : null }),
    brief: w.brief ? { ...w.brief, cited: brkCited } : null,
    window: urgent && rec ? { event_id: urgent.e.id, name: urgent.e.name, state: urgent.win.state, closes_in: closesInText(urgent.win, w.asOf), progress: urgent.win.progress, angle: rec.angle, angle_label: ANGLE_LABEL[rec.angle], angle_copy: rec.copy } : null,
    your_posts: [...owned].sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt)).slice(0, 8).map((p) => postCard(w, p, m.get(p.id))),
    your_posts_total: owned.length,
    launches: openEvents.slice(0, 8).map(({ e, win }) => ({ event_id: e.id, name: e.name, class: e.klass, class_label: CLASS_LABEL[e.klass] ?? e.klass, state: win.state, closes_in: closesInText(win, w.asOf), progress: win.progress, opens_at: win.opensAt, closes_at: win.closesAt })),
    next_to_make: next.map((i) => ({ idea_id: i.id, title: i.title, window_text: windowText(w, i), grounded: `grounded in ${i.grounding.length}`, script_id: w.scripts.find((x) => x.ideaId === i.id)?.id ?? null, studio: studioOf(i) })),
    pipeline: steps.map((s, i) => ({ key: s.key, label: s.label, count: count(s.v), conversion: i > 1 && steps[i - 1].v > 0 ? pctText(s.v / steps[i - 1].v) : null })),
    ledger_line: LAB_COPY.ledgerLine(graded.length, pairwise?.value != null ? pctText(pairwise.value) : "", pairwise?.n ?? 0),
    ledger: {
      predictions: count(graded.length),
      pairwise: num(pairwise?.value ?? null, pairwise?.n ?? 0, (v) => pctText(v)),
      note: (pairwise?.n ?? 0) < 20 ? LAB_COPY.chanceUntil20 : null,
    },
    checklist,
    setup_bar: checklist ? { done: checklist.filter((x) => x.done).length, total: checklist.length, text: `Setup: ${checklist.filter((x) => x.done).length} of ${checklist.length} done` } : null,
  };
}

const CLASS_LABEL: Record<string, string> = { spike: "Spike", adopted: "Adopted", unknown: "Not classed" };

function gradedPredictions(w: LabWorld) {
  return w.predictions.filter((p) => !p.voided && p.postId && withinDays(p.frozenAt, w.asOf, 30));
}

function openIdeas(w: LabWorld) {
  return w.ideas.filter((i) => i.state === "open").sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

function windowText(w: LabWorld, i: WorldIdea): string | null {
  if (!i.eventId) return null;
  const e = w.events.find((x) => x.id === i.eventId);
  if (!e) return null;
  const win = windowOf(e, w.asOf);
  return win.state === "closed" ? "window closed" : `window ${win.state}, closes in ${closesInText(win, w.asOf)}`;
}

// ---- Radar ----
const PING_SOURCES = ["hn", "hf", "github", "vendor", "x", "producthunt", "tiktok"];
const FAMILY_LABEL: Record<string, string> = { hn: "HN", hf: "Hugging Face", github: "GitHub", vendor: "Vendor", x: "X", producthunt: "Product Hunt", tiktok: "TikTok" };
const H_MS = 3_600_000;

/** Lead time per (class, family) on events a tracked creator broke out on (§3.5, GladOS 05 §13); n under 5 says not enough yet. */
function leadTimeRows(w: LabWorld, m: Map<string, LabMeasure>): RadarPageView["lead_time"] {
  const evs: LeadEvent[] = w.events
    .filter((e) => e.status === "confirmed")
    .map((e) => {
      const cov = w.coverage.filter((c) => c.eventId === e.id && !c.isOwned && c.confidence === "high");
      const posts = cov.map((c) => w.posts.find((p) => p.id === c.postId)).filter((p): p is NonNullable<typeof p> => Boolean(p));
      const broke = cov.some((c) => c.isBreakout || m.get(c.postId)?.isBreakout);
      const firstByFamily: LeadEvent["firstByFamily"] = {};
      for (const p of w.pings.filter((x) => x.eventId === e.id)) {
        const f = p.source as RadarFamily;
        if (!firstByFamily[f] || p.at < firstByFamily[f]!) firstByFamily[f] = p.at;
      }
      return { klass: e.klass, firstByFamily, firstCreatorAt: broke && posts.length ? posts.map((p) => p.postedAt).sort()[0] : null };
    });
  return leadTimes(evs).map((r) => {
    const n = r.leads.length;
    const enough = n >= 5;
    const med = medianOf(r.leads);
    const lead = Math.abs(med) >= 48 ? `${Math.round(Math.abs(med) / 24)} days` : `${Math.round(Math.abs(med))} hours`;
    return {
      class: r.class,
      source: FAMILY_LABEL[r.family] ?? r.family,
      median_lead: enough ? (med >= 0 ? `${lead} ahead` : `${lead} behind`) : LAB_COPY.notEnough,
      n,
      share_leading: enough ? pctText(r.leads.filter((x) => x > 0).length / n) : LAB_COPY.notEnough,
    };
  });
}

function radar(c: Ctx, f: PageFilters): RadarPageView {
  const { w } = c;
  const classes = (f.class ?? "").split(",").filter(Boolean);
  const states = (f.state ?? "").split(",").filter(Boolean);
  const familiesOf = (id: string) => new Set(w.pings.filter((p) => p.eventId === id).map((p) => p.source));
  const lanes = w.events
    .filter((e) => !e.dismissed && e.status === "confirmed")
    .map((e) => ({ e, win: windowOf(e, w.asOf), sources: familiesOf(e.id) }))
    .filter((x) => (classes.length === 0 || classes.includes(x.e.klass === "unknown" ? "unknown" : x.e.klass)) && (states.length === 0 || states.includes(x.win.state)))
    .map(({ e, win, sources }) => ({ event_id: e.id, name: e.name, class: e.klass, novelty: e.novelty, state: win.state, progress: win.progress, opens_at: win.opensAt, closing_at: win.closingAt, closes_at: win.closesAt, reason: win.reason, sources: sources.size, closes_in: win.state === "closed" ? "closed" : closesInText(win, w.asOf) }));
  // Open windows over every confirmed event, whatever the filters: the count and the 3 closing soonest.
  const openNow = w.events
    .filter((e) => !e.dismissed && e.status === "confirmed")
    .map((e) => ({ e, win: windowOf(e, w.asOf) }))
    .filter((x) => x.win.state !== "closed")
    .sort((a, b) => Date.parse(a.win.closesAt) - Date.parse(b.win.closesAt) || (a.e.id < b.e.id ? -1 : 1));
  // Watching: candidates, seen so far on one source family.
  const watching = w.events
    .filter((e) => !e.dismissed && e.status === "candidate")
    .map((e) => ({ event_id: e.id, name: e.name, source: FAMILY_LABEL[[...familiesOf(e.id)][0] ?? ""] ?? [...familiesOf(e.id)][0] ?? "one source" }));
  const selected = f.event && lanes.some((l) => l.event_id === f.event) ? f.event : (lanes[0]?.event_id ?? null);
  const asOfMs = Date.parse(w.asOf);
  const days = Array.from({ length: 14 }, (_, i) => dayKey(asOfMs - (13 - i) * DAYS_MS));
  const pings = selected
    ? { sources: PING_SOURCES, days, cells: PING_SOURCES.map((s) => days.map((d) => w.pings.filter((p) => p.eventId === selected && p.source === s && p.at.slice(0, 10) === d).length)) }
    : null;
  // The tide and rising topics are CINTEL's trend detection over analysed posts (scoring).
  const tide = cintelTide(w.posts.filter((p) => p.analysis && p.analysis.topics.length).map((p) => ({ id: p.id, platform: p.platform, postedAt: p.postedAt, topics: p.analysis!.topics })), w.asOf);
  const rank = { rising: 0, peaking: 1, declining: 2 } as const;
  const rising = tide.series
    .map((s) => {
      const last = s.values.slice(-4).reduce((a, b) => a + b, 0);
      const before = s.values.slice(-8, -4).reduce((a, b) => a + b, 0);
      const n = s.values.reduce((a, b) => a + b, 0);
      return { topic: s.topic, trend: tide.velocity[s.topic] ?? "declining", velocity: num(last / 4, n, (v) => `${v.toFixed(1)} a week`), delta: num(before > 0 ? last / before - 1 : null, n, (v) => pctText(v, true)), spark: s.values.slice(-8) };
    })
    .sort((a, b) => rank[a.trend] - rank[b.trend] || (b.delta.value ?? -Infinity) - (a.delta.value ?? -Infinity))
    .slice(0, 8);
  const sources = sourceStates({ env: w.radar.env, apify: w.configured.apify, watchHandles: w.radar.watchHandles, status: w.radar.status }).map((s) => ({
    ...s,
    last_ok: s.state === "live" && w.radar.status[s.id]?.okAt ? agoOf(w.radar.status[s.id]!.okAt!, asOfMs) : null,
  }));
  return {
    page: "radar",
    ...baseOf(c),
    context: contextOf("/lab/radar", lanes.map((l) => l.event_id), [`Radar filters: class ${classes.join(",") || "all"}, state ${states.join(",") || "all"}.`, selected ? `Selected event ${selected}.` : null, ...lanes.slice(0, 10).map((l) => `${l.name}: ${l.state}.`), ...sources.filter((s) => s.state !== "live").map((s) => `${s.label}: ${s.state === "error" ? "error" : "not set up"}.`)]),
    filters: { class: classes, state: states },
    open: { count: count(openNow.length), soonest: openNow.slice(0, 3).map(({ e, win }) => ({ event_id: e.id, name: e.name, state: win.state, closes_in: closesInText(win, w.asOf) })) },
    lanes,
    selected_event: selected,
    pings,
    watching,
    watching_count: count(watching.length),
    tide: { weeks: tide.weeks, series: tide.series },
    rising,
    lead_time: leadTimeRows(w, c.m),
    sources,
  };
}

const agoOf = (at: string, nowMs: number) => {
  const h = (nowMs - Date.parse(at)) / H_MS;
  if (h < 1) return "read under an hour ago";
  if (h < 48) return Math.round(h) === 1 ? "read an hour ago" : `read ${Math.round(h)} hours ago`;
  return `read ${Math.round(h / 24)} days ago`;
};

// ---- Breakouts ----
const QUAD = ["loyal", "ideal", "dud", "clickbait"];
function breakouts(c: Ctx, f: PageFilters): BreakoutsPageView {
  const { w, m } = c;
  const days = [7, 30, 90].includes(Number(f.days)) ? Number(f.days) : 30;
  const dual = f.dual_high === "1" || f.dual_high === "true";
  const mine = f.mine === "1" || f.mine === "true";
  const platform = f.platform || null;
  const format = f.format || null;
  const quadrant = f.quadrant && QUAD.includes(f.quadrant) ? f.quadrant : null;
  // The creator network's Enter lands here (W10-16): one source, shown as a removable chip.
  const src = f.creator ? w.sources.find((s) => s.id === f.creator) : undefined;
  const creator = src ? { id: src.id, handle: `@${src.handle.replace(/^@/, "")}` } : null;
  const nicheN = Math.max(0, ...[...m.values()].map((x) => x.nicheN));
  const gate = dual && nicheN < 20 ? LAB_COPY.dualHighGate : null;
  const posts = w.posts
    .filter((p) => withinDays(p.postedAt, w.asOf, days))
    .filter((p) => (!platform || p.platform === platform) && (!format || p.analysis?.format === format) && (!mine || p.owned) && (!creator || p.sourceId === creator.id))
    .filter((p) => {
      const x = m.get(p.id);
      if (!x) return false;
      if (quadrant && x.quadrant !== quadrant) return false;
      if (dual && (gate || !x.dualHigh)) return false;
      return true;
    });
  const pts = posts.map((p) => ({ p, x: m.get(p.id)! })).filter(({ x }) => x.ratio !== null && x.depth !== null && x.depth > 0 && x.baselineN >= 5);
  const lx = pts.map(({ x }) => Math.log10(x.depth as number));
  const ly = pts.map(({ x }) => Math.log10(x.ratio as number));
  const edges = (vs: number[]) => {
    if (vs.length === 0) return Array.from({ length: 9 }, (_, i) => i / 8);
    const lo = Math.min(...vs);
    const hi = Math.max(...vs) + 1e-9;
    return Array.from({ length: 9 }, (_, i) => lo + ((hi - lo) * i) / 8);
  };
  const xe = edges(lx);
  const ye = edges(ly);
  const counts = Array.from({ length: 8 }, () => Array<number>(8).fill(0));
  pts.forEach((_, i) => {
    const xi = Math.min(7, Math.max(0, xe.findIndex((e, k) => k < 8 && lx[i] >= e && lx[i] < xe[k + 1])));
    const yi = Math.min(7, Math.max(0, ye.findIndex((e, k) => k < 8 && ly[i] >= e && ly[i] < ye[k + 1])));
    counts[yi][xi]++;
  });
  const tracked = pts.filter(({ p }) => !p.owned);
  const xs = tracked.length >= 5 ? Math.log10(median(tracked.map(({ x }) => x.depth as number))) : null;
  const ys = tracked.length >= 5 ? Math.log10(median(tracked.map(({ x }) => x.ratio as number))) : null;
  const sorted = [...posts].sort((a, b) => (m.get(b.id)?.ratio ?? -1) - (m.get(a.id)?.ratio ?? -1));
  const offset = Number(f.cursor ?? 0) || 0;
  const limit = Math.min(Number(f.limit ?? 24) || 24, 100);
  const cards = sorted.slice(offset, offset + limit).map((p) => postCard(w, p, m.get(p.id)));
  return {
    page: "breakouts",
    ...baseOf(c),
    context: contextOf("/lab/breakouts", cards.slice(0, 20).map((x) => x.id), [`Breakouts: ${days} days${platform ? `, ${platform}` : ""}${creator ? `, ${creator.handle}` : ""}${dual ? ", Dual-High only" : ""}${mine ? ", mine only" : ""}.`, ...cards.slice(0, 20).map((x) => `${x.id} ${x.creator} ${x.ratio.text}.`)]),
    filters: { platform, format, quadrant, days, dual_high: dual, mine, creator: creator?.id ?? null },
    creator,
    platforms: [...new Set(w.posts.map((p) => p.platform))].sort(),
    formats: [...new Set(w.posts.map((p) => p.analysis?.format).filter((x): x is string => Boolean(x)))].sort(),
    dual_high_gate: gate,
    field: {
      points: pts.map(({ p, x }, i) => ({ post_id: p.id, x: lx[i], y: ly[i], owned: p.owned, dual_high: x.dualHigh, quadrant: x.quadrant, label: `${creatorOf(w, p)}: ${ratioText(x.ratio as number)}` })),
      x_label: "Depth (likes, comments and saves per view, log)",
      y_label: "Breakout ratio (log)",
      x_split: xs,
      y_split: ys,
      bins: { x_edges: xe, y_edges: ye, counts },
      n: pts.length,
      not_drawn_text: posts.length > pts.length ? `${intText(posts.length - pts.length)} not drawn: no ratio, no depth or under 5 posts of baseline yet` : null,
    },
    cards,
    next_cursor: offset + limit < sorted.length ? String(offset + limit) : null,
  };
}

// ---- Playbook ----
function playbook(c: Ctx, f: PageFilters): PlaybookPageView {
  const { w, m } = c;
  const fam = (p: { analysis: { format: string | null } | null }) => p.analysis?.format ?? null;
  const families = [...new Set(w.posts.map(fam).filter((x): x is string => Boolean(x)))]
    .map((id) => ({ id, label: id, breakouts: w.posts.filter((p) => fam(p) === id && m.get(p.id)?.isBreakout).length }))
    .filter((x) => x.breakouts > 0)
    .sort((a, b) => b.breakouts - a.breakouts);
  const family = f.format && families.some((x) => x.id === f.format) ? f.format : (families[0]?.id ?? null);
  const inFam = w.posts.filter((p) => fam(p) === family && !p.owned);
  const pp = (p: (typeof inFam)[number]): ProfilePost => ({ id: p.id, family: family ?? "", isBreakout: Boolean(m.get(p.id)?.isBreakout), quadrant: m.get(p.id)?.quadrant ?? null, exo: Boolean(p.exoReason) || Boolean(m.get(p.id)?.exoAuto), features: p.analysis?.features ?? {} });
  const cases = inFam.filter((p) => m.get(p.id)?.isBreakout).map(pp);
  const controls = inFam.filter((p) => m.get(p.id) && !m.get(p.id)!.isBreakout).map(pp);
  const prof = family ? familyProfile(family, cases, controls) : null;
  const pace = inFam.filter((p) => m.get(p.id)?.isBreakout && withinDays(p.postedAt, w.asOf, 28)).length / 4;
  const eta = prof ? gateEta(prof.cases, pace, w.asOf) : null;
  const beatsOf = (ps: typeof w.posts) => {
    const b = ps.map((p) => p.analysis?.beats).filter((x): x is number[] => Array.isArray(x) && x.length === 4);
    return b.length ? [0, 1, 2, 3].map((i) => median(b.map((x) => x[i]))) : [0, 0, 0, 0];
  };
  const brkPosts = w.posts.filter((p) => fam(p) === family && m.get(p.id)?.isBreakout && !p.owned);
  const mine = w.posts.filter((p) => fam(p) === family && p.owned);
  const medOf = (ps: typeof w.posts, k: "wpm" | "durationS", f2: (v: number) => string) => {
    const xs = ps.map((p) => p.analysis?.[k]).filter((x): x is number => typeof x === "number");
    return num(xs.length ? median(xs) : null, xs.length, f2);
  };
  return {
    page: "playbook",
    ...baseOf(c),
    context: contextOf("/lab/playbook", [], [`Playbook: ${family ?? "no family yet"}.`, prof && !prof.gated ? `${prof.rows.length} lifts shown, ${prof.hidden} hidden.` : "Under the family gate."]),
    families,
    family,
    gate: prof && prof.gated ? { text: LAB_COPY.playbookGate(family as string, prof.cases, prof.controls, eta), cases: prof.cases, controls: prof.controls, eta } : null,
    beats: family ? { labels: ["Hook", "Setup", "Body", "Payoff"], breakouts: beatsOf(brkPosts), yours: beatsOf(mine), wpm: { breakouts: medOf(brkPosts, "wpm", (v) => `${Math.round(v)} wpm`), yours: medOf(mine, "wpm", (v) => `${Math.round(v)} wpm`) }, duration: { breakouts: medOf(brkPosts, "durationS", (v) => `${Math.round(v)} s`), yours: medOf(mine, "durationS", (v) => `${Math.round(v)} s`) } } : null,
    lifts: prof && !prof.gated ? prof.rows.map((r) => ({ feature: r.feature, value: r.value, lift: { value: r.lift, n: r.cases, text: ratioText(r.lift), lo: r.lo, hi: r.hi }, log_lift: Math.log(r.lift), log_lo: Math.log(r.lo), log_hi: Math.log(r.hi), cases: r.cases, controls: r.controls, confirmed: r.confirmed })) : [],
    hidden_line: prof && !prof.gated && prof.hidden > 0 ? LAB_COPY.playbookHidden(prof.hidden) : null,
    dna: null,
    rules: [],
  };
}

// ---- Ideas ----
function ideaGroup(w: LabWorld, i: WorldIdea): IdeasPageView["groups"][number]["items"][number]["group"] {
  if (i.state === "used") return "used";
  if (i.state === "dismissed") return "dismissed";
  if (w.scripts.some((s) => s.ideaId === i.id)) return "scripts";
  if (!i.eventId) return "no_window";
  const e = w.events.find((x) => x.id === i.eventId);
  if (!e) return "no_window";
  const st = windowOf(e, w.asOf).state;
  return st === "open" ? "window_open" : st === "closing" ? "early" : "no_window";
}

export function ideaDetail(w: LabWorld, i: WorldIdea, studioOff: boolean): IdeaDetail {
  const m = measuresOf(w);
  return {
    idea_id: i.id,
    title: i.title,
    angle: ANGLE_LABEL[i.angle as keyof typeof ANGLE_LABEL] ?? i.angle,
    state: i.state,
    tension: i.tension,
    target_shape: null,
    prediction: { shown: false, text: "No pre-publish prediction: the Lab shows forecasts only once they beat your normal." },
    hook_recs: i.hookRecs,
    variants: i.variants,
    grounding: i.grounding.map((pid) => {
      const p = w.posts.find((x) => x.id === pid);
      const r = m.get(pid)?.ratio ?? null;
      return { post_id: pid, creator: p ? creatorOf(w, p) : "unknown", caption: p?.caption.slice(0, 200) ?? "", ratio_text: r === null ? LAB_COPY.notEnough : ratioText(r), post_url: p?.postUrl ?? null, thumb_url: p?.thumbUrl ?? null };
    }),
    script_id: w.scripts.find((s) => s.ideaId === i.id)?.id ?? null,
    event_id: i.eventId,
    studio: studioOff ? { state: "studio_off", studio_idea_id: null, text: LAB_COPY.studioOff } : i.studioIdeaId ? { state: "sent", studio_idea_id: i.studioIdeaId, text: "Sent to Studio" } : { state: "not_sent", studio_idea_id: null, text: "Not sent" },
  };
}

const GROUP_LABEL: Record<string, string> = { window_open: "Window open", early: "Early", no_window: "No window", scripts: "Scripts", used: "Used", dismissed: "Dismissed" };
function ideas(c: Ctx, f: PageFilters): IdeasPageView {
  const { w } = c;
  const rows = w.ideas.map((i) => ({ idea_id: i.id, title: i.title, angle: ANGLE_LABEL[i.angle as keyof typeof ANGLE_LABEL] ?? i.angle, group: ideaGroup(w, i), window_text: windowText(w, i), grounded: `grounded in ${i.grounding.length}`, state: i.state, sent_to_studio: Boolean(i.studioIdeaId) }));
  const open = w.ideas.filter((i) => i.state === "open" && i.vector);
  const pct = spreadPct(open.map((i) => i.vector as number[]));
  void cosine;
  const sel = w.ideas.find((i) => i.id === f.idea) ?? null;
  const material = w.posts.some((p) => !p.owned) || w.events.length > 0;
  const openCount = w.ideas.filter((i) => i.state === "open").length;
  return {
    page: "ideas",
    ...baseOf(c),
    context: contextOf("/lab/ideas", sel ? [sel.id, ...sel.grounding] : [], [sel ? `Selected idea ${sel.id}: ${sel.title}. Angle ${sel.angle}.` : "No idea selected.", `Group ${f.group ?? "all"}.`]),
    spread: { text: LAB_COPY.spread(pct, open.length), pct: num(pct, open.length, (v) => `${v}%`) },
    groups: ["window_open", "early", "no_window", "scripts", "used", "dismissed"].map((g) => ({ id: g, label: GROUP_LABEL[g], items: rows.filter((r) => r.group === g) })),
    selected: sel ? ideaDetail(w, sel, c.studioOff) : null,
    generate: openCount >= 30 ? { enabled: false, text: LAB_COPY.generate.full } : material ? { enabled: true, text: LAB_COPY.generate.ready } : { enabled: false, text: LAB_COPY.generate.noMaterial },
  };
}

// ---- Ledger ----
function ledger(c: Ctx): LedgerPageView {
  const { w, m } = c;
  const preds = w.predictions.filter((p) => !p.voided);
  const graded = preds
    .map((p) => {
      const ms = p.postId ? m.get(p.postId) : undefined;
      const landed = ms?.ratio == null ? null : ms.ratio < 0.67 ? "below" : ms.ratio < 1.5 ? "normal" : ms.ratio < 3 ? "above" : "breakout";
      return { p, landed };
    })
    .filter((x) => x.landed !== null);
  const brody = graded.filter((x) => x.p.predictor === "brody");
  const aboveSaid = brody.filter((x) => x.p.band === "above");
  const bands = ["below", "normal", "above", "breakout"];
  const predictorIds = [...new Set(["creator_median", "brody", "sh_24h", ...preds.map((p) => p.predictor)])];
  const predictors = predictorIds.map((id) => {
    const ev = w.evals.find((e) => e.predictor === id);
    const n = ev?.n ?? graded.filter((x) => x.p.predictor === id).length;
    const verdict = id === "creator_median" ? "baseline" : verdictOf(n, ev?.lo ?? null, ev?.hi ?? null);
    const label = PREDICTOR_LABEL[id] ?? id;
    const hidden = id !== "creator_median" && id !== "brody" && verdict !== "beats";
    return { id, label, verdict, text: ev?.value != null ? ledgerText(pctText(ev.value), n) : n < 5 ? LAB_COPY.notEnough : `pairwise not graded yet (n ${n})`, n, hidden, reason: hidden ? hiddenPredictorLine(label, n) : null, never_hidden: id === "creator_median" };
  });
  return {
    page: "ledger",
    ...baseOf(c),
    context: contextOf("/lab/ledger", [], [calibrationSentence("Above your normal", aboveSaid.filter((x) => x.landed === "above").length, aboveSaid.length)]),
    calibration: calibrationSentence("Above your normal", aboveSaid.filter((x) => x.landed === "above").length, aboveSaid.length),
    calibration_figure: aboveSaid.length >= LEDGER_MIN_N ? `${aboveSaid.filter((x) => x.landed === "above").length} of ${aboveSaid.length}` : null,
    calibration_note: aboveSaid.length >= LEDGER_MIN_N && aboveSaid.length < LEDGER_CHANCE_N ? LAB_COPY.chanceUntil20 : null,
    reliability: bands.map((b) => {
      const said = brody.filter((x) => x.p.band === b);
      const landed = said.filter((x) => x.landed === b).length;
      return { band: b, predicted: count(said.length), landed: num(said.length ? landed / said.length : null, said.length, (v) => pctText(v)), n: said.length };
    }),
    predictors,
    predictions: preds.slice(0, 100).map((p) => {
      const g = graded.find((x) => x.p.id === p.id);
      const post = p.postId ? w.posts.find((x) => x.id === p.postId) : undefined;
      return { id: p.id, post: post ? post.caption.slice(0, 80) || post.id : p.subjectId, predictor: PREDICTOR_LABEL[p.predictor] ?? p.predictor, said: p.band, happened: g?.landed ?? "not graded yet", result: g ? (g.landed === p.band ? "hit" : "miss") : "pending", frozen_at: p.frozenAt };
    }),
    tests: w.tests.map((t) => ({ id: t.id, hypothesis: t.hypothesis, arms: t.arms.map((a) => a.label).join(" vs "), state: t.state, verdict: t.verdict ?? (t.state === "closed" ? "Inconclusive" : "Running") })),
    forecasts: w.forecasts.filter((x) => x.kind !== "gate_eta").map((x) => ({ kind: x.kind, label: x.label, said: num(x.said, null, usdText), actual: num(x.actual, null, usdText) })),
  };
}

export function buildPage(w: LabWorld, page: PageName, f: PageFilters = {}, opts: { sample?: boolean; studioOff?: boolean } = {}) {
  const c: Ctx = { w, m: measuresOf(w), sample: Boolean(opts.sample), studioOff: Boolean(opts.studioOff) };
  switch (page) {
    case "today":
      return today(c, f);
    case "radar":
      return radar(c, f);
    case "breakouts":
      return breakouts(c, f);
    case "playbook":
      return playbook(c, f);
    case "ideas":
      return ideas(c, f);
    case "ledger":
      return ledger(c);
  }
}

export { baseOf as _baseOf };
export type { Ctx as ViewCtx };
