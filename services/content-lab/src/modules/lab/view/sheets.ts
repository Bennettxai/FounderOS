import { targetAges } from "../measure/age";
import { epochOf } from "../measure/platform";
import { platformNote } from "../measure/platform";
import { ANGLE_LABEL, ANGLE_ORDER, recommendAngle } from "../radar/angles";
import { closesInText } from "../radar/windows";
import { median } from "../measure/stats";
import { LAB_COPY } from "./copy";
import { contextOf, creatorOf, frameOf, measuresOf, postCard, windowOf } from "./common";
import { hoursText, num, ratioText } from "./format";
import { checklistOf, ideaDetail } from "./pages";
import type { AskView, EventSheetView, IdeaSheetView, PostSheetView, ScriptSheetView, SetupView, SheetKind, TestSheetView } from "./types";
import type { LabWorld } from "./world";

export class NotFoundError extends Error {
  readonly status = 404;
  readonly code = "not_found";
  constructor() {
    super("Not found.");
  }
}

function base(w: LabWorld, sample: boolean) {
  return { frame: frameOf(w, measuresOf(w)), sample, as_of: w.asOf };
}

function postSheet(w: LabWorld, id: string, sample: boolean): PostSheetView {
  const p = w.posts.find((x) => x.id === id);
  if (!p) throw new NotFoundError();
  const m = measuresOf(w).get(id);
  const card = postCard(w, p, m);
  const n = m?.baselineN ?? 0;
  let zText: string = LAB_COPY.notEnough;
  if (m && m.ratio !== null && m.robustZ !== null && n >= 5) {
    zText = m.robustZ >= 3.5 ? `${ratioText(m.ratio)} their normal, far outside their usual range (n ${n})` : m.robustZ >= 2 ? `${ratioText(m.ratio)} their normal, outside their usual swing (n ${n})` : `${ratioText(m.ratio)} their normal, inside their usual swing (n ${n})`;
  }
  const ages = targetAges(p.platform).filter((a) => a <= ((Date.parse(w.asOf) - Date.parse(p.postedAt)) / 3_600_000));
  return {
    kind: "post",
    ...base(w, sample),
    context: contextOf("/lab", [id], [`Post ${id} by ${card.creator}: ${card.ratio.text}.`, zText]),
    post: card,
    z_text: zText,
    confidence: m?.confidence ?? "low",
    checkpoints: ages.map((a) => {
      const e = m?.ages[String(a)];
      const views = e ? Math.round(10 ** e.y) : null;
      return { age_h: a, age_text: hoursText(a), views, base_lo: e?.lo != null && views ? Math.round(views / e.hi!) : null, base_hi: e?.hi != null && views ? Math.round(views / e.lo!) : null };
    }),
    platform_note: platformNote(p.platform, m?.basis ?? "views", epochOf(p)),
    outside_push: {
      allowed: p.owned,
      reason: p.exoReason,
      note: p.exoNote,
      auto: Boolean(m?.exoAuto),
      auto_text: m?.exoAuto ? "Possible outside push (views jumped after day 2)" : null,
    },
  };
}

function eventSheet(w: LabWorld, id: string, sample: boolean): EventSheetView {
  const e = w.events.find((x) => x.id === id && !x.dismissed);
  if (!e) throw new NotFoundError();
  const win = windowOf(e, w.asOf);
  const m = measuresOf(w);
  const cov = w.coverage.filter((c) => c.eventId === id && !c.isOwned);
  const taken = [...new Set(cov.filter((c) => c.confidence === "high" || c.confirmed).map((c) => c.angle))];
  const rec = recommendAngle({ taken, windowState: win.state });
  const bySource = new Map<string, number>();
  for (const p of w.pings.filter((x) => x.eventId === id)) bySource.set(p.source, (bySource.get(p.source) ?? 0) + 1);
  return {
    kind: "event",
    ...base(w, sample),
    context: contextOf("/lab/radar", [id], [`Event ${e.name}: window ${win.state}.`, rec.copy]),
    event: { event_id: e.id, name: e.name, class: e.klass, novelty: e.novelty, state: win.state, progress: win.progress, opens_at: win.opensAt, closing_at: win.closingAt, closes_at: win.closesAt, reason: win.reason, sources: bySource.size, closes_in: win.state === "closed" ? "closed" : closesInText(win, w.asOf) },
    pings: [...bySource.entries()].map(([source, count]) => ({ source, count })),
    angles: ANGLE_ORDER.map((a) => {
      const rows = cov.filter((c) => c.angle === a);
      const ratios = rows.map((r) => m.get(r.postId)?.ratio).filter((x): x is number => x != null);
      return { angle: a, label: ANGLE_LABEL[a], taken: taken.includes(a), breakouts: rows.filter((r) => r.isBreakout).length, median_ratio: num(ratios.length ? median(ratios) : null, ratios.length, ratioText), recommended: a === rec.angle };
    }),
    recommended: { angle: rec.angle, copy: rec.copy },
    can_make: win.state !== "closed",
  };
}

