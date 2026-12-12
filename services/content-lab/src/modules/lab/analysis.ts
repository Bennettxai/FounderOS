import { BASIC_TOOLS, TOOL_CHOICE } from "../ai/prompts/analysis-tools";
import type { GeminiService } from "../ai/gemini.service";
import { GeminiNotConfiguredError } from "../ai/gemini.service";
import { isDemoWorkspace } from "../internal/demo-workspace";
import type { Tx } from "../internal/workspace-tx";
import { writeOutbox } from "./store/lab.store";

/**
 * Per-post analysis for FounderOS runs (W2, W9, §6.7): Gemini stays in the
 * fork on the install key, inside the run's reservation, and reports tokens
 * through the outbox. The prompt carries the caption and transcript only:
 * outcome cues (views, likes, comments) never enter it (leakage guard 6.3).
 */
export const LAB_ANALYSIS_PROMPT_VERSION = "lab-analysis-v1";
export const LAB_ANALYSIS_SYSTEM = "You are a content analyst. Classify a short-form post from its words only. You never see how it performed.";

export function labAnalysisPrompt(p: { platform: string; content_type: string | null; caption: string; transcript: string | null }): string {
  const parts = [`Platform: ${p.platform}`, `Content type: ${p.content_type ?? "unknown"}`, `CAPTION: ${p.caption.slice(0, 2000)}`];
  if (p.transcript) parts.push(`TRANSCRIPT: ${p.transcript.slice(0, 5000)}`);
  return `${parts.join("\n")}\n\nExtract sentiment, hook style, topics, the content format and key insights using the extract_analysis function.`;
}

export type AnalysisOutcome = { analyzed: number; skipped: number; notConfigured: boolean };

export async function analyzePosts(tx: Tx, gemini: GeminiService, runId: string | null, postIds: readonly string[]): Promise<AnalysisOutcome> {
  // W12-16: the demo workspace never calls a model.
  if (await isDemoWorkspace(tx)) return { analyzed: 0, skipped: postIds.length, notConfigured: false };
  if (!gemini.configured()) return { analyzed: 0, skipped: postIds.length, notConfigured: true };
  const r = await tx.query(`SELECT id, platform::text AS platform, content_type::text AS content_type, caption, transcript FROM public.posts WHERE id = ANY($1::uuid[])`, [postIds]);
  let analyzed = 0;
  let skipped = 0;
  for (const p of r.rows) {
    if (!(p.caption ?? "").trim() && !(p.transcript ?? "").trim()) {
      skipped++;
      continue;
    }
    let res;
    try {
      res = await gemini.generateWithTools([{ role: "user", content: labAnalysisPrompt(p) }], BASIC_TOOLS as never, LAB_ANALYSIS_SYSTEM, TOOL_CHOICE as never, {});
    } catch (e) {
      if (e instanceof GeminiNotConfiguredError) return { analyzed, skipped: skipped + r.rows.length - analyzed, notConfigured: true };
      throw e;
    }
    await writeOutbox(tx, { run_id: runId, kind: "llm", provider: "gemini", model: res.model ?? gemini.modelId(), quantity: (res.usage?.tokens_in ?? 0) + (res.usage?.tokens_out ?? 0), unit: "token", cost_usd: null, tokens_in: res.usage?.tokens_in ?? null, tokens_out: res.usage?.tokens_out ?? null, provider_ref: `analysis:${p.id}` });
    const call = res.tool_calls?.[0];
    if (!call) {
      skipped++;
      continue;
    }
    let a: Record<string, unknown>;
    try {
      a = JSON.parse(call.function.arguments) as Record<string, unknown>;
    } catch {
      skipped++;
      continue;
    }
    const words = `${p.caption ?? ""} ${p.transcript ?? ""}`.trim().split(/\s+/).filter(Boolean).length;
    await tx.query(
      `INSERT INTO public.content_analysis (post_id, overall_sentiment, sentiment_score, hook_style, hook_text, topics, key_insights, content_type_classification,
         analyzed_at, analyzed_by, prompt_version, word_count, format, hook_form)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now(), $9, $10, $11, $12, $13)
       ON CONFLICT (post_id) DO UPDATE SET overall_sentiment = EXCLUDED.overall_sentiment, hook_style = EXCLUDED.hook_style, topics = EXCLUDED.topics,
         analyzed_at = now(), analyzed_by = EXCLUDED.analyzed_by, prompt_version = EXCLUDED.prompt_version, word_count = EXCLUDED.word_count, format = EXCLUDED.format, hook_form = EXCLUDED.hook_form`,
      [p.id, a["overall_sentiment"] ?? null, a["sentiment_score"] ?? null, a["hook_style"] ?? null, a["hook_text"] ?? null, JSON.stringify(a["topics"] ?? []), JSON.stringify(a["key_insights"] ?? []),
        a["content_type_classification"] ?? null, res.model ?? gemini.modelId(), LAB_ANALYSIS_PROMPT_VERSION, words, a["primary_content_format"] ?? a["content_type_classification"] ?? null, a["hook_style"] ?? null],
    );
    analyzed++;
  }
  return { analyzed, skipped, notConfigured: false };
}
