import type { FollowerRead, LabMeasure } from "../measure/compute";
import type { LabPlatform, MetricRead } from "../measure/types";
import type { EventClass, Novelty } from "../radar/windows";
import type { RuleResult } from "../gen/rules";
import type { SourceStatus } from "../radar/sources";

/**
 * Everything one workspace's views are built from (as of `asOf`). The store
 * loads it from Postgres; fixture worlds build it in code. View builders are
 * pure functions of a world.
 */
export type WorldSource = { id: string; platform: LabPlatform; handle: string; kind: "owned" | "tracked" | "watch"; paused: boolean; label: string | null; followers: FollowerRead[] };
export type WorldAnalysis = { format: string | null; hookForm: string | null; topics: string[]; beats: number[] | null; wpm: number | null; durationS: number | null; features: Record<string, string | null> };
export type WorldPost = {
  id: string;
  sourceId: string;
  platform: LabPlatform;
  contentType: string | null;
  postedAt: string;
  caption: string;
  thumbUrl: string | null;
  postUrl: string | null;
  owned: boolean;
  exoReason: string | null;
  exoNote: string | null;
  reads: MetricRead[];
  analysis: WorldAnalysis | null;
};
/** status: candidate (one family so far, the Watching list) or confirmed (t0 set, a lane); expired candidates are not loaded. */
export type WorldEvent = { id: string; name: string; klass: EventClass; novelty: Novelty | null; opensAt: string; firstSeenAt: string; activeTracked: number; coveredCreators: number; dismissed: boolean; status: "candidate" | "confirmed" };
export type WorldPing = { eventId: string; source: string; at: string };
export type WorldCoverage = { eventId: string; postId: string; angle: string; isBreakout: boolean; isOwned: boolean; confidence: string; confirmed: boolean };
export type WorldIdea = {
  id: string;
  title: string;
  angle: string;
  eventId: string | null;
  hookForm: string | null;
  trigger: string | null;
  state: "open" | "used" | "dismissed";
  grounding: string[];
  tension: { belief: string; reframe: string } | null;
  hookRecs: string[];
  variants: string[];
  notes: string | null;
  createdAt: string;
  vector: number[] | null;
  studioIdeaId: string | null;
};
export type WorldScriptVersion = { version: number; sections: { type: string; spoken: string; onScreen?: string; startPct: number; endPct: number }[]; rules: RuleResult[]; model: string | null; createdBy: string; createdAt: string };
export type WorldScript = { id: string; ideaId: string; platform: string; durationS: number; currentVersion: number; versions: WorldScriptVersion[]; judge: { variant: string; lean: number | null; comparisons: number }[] };
export type WorldPrediction = { id: string; predictor: string; subjectKind: "post" | "script"; subjectId: string; band: string; score: number | null; frozenAt: string; voided: boolean; postId: string | null };
export type WorldTest = { id: string; hypothesis: string; arms: { label: string; posts: string[] }[]; state: string; verdict: string | null };
export type WorldForecast = { id: string; kind: "run_cost" | "month_cost" | "gate_eta"; label: string; said: number | null; actual: number | null };
export type WorldEval = { predictor: string; n: number; lo: number | null; hi: number | null; value: number | null };

/** The Radar's sources: which optional env is set (never the values), the X watch list size, and each source's last result. */
export type RadarWorld = { env: { contact: boolean; rsshub: boolean; githubToken: boolean; productHuntToken: boolean }; watchHandles: number; status: Record<string, SourceStatus> };

export type LabWorld = {
  asOf: string;
  radar: RadarWorld;
  configured: { apify: boolean; gemini: boolean; stt: boolean };
  degraded: { provider: string; message: string; setup: string } | null;
  dry: boolean;
  syncedAt: string | null;
  activeRun: { id: string; state: string } | null;
  ageMatched: boolean;
  sources: WorldSource[];
  posts: WorldPost[];
  measures: LabMeasure[] | null;
  events: WorldEvent[];
  pings: WorldPing[];
  coverage: WorldCoverage[];
  /** Post embeddings (lab_embeddings, subject_kind post): the creator network's topic links. Empty when none were made. */
  postVectors: Record<string, number[]>;
  ideas: WorldIdea[];
  scripts: WorldScript[];
  predictions: WorldPrediction[];
  evals: WorldEval[];
  tests: WorldTest[];
  forecasts: WorldForecast[];
  brief: { day: string; lines: string[] } | null;
  topics: { week: string; topic: string; count: number }[];
  checklist: { firstRunConfirmed: boolean };
  schedule: { job: string; label: string; cron: string; money: boolean; enabled: boolean; line: string | null }[];
};

export function emptyWorld(asOf: string, configured = { apify: true, gemini: true, stt: false }): LabWorld {
  return {
    asOf, configured, radar: { env: { contact: false, rsshub: false, githubToken: false, productHuntToken: false }, watchHandles: 0, status: {} }, degraded: null, dry: false, syncedAt: null, activeRun: null, ageMatched: true,
    sources: [], posts: [], measures: [], events: [], pings: [], coverage: [], postVectors: {}, ideas: [], scripts: [], predictions: [], evals: [], tests: [], forecasts: [], brief: null, topics: [],
    checklist: { firstRunConfirmed: false }, schedule: [],
  };
}