function ideaSheet(w: LabWorld, id: string, sample: boolean, studioOff: boolean): IdeaSheetView {
  const i = w.ideas.find((x) => x.id === id);
  if (!i) throw new NotFoundError();
  return { kind: "idea", ...base(w, sample), context: contextOf("/lab/ideas", [id, ...i.grounding], [`Idea ${i.title}. Angle ${i.angle}.`]), idea: ideaDetail(w, i, studioOff) };
}

function scriptSheet(w: LabWorld, id: string, sample: boolean, version?: number): ScriptSheetView {
  const s = w.scripts.find((x) => x.id === id);
  if (!s) throw new NotFoundError();
  const v = s.versions.find((x) => x.version === (version ?? s.currentVersion)) ?? s.versions[s.versions.length - 1];
  const idea = w.ideas.find((x) => x.id === s.ideaId);
  const frozen = w.predictions.find((p) => p.subjectKind === "script" && p.subjectId === id && !p.voided);
  return {
    kind: "script",
    ...base(w, sample),
    context: contextOf("/lab/ideas", [id, s.ideaId], [`Script for ${idea?.title ?? s.ideaId}, version ${v?.version ?? 0}.`]),
    script_id: s.id,
    idea_id: s.ideaId,
    title: idea?.title ?? "",
    platform: s.platform,
    duration_s: s.durationS,
    version: v?.version ?? 0,
    versions: s.versions.map((x) => ({ version: x.version, created_at: x.createdAt, created_by: x.createdBy, model: x.model })),
    sections: (v?.sections ?? []).map((x) => ({ type: x.type, spoken: x.spoken, on_screen: x.onScreen ?? null, start_pct: x.startPct, end_pct: x.endPct })),
    rules: (v?.rules ?? []).map((r) => ({ ...r })),
    judge: s.judge.map((j) => ({ variant: j.variant, lean: num(j.lean, j.comparisons, (x) => `${Math.round(x * 100)}% of comparisons`, { gate: 2 }) })),
    frozen: frozen ? { band: frozen.band, at: frozen.frozenAt } : null,
  };
}

function testSheet(w: LabWorld, id: string, sample: boolean): TestSheetView {
  if (id === "new") return { kind: "test", ...base(w, sample), context: contextOf("/lab/ledger", [], ["New test."]), test: { id: null, hypothesis: "", arms: [{ label: "A", posts: [] }, { label: "B", posts: [] }], state: "draft", verdict: "" } };
  const t = w.tests.find((x) => x.id === id);
  if (!t) throw new NotFoundError();
  return { kind: "test", ...base(w, sample), context: contextOf("/lab/ledger", [id], [`Test: ${t.hypothesis}.`]), test: { id: t.id, hypothesis: t.hypothesis, arms: t.arms, state: t.state, verdict: t.verdict ?? (t.state === "closed" ? "Inconclusive" : "Running") } };
}

export function buildSheet(w: LabWorld, kind: SheetKind, id: string, opts: { sample?: boolean; studioOff?: boolean; version?: number } = {}) {
  const sample = Boolean(opts.sample);
  switch (kind) {
    case "post":
      return postSheet(w, id, sample);
    case "event":
      return eventSheet(w, id, sample);
    case "idea":
      return ideaSheet(w, id, sample, Boolean(opts.studioOff));
    case "script":
      return scriptSheet(w, id, sample, opts.version);
    case "test":
      return testSheet(w, id, sample);
  }
}

