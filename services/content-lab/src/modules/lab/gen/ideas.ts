import { z } from "zod";
import { toOpenApiJsonSchema } from "../../../shared/utils/json-schema";
import { DEDUPE_COSINE, EMBEDDER, cosine, embed, spreadPct } from "./embed";
import { BATCH_K, mmrSelect, type MmrCandidate } from "./mmr";
import { GroundingError, requireGrounding, type GroundingPost } from "./grounding";
import { ANGLES, recommendAngle, type AngleId } from "../radar/angles";

/** Ideas: prepare and commit around Go's llm calls (M03 §6.4 M4, §6.7). */

export const IDEAS_PROMPT_VERSION = "ideas-v2";
export const EVENT_IDEA_PROMPT_VERSION = "event-idea-v1";
export const VS_ROUNDS = 3;
export const VS_PER_ROUND = 8;
export const HOOK_FORMS = ["results_first", "contrarian", "question", "story", "list", "news_react", "demo", "mistake", "other"] as const;
export const TRIGGERS = ["curiosity", "controversy", "fomo", "aspiration", "fear", "humor", "utility", "other"] as const;

export const VsCandidateSchema = z.object({
  title: z.string().min(3).max(90),
  clusterId: z.string().min(1).nullable().default(null),
  eventId: z.string().min(1).nullable().default(null),
  angle: z.string().min(2).max(120),
  angleClass: z.enum(ANGLES).catch("other"),
  hookForm: z.enum(HOOK_FORMS).catch("other"),
  trigger: z.enum(TRIGGERS).catch("other"),
  tension: z.object({ belief: z.string().max(200), reframe: z.string().max(200) }).nullable().default(null),
  formatFamily: z.string().min(1).max(80),
  evidence: z.array(z.object({ postId: z.string().min(1), why: z.string().max(200).default("") })).max(6).default([]),
  probability: z.number().min(0).max(1),
});
export type VsCandidate = z.infer<typeof VsCandidateSchema>;
export const VsReplySchema = z.object({ candidates: z.array(VsCandidateSchema).min(1).max(12) });

export type IdeaCluster = { id: string; label: string; postIds: string[] };
export type IdeaEvent = { id: string; name: string; windowState: "open" | "closing" | "closed" | null; taken: string[] };
export type IdeaMaterial = {
  clusters: IdeaCluster[];
  events: IdeaEvent[];
  posts: GroundingPost[];
  recentIdeas: { title: string; vector: number[] }[];
  exhaustedAngles: string[];
  formats: string[];
};

export type LlmCall = { round: number; system: string; user: string; json_schema: Record<string, unknown> };

export class IdeaError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

const SYSTEM =
  "You write short-form video ideas for one creator from the material given. Cite ONLY cluster ids, event ids and post ids that appear in the material. No dashes of any kind. Plain words. Reply with strict JSON only.";

function materialBlock(m: IdeaMaterial): string {
  const clusters = m.clusters.map((c) => `- cluster=${c.id} · ${c.label} · posts: ${c.postIds.join(", ")}`).join("\n");
  const events = m.events
    .filter((e) => e.windowState === "open" || e.windowState === "closing")
    .map((e) => `- event=${e.id} · ${e.name} · window ${e.windowState} · taken: ${e.taken.join(", ") || "none"}`)
    .join("\n");
  return `CLUSTERS (id · label · breakout posts):\n${clusters || "- none"}\n\nEVENTS WITH AN OPEN WINDOW:\n${events || "- none"}\n\nFORMATS: ${m.formats.join(", ") || "any"}`;
}

/** The grounded prompts for one Generate batch (3 rounds x 8) or one from_event idea. */
export function prepareIdeas(
  m: IdeaMaterial,
  req: { action: "generate" | "from_event"; event_id?: string; angle?: string },
): { calls: LlmCall[]; grounding_n: number; prompt_version: string } {
  const schema = toOpenApiJsonSchema(VsReplySchema);
  if (req.action === "from_event") {
    const ev = m.events.find((e) => e.id === req.event_id);
    if (!ev) throw new IdeaError(422, "event_gone", "This launch is no longer tracked.");
    if (ev.windowState !== "open" && ev.windowState !== "closing") throw new IdeaError(422, "window_closed", "This window has closed.");
    const angle = (req.angle as AngleId | undefined) ?? recommendAngle({ taken: ev.taken }).angle;
    const g = requireGrounding(m.posts, { angle, eventId: ev.id, query: ev.name });
    const user = `${materialBlock(m)}\n\nWrite ONE idea for event=${ev.id} on the angle ${angle}, grounded in these breakout posts: ${g.map((p) => p.postId).join(", ")}. Reply {"candidates":[{...}]} with one candidate.`;
    return { calls: [{ round: 1, system: SYSTEM, user, json_schema: schema }], grounding_n: g.length, prompt_version: EVENT_IDEA_PROMPT_VERSION };
  }
  const grounded = m.clusters.filter((c) => c.postIds.length >= 2).length + m.events.filter((e) => e.windowState === "open").length;
  if (grounded === 0) throw new IdeaError(422, "no_material", "Generate needs scraped posts first. Run a sync.");
  const asks = [
    "Give the 8 ideas this creator would most naturally make next.",
    "Give 8 ideas a typical assistant would rarely suggest. At least 3 must have probability below 0.10.",
    "Give 8 ideas on angles no tracked creator has taken yet. At least 3 must have probability below 0.10.",
  ];
  const calls = asks.map((ask, i) => ({
    round: i + 1,
    system: SYSTEM,
    user: `${materialBlock(m)}\n\nRound ${i + 1} of ${VS_ROUNDS}. ${ask} Each idea uses one cluster OR one event, a specific angle, a hookForm (${HOOK_FORMS.join(", ")}) and trigger (${TRIGGERS.join(", ")}), a formatFamily, 2 to 3 evidence posts, and its probability (how likely a typical assistant is to suggest it, 0 to 1). Reply {"candidates":[...]} with ${VS_PER_ROUND}.`,
    json_schema: schema,
  }));
  return { calls, grounding_n: grounded, prompt_version: IDEAS_PROMPT_VERSION };
}

