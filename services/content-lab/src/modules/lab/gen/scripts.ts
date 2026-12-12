import { z } from "zod";
import { toOpenApiJsonSchema } from "../../../shared/utils/json-schema";
import { passes, runRules, RULEPACK_VERSION, type RuleResult, type ScriptBody } from "./rules";

/** Scripts: prepare, commit, immutable versions, stale guard (M03 §6.4 M4, S12). */

export const SCRIPT_PROMPT_VERSION = "script-v2";
const SectionSchema = z.object({
  type: z.enum(["hook", "setup", "claim", "demo", "evidence", "reveal", "payoff", "cta", "body"]).catch("body"),
  spoken: z.string().max(4000),
  onScreen: z.string().max(400).optional(),
  startPct: z.number().min(0).max(100),
  endPct: z.number().min(0).max(100),
});
export const ScriptReplySchema = z.object({
  sections: z.array(SectionSchema).min(2).max(12),
  loops: z.array(z.object({ id: z.string(), question: z.string(), answer: z.string(), opens: z.number().int(), closes: z.number().int().nullable() })).default([]),
  withheld: z.string().default(""),
  peakSection: z.number().int().nullable().default(null),
  endType: z.enum(["payoff", "callback", "cta", "fade"]).nullable().default(null),
  cta: z.string().default(""),
});
export type ScriptReply = z.infer<typeof ScriptReplySchema>;

export class ScriptError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function prepareScript(idea: { title: string; angle: string; tension: { belief: string; reframe: string } | null; grounding: string[] }, req: { platform: string; duration_s: number }, regenerateNote?: string) {
  if (req.duration_s < 10 || req.duration_s > 600) throw new ScriptError(400, "invalid_duration", "duration_s is 10 to 600.");
  const schema = toOpenApiJsonSchema(ScriptReplySchema);
  const user = [
    `IDEA: ${idea.title}. Angle: ${idea.angle}.`,
    idea.tension ? `TENSION: people believe "${idea.tension.belief}"; the reframe is "${idea.tension.reframe}".` : "",
    `GROUNDED IN posts: ${idea.grounding.join(", ")}.`,
    `Write a ${req.duration_s} second ${req.platform} script: hook, body beats, payoff, one CTA.`,
    "## LOOPS",
    "Every open loop you start must close. Pay the hook's promise before 80% of the runtime. Put a second peak in the last quarter. End on the payoff or a callback, then one short CTA.",
    regenerateNote ? `FIX: ${regenerateNote}` : "",
    'Reply strict JSON: {"sections":[{"type":"hook","spoken":"","startPct":0,"endPct":10}],"loops":[],"withheld":"","peakSection":null,"endType":"payoff","cta":""}',
  ].filter(Boolean).join("\n");
  return { calls: [{ round: 1, system: "You write short-form video scripts in plain spoken words. No dashes of any kind.", user, json_schema: schema }], prompt_version: SCRIPT_PROMPT_VERSION };
}

/** Validates a reply and runs the rule pack; one regeneration is asked when a block rule fails. */
export function commitScript(json: unknown, platform: string, alreadyRegenerated: boolean, react = false): { body: ScriptBody; rules: RuleResult[]; rulesVersion: string; regenerate: boolean; regenerateNote: string | null } {
  const parsed = ScriptReplySchema.safeParse(typeof json === "string" ? tryParse(json) : json);
  if (!parsed.success) throw new ScriptError(422, "invalid_reply", "The model's script did not match the schema. Nothing was saved.");
  const body: ScriptBody = { platform, ...parsed.data, react };
  const rules = runRules(body);
  const ok = passes(rules);
  const failing = rules.find((r) => r.severity === "block" && !r.ok);
  return { body, rules, rulesVersion: RULEPACK_VERSION, regenerate: !ok && !alreadyRegenerated, regenerateNote: failing?.detail ?? null };
}

function tryParse(s: string): unknown {
  try {
    return JSON.parse(s.replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return null;
  }
}

/** Versions are immutable: a save with a stale base answers 409. Returns the next version number. */
export function nextVersion(current: number, base: number): number {
  if (base !== current) throw new ScriptError(409, "stale", `This script changed since you opened it (now version ${current}). Reload to see it.`);
  return current + 1;
}

/** Pairwise hook judge: 2 calls per pair (A then B, B then A) to cancel position bias. */
export function prepareJudge(hooks: readonly string[]) {
  if (hooks.length < 2 || hooks.length > 6) throw new ScriptError(400, "invalid_variants", "Judge 2 to 6 hook variants.");
  const calls: { round: number; system: string; user: string; json_schema: Record<string, unknown>; pair: [number, number] }[] = [];
  let round = 0;
  for (let i = 0; i < hooks.length; i++) for (let j = i + 1; j < hooks.length; j++) {
    for (const [a, b] of [[i, j], [j, i]] as const) {
      calls.push({
        round: ++round,
        pair: [a, b],
        system: "You judge which of two short-form video hooks makes a viewer keep watching. Reply strict JSON.",
        user: `HOOK A: ${hooks[a]}\nHOOK B: ${hooks[b]}\nWhich keeps more viewers past 3 seconds? Reply {"winner":"A"|"B","why":""}.`,
        json_schema: { type: "object", properties: { winner: { type: "string", enum: ["A", "B"] }, why: { type: "string" } }, required: ["winner"] },
      });
    }
  }
  return { calls };
}

/** Lean per variant: share of its comparisons won, from both orders. */
export function commitJudge(hooks: readonly string[], pairs: readonly { pair: [number, number]; json: unknown }[]): { variant: number; wins: number; comparisons: number; lean: number | null }[] {
  const wins = hooks.map(() => 0);
  const seen = hooks.map(() => 0);
  for (const p of pairs) {
    const j = (typeof p.json === "string" ? tryParse(p.json) : p.json) as { winner?: string } | null;
    if (j?.winner !== "A" && j?.winner !== "B") continue;
    const [a, b] = p.pair;
    seen[a]++;
    seen[b]++;
    wins[j.winner === "A" ? a : b]++;
  }
  return hooks.map((_, i) => ({ variant: i, wins: wins[i], comparisons: seen[i], lean: seen[i] ? wins[i] / seen[i] : null }));
}