/** Ask the Lab: a deterministic parser and answer with cited posts; no model prose (GladOS 07 §7.12). */
export function buildAsk(w: LabWorld, q: string, sample = false): AskView {
  const text = q.toLowerCase();
  const m = measuresOf(w);
  const platform = (["instagram", "tiktok", "youtube", "twitter", "linkedin"] as const).find((p) => text.includes(p) || (p === "twitter" && /\bx\b/.test(text)));
  const days = /\b(today|24 ?h)\b/.test(text) ? 1 : /\b(week|7 ?d)\b/.test(text) ? 7 : /\b(90|quarter)\b/.test(text) ? 90 : 30;
  const mine = /\b(my|mine|i)\b/.test(text);
  const words = text.split(/[^a-z0-9]+/).filter((x) => x.length >= 4 && !["breakout", "breakouts", "posts", "what", "which", "show", "this", "week", "month", "mine"].includes(x));
  let posts = w.posts.filter((p) => (Date.parse(w.asOf) - Date.parse(p.postedAt)) / 86_400_000 <= days && (!platform || p.platform === platform) && (!mine || p.owned));
  if (/\bbreakouts?\b/.test(text)) posts = posts.filter((p) => m.get(p.id)?.isBreakout);
  if (words.length) {
    const hit = posts.filter((p) => words.some((x) => `${p.caption} ${p.analysis?.topics.join(" ") ?? ""} ${p.analysis?.format ?? ""}`.toLowerCase().includes(x)));
    if (hit.length) posts = hit;
  }
  posts.sort((a, b) => (m.get(b.id)?.ratio ?? -1) - (m.get(a.id)?.ratio ?? -1));
  const cited = posts.slice(0, 5).map((p) => ({ post_id: p.id, caption: p.caption.slice(0, 140), ratio_text: m.get(p.id)?.ratio != null && (m.get(p.id)?.baselineN ?? 0) >= 5 ? ratioText(m.get(p.id)!.ratio!) : LAB_COPY.notEnough, creator: creatorOf(w, p) }));
  const scope = `${mine ? "your " : ""}${platform ?? "all platforms"}, last ${days} days`;
  const answer = cited.length === 0 ? `Nothing in the Lab matches that (${scope}).` : `${posts.length} ${posts.length === 1 ? "post matches" : "posts match"} (${scope}). The top ${cited.length} by breakout ratio are cited below.`;
  return {
    kind: "ask",
    ...base(w, sample),
    context: contextOf("/lab", cited.map((c) => c.post_id), [`Ask the Lab: ${q}`, answer]),
    q,
    answer,
    cited,
    suggestions: ["What broke out this week?", "Which of my posts beat my normal?", "Breakouts on TikTok in 30 days"],
  };
}

export function buildSetup(w: LabWorld, sample = false): SetupView {
  const m = measuresOf(w);
  return {
    kind: "setup",
    ...base(w, sample),
    context: contextOf("/lab", [], [`Setup: ${w.sources.length} sources.`]),
    checklist: checklistOf(w),
    sources: w.sources.map((s) => {
      const ps = w.posts.filter((p) => p.sourceId === s.id);
      const vc = ps.map((p) => m.get(p.id)?.volatilityClass).find(Boolean) ?? null;
      return { id: s.id, platform: s.platform, handle: s.handle, kind: s.kind, paused: s.paused, label: s.label, posts: ps.length, volatility_class: vc };
    }),
    schedule: w.schedule,
    keys: [
      { id: "apify", label: "Apify", state: w.configured.apify ? "live" : "not_set_up", detail: w.configured.apify ? null : LAB_COPY.addApifyFirst, setup: "/connections#apify" },
      { id: "gemini", label: "Gemini (analysis)", state: w.configured.gemini ? "live" : "not_set_up", detail: null, setup: "/connections#contentlab" },
      { id: "stt", label: "Speech to text", state: w.configured.stt ? "live" : "not_set_up", detail: w.configured.stt ? null : "TikTok and Reels transcripts need OPENAI_API_KEY or the Gemini key on the service.", setup: "/connections#contentlab" },
    ],
  };
}
