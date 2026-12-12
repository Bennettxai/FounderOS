import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildDb, SKIP_DB } from "../db/harness";
import { makeWorkspace } from "../db/fixtures";
import { GeminiService } from "@/modules/ai/gemini.service";
import { WorkspaceTx } from "@/modules/internal/workspace-tx";
import { analyzePosts, LAB_ANALYSIS_PROMPT_VERSION } from "@/modules/lab/analysis";

/**
 * W9 (M03 §6.3): CINTEL's `analyzed_by` defaulted to 'gpt-4o' while Gemini
 * ran. Every analysis now records the model that actually answered and the
 * prompt version; the default is gone, so a writer that forgets says null,
 * never a wrong model.
 */
describe.skipIf(SKIP_DB)("analysis provenance (W9)", () => {
  let db: Awaited<ReturnType<typeof buildDb>>;
  let W: { ws: string; fos: string };
  let posts: string[];
  let model: string | null = "gemini-2.0-flash-001";

  beforeAll(async () => {
    db = await buildDb("fos_cintel_test_provenance");
    W = await makeWorkspace(db.internal, "W");
    const c = await db.admin.query(`INSERT INTO public.creators (workspace_id, name, handle, platform, lab_kind) VALUES ($1, 'me', 'me', 'instagram', 'owned') RETURNING id`, [W.ws]);
    const p = await db.admin.query(
      `INSERT INTO public.posts (workspace_id, creator_id, platform, post_url, posted_at, caption) VALUES ($1, $2, 'instagram', 'https://x.invalid/p/1', now(), 'How I set up an agent'), ($1, $2, 'instagram', 'https://x.invalid/p/2', now(), '') RETURNING id`,
      [W.ws, c.rows[0].id],
    );
    posts = p.rows.map((r) => r.id);
    vi.stubGlobal("fetch", async (url: string) => {
      if (!String(url).includes("generativelanguage")) return new Response("no", { status: 404 });
      const args = { overall_sentiment: "positive", sentiment_score: 0.5, hook_style: "question", topics: ["agents"], key_insights: ["x"], content_type_classification: "tutorial", primary_content_format: "Screen recording" };
      return new Response(JSON.stringify({ ...(model ? { model } : {}), choices: [{ message: { content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "extract_analysis", arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }), { status: 200 });
    });
  }, 90_000);
  afterAll(async () => {
    vi.unstubAllGlobals();
    await db?.close();
  });

  const gemini = (env: Record<string, string>) => new GeminiService({ get: (k: string) => env[k] } as never, {} as never);
  const row = async () => (await db.admin.query(`SELECT analyzed_by, prompt_version, format, word_count FROM public.content_analysis WHERE post_id = $1`, [posts[0]])).rows[0];

  it("the 'gpt-4o' column default is gone", async () => {
    const d = await db.admin.query(`SELECT column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'content_analysis' AND column_name = 'analyzed_by'`);
    expect(d.rows[0].column_default).toBeNull();
  });

  it("an analysis records the model that answered and the prompt version; empty posts are skipped, not guessed", async () => {
    const tx = new WorkspaceTx().usePool(db.internal);
    const out = await tx.run(W.ws, (c) => analyzePosts(c, gemini({ GEMINI_API_KEY: "g".repeat(30) }), null, posts));
    expect(out).toEqual({ analyzed: 1, skipped: 1, notConfigured: false });
    expect(await row()).toMatchObject({ analyzed_by: "gemini-2.0-flash-001", prompt_version: LAB_ANALYSIS_PROMPT_VERSION, format: "Screen recording" });
    expect((await db.admin.query(`SELECT count(*)::int AS n FROM public.content_analysis WHERE post_id = $1`, [posts[1]])).rows[0].n).toBe(0);
  });

  it("a reply without a model id falls back to the configured model, and a re-analysis overwrites both fields", async () => {
    model = null;
    const tx = new WorkspaceTx().usePool(db.internal);
    await tx.run(W.ws, (c) => analyzePosts(c, gemini({ GEMINI_API_KEY: "g".repeat(30), GEMINI_MODEL: "gemini-2.5-flash" }), null, [posts[0]]));
    const r = await row();
    expect(r.analyzed_by).toBe("gemini-2.5-flash");
    expect(r.analyzed_by).not.toBe("gpt-4o");
    expect(r.prompt_version).toBe(LAB_ANALYSIS_PROMPT_VERSION);
  });

  it("without a Gemini key nothing is written and the outcome says not configured", async () => {
    await db.admin.query(`DELETE FROM public.content_analysis`);
    const tx = new WorkspaceTx().usePool(db.internal);
    const out = await tx.run(W.ws, (c) => analyzePosts(c, gemini({}), null, posts));
    expect(out).toEqual({ analyzed: 0, skipped: 2, notConfigured: true });
    expect((await db.admin.query(`SELECT count(*)::int AS n FROM public.content_analysis`)).rows[0].n).toBe(0);
  });
});