export type KeptIdea = VsCandidate & { mmrRank: number; vector: number[]; grounding: string[] };
export type CommitResult = { kept: KeptIdea[]; dropped: { title: string; reason: string }[]; spread_pct: number | null; unmet: string[]; candidates: number };

/** Validates, grounds, drops worn-out angles, dedupes and keeps the 10 most different. */
export function commitIdeas(m: IdeaMaterial, results: readonly { round: number; json: unknown }[], k = BATCH_K): CommitResult {
  const dropped: CommitResult["dropped"] = [];
  const cands: VsCandidate[] = [];
  for (const r of results) {
    const parsed = VsReplySchema.safeParse(typeof r.json === "string" ? safeJson(r.json) : r.json);
    if (!parsed.success) {
      dropped.push({ title: `round ${r.round}`, reason: "invalid_json" });
      continue;
    }
    cands.push(...parsed.data.candidates);
  }
  const clusterIds = new Set(m.clusters.map((c) => c.id));
  const eventIds = new Set(m.events.map((e) => e.id));
  const postById = new Map(m.posts.map((p) => [p.postId, p]));
  const exhausted = new Set(m.exhaustedAngles);
  const pool: (MmrCandidate & { c: VsCandidate })[] = [];
  const keptVectors: number[][] = [...m.recentIdeas.map((r) => r.vector)];
  const threshold = DEDUPE_COSINE[EMBEDDER];
  cands.forEach((c, i): void => {
    const evidence = [...new Set(c.evidence.map((e) => e.postId))];
    if (Boolean(c.clusterId) === Boolean(c.eventId)) { dropped.push({ title: c.title, reason: "needs_one_topic" }); return; }
    if (c.clusterId && !clusterIds.has(c.clusterId)) { dropped.push({ title: c.title, reason: "unknown_cluster" }); return; }
    if (c.eventId && !eventIds.has(c.eventId)) { dropped.push({ title: c.title, reason: "unknown_event" }); return; }
    if (evidence.some((id) => !postById.has(id) || postById.get(id)!.owned)) { dropped.push({ title: c.title, reason: "unknown_post" }); return; }
    if (c.clusterId && evidence.length < 2) { dropped.push({ title: c.title, reason: "not_grounded" }); return; }
    if (exhausted.has(c.angleClass)) { dropped.push({ title: c.title, reason: "exhausted_angle" }); return; }
    const vector = embed(`${c.title}. ${c.angle}. ${c.hookForm} ${c.trigger}`);
    if (keptVectors.some((v) => cosine(v, vector) >= threshold)) { dropped.push({ title: c.title, reason: "duplicate" }); return; }
    keptVectors.push(vector);
    const ev = c.eventId ? m.events.find((e) => e.id === c.eventId) : undefined;
    const untaken = ev ? !ev.taken.includes(c.angleClass) : true;
    pool.push({
      id: String(i),
      title: c.title,
      rel: Math.min(1, 0.4 + 0.15 * Math.min(evidence.length, 4) + 0.05 * (untaken ? 1 : 0)),
      vector,
      hookForm: c.hookForm,
      trigger: c.trigger,
      topic: c.clusterId ?? c.eventId ?? "none",
      untaken,
      probability: c.probability,
      c,
    });
  });
  const { selected, unmet } = mmrSelect(pool, k);
  const keepIds = new Set(selected.map((s) => s.id));
  for (const p of pool) if (!keepIds.has(p.id)) dropped.push({ title: p.title, reason: "not_selected" });
  const kept = selected.map((s, rank) => {
    const p = pool.find((x) => x.id === s.id)!;
    return { ...p.c, mmrRank: rank + 1, vector: [...p.vector], grounding: [...new Set(p.c.evidence.map((e) => e.postId))] };
  });
  return { kept, dropped, spread_pct: spreadPct(kept.map((x) => x.vector)), unmet, candidates: cands.length };
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s.replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return null;
  }
}

/** New idea (`create`): no model call; the grounding rule answers inline. */
export function createIdea(m: IdeaMaterial, req: { title: string; angle: string; event_id?: string | null; notes?: string | null }): { grounding: GroundingPost[] } {
  const title = req.title.trim();
  if (title.length < 8 || title.length > 120) throw new IdeaError(400, "invalid_title", "Write at least 8 characters.");
  if ((req.notes ?? "").length > 500) throw new IdeaError(400, "invalid_notes", "Notes are at most 500 characters.");
  if (!(ANGLES as readonly string[]).includes(req.angle)) throw new IdeaError(400, "invalid_angle", "That angle isn't one the Lab knows.");
  if (req.event_id) {
    const ev = m.events.find((e) => e.id === req.event_id);
    if (!ev) throw new IdeaError(422, "event_gone", "This launch is no longer tracked.");
    if (ev.windowState !== "open" && ev.windowState !== "closing") throw new IdeaError(422, "window_closed", "This window has closed.");
  }
  const grounding = requireGrounding(m.posts, { angle: req.angle, eventId: req.event_id ?? null, query: `${title} ${req.notes ?? ""}` });
  return { grounding };
}

export { GroundingError };
