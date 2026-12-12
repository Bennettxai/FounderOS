import { embed } from "@/modules/lab/gen/embed";
import { MEASURE_VERSION, type LabMeasure } from "@/modules/lab/measure/compute";
import { emptyWorld, type LabWorld, type WorldPost, type WorldSource } from "@/modules/lab/view/world";

/** A small world for the hero graph tests: tracked creators, posts at given ages and ratios. */
export const AS_OF = "2026-11-20T12:00:00.000Z";
const D = 86_400_000;
export const sid = (i: number) => `00000000-0000-4000-8001-${String(i).padStart(12, "0")}`;
export const pid = (i: number) => `00000000-0000-4000-8002-${String(i).padStart(12, "0")}`;
export const eid = (i: number) => `00000000-0000-4000-8007-${String(i).padStart(12, "0")}`;

export function world(): LabWorld {
  const w = emptyWorld(AS_OF, { apify: true, gemini: true, stt: false });
  w.measures = [];
  return w;
}

export function addSource(w: LabWorld, i: number, kind: WorldSource["kind"] = "tracked", handle = `creator${i}`): WorldSource {
  const s: WorldSource = { id: sid(i), platform: "instagram", handle, kind, paused: false, label: null, followers: [] };
  w.sources.push(s);
  return s;
}

let n = 0;
/** A post `daysAgo` old with `ratio` (null: not judged); breakout at 3x and over. */
export function addPost(w: LabWorld, s: WorldSource, daysAgo: number, ratio: number | null, o: { topic?: string; vector?: boolean } = {}): WorldPost {
  const id = pid(++n);
  const p: WorldPost = {
    id, sourceId: s.id, platform: s.platform, contentType: null, postedAt: new Date(Date.parse(AS_OF) - daysAgo * D).toISOString(), caption: `post ${n}`, thumbUrl: null, postUrl: null,
    owned: s.kind === "owned", exoReason: null, exoNote: null, reads: [],
    analysis: o.topic ? { format: null, hookForm: null, topics: [o.topic], beats: null, wpm: null, durationS: null, features: {} } : null,
  };
  w.posts.push(p);
  if (o.vector && o.topic) w.postVectors[id] = embed(o.topic);
  const m: LabMeasure = {
    postId: id, measureVersion: MEASURE_VERSION, judgeAgeH: ratio === null ? null : 24, ratio, ratioLo: null, ratioHi: null, robustZ: null, confidence: "ok", baselineSource: "matched", baselineN: 10,
    volatility: null, volatilityClass: null, maxOverMedian: null, nicheRatio: null, nicheN: 0, dualHigh: false, isBreakout: ratio !== null && ratio >= 3, depth: null, sharesPerView: null, savesPerView: null,
    trajectoryClass: null, exoAuto: false, quadrant: null, basis: "views", ages: {}, computedAt: AS_OF,
  };
  w.measures!.push(m);
  return p;
}

/** Both posts covered the same launch. */
export function cover(w: LabWorld, e: number, posts: WorldPost[]) {
  for (const p of posts) w.coverage.push({ eventId: eid(e), postId: p.id, angle: "first_look", isBreakout: false, isOwned: false, confidence: "high", confirmed: true });
}
