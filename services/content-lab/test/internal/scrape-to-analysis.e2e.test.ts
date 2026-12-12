import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { buildDb, SKIP_DB } from "../db/harness";
import { MemoryBoss } from "../db/boss";
import { fakeApify, igItems, makeWorkspace } from "../db/fixtures";
import { headers, internalApp, type SentJob } from "./app";
import { RunExecutor } from "@/modules/lab/runs/executor";
import { ApifyService } from "@/modules/scraping/apify.service";
import { GeminiService } from "@/modules/ai/gemini.service";
import { AnalysisWorker } from "@/modules/ai/analysis.worker";
import { WorkspaceTx } from "@/modules/internal/workspace-tx";
import { analyzePosts, LAB_ANALYSIS_PROMPT_VERSION } from "@/modules/lab/analysis";
import { recompute } from "@/modules/lab/jobs";
import { labHooks } from "@/modules/lab/hooks";
import { QUEUE_NAMES } from "@/config/constants";

/**
 * W2, W3, W9 (M03-S05): a scrape leads to analysis leads to measures with no
 * manual step. Fake Apify, fake Gemini; the queues run in memory exactly as
 * pg-boss routes them (lab-run -> analysis -> lab-measure -> insights).
 */
describe.skipIf(SKIP_DB)("scrape to analysis to measures (e2e) on local Postgres", () => {
  let db: Awaited<ReturnType<typeof buildDb>>;
  let app: NestFastifyApplication;
  let W: { ws: string; fos: string };
  const sent: SentJob[] = [];
  const prompts: string[] = [];

  beforeAll(async () => {
    db = await buildDb("fos_cintel_test_e2e");
    app = await internalApp({ pool: db.internal, sent });
    W = await makeWorkspace(db.internal, "W");
    await app.inject({ method: "POST", url: "/internal/v1/sources", headers: headers(W.ws, W.fos), payload: { platform: "instagram", handle: "me", kind: "owned" } });
    await app.inject({ method: "POST", url: "/internal/v1/sources", headers: headers(W.ws, W.fos), payload: { platform: "instagram", handle: "them", kind: "tracked" } });
  }, 90_000);
  afterAll(async () => {
    vi.unstubAllGlobals();
    await app?.close();
    await db?.close();
  });

  it("one Go-started run fills content_analysis, lab_measures and the outbox, then sends insights", async () => {
    // Gemini, faked at the HTTP edge: one tool call per post, with token counts.
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (!String(url).includes("generativelanguage")) return new Response("no", { status: 404 });
      const body = JSON.parse(String(init.body));
      prompts.push(body.messages.map((m: { content: string }) => m.content).join("\n"));
      const args = { overall_sentiment: "positive", sentiment_score: 0.6, hook_style: "question", hook_text: "What if", topics: ["agents"], key_insights: ["x"], content_type_classification: "tutorial", primary_content_format: "Screen recording" };
      return new Response(JSON.stringify({ model: "gemini-2.0-flash-001", choices: [{ message: { content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "extract_analysis", arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 210, completion_tokens: 64 } }), { status: 200 });
    });
    const env: Record<string, string> = { GEMINI_API_KEY: "g".repeat(30), FOS_MODE: "1" };
    const gemini = new GeminiService({ get: (k: string) => env[k] } as never, {} as never);
    const tx = new WorkspaceTx().usePool(db.internal);
    const boss = new MemoryBoss();
    const apify = new ApifyService({ get: () => "install-token" } as never);
    apify.fetchImpl = fakeApify({ "apify/instagram-post-scraper": (input) => igItems(String((input.username as string[])[0]), 8, 2000) }, 0.03).fetch;
    apify.pollMs = 1;
    const exec = new RunExecutor(tx, apify, boss);
    labHooks.analyze = (ws, run, ids) => tx.run(ws, (c) => analyzePosts(c, gemini, run, ids));
    const worker = new AnalysisWorker({} as never, gemini, boss);
    await boss.work(QUEUE_NAMES.LAB_RUN, {}, async (j: { data: Record<string, unknown> }) => exec.execute(String(j.data.workspace_id), String(j.data.run_id)));
    await boss.work(QUEUE_NAMES.ANALYSIS, {}, async (j: { data: Record<string, unknown> }) => worker.processJob(j.data as never));
    await boss.work(QUEUE_NAMES.LAB_MEASURE, {}, async (j: { data: Record<string, unknown> }) => recompute(tx, boss, String(j.data.workspace_id)));
    await boss.work(QUEUE_NAMES.LAB_PLAYBOOK, {}, async () => undefined);
    await boss.work(QUEUE_NAMES.INSIGHTS, {}, async () => undefined);

    // The only call is Go's POST /internal/v1/runs; the in-memory boss takes the job.
    const r = await app.inject({ method: "POST", url: "/internal/v1/runs", headers: headers(W.ws, W.fos), payload: { fos_run_id: crypto.randomUUID(), line: "apify.sync", kind: "sync", reservation_id: crypto.randomUUID(), max_usd: 3 } });
    expect(r.statusCode).toBe(202);
    const job = sent.find((s) => s.queue === QUEUE_NAMES.LAB_RUN)!;
    await boss.send(job.queue, job.data);
    const ran = await boss.drain();
    expect(ran[0]).toBe("lab-run");
    expect(ran).toContain("analysis");
    expect(ran).toContain("lab-measure");
    expect(ran).toContain("insights");

    const analyses = await db.admin.query(`SELECT analyzed_by, prompt_version, format FROM public.content_analysis`);
    // 8 posts per source, two sources.
    expect(analyses.rowCount).toBe(16);
    // W9: the real model id and the prompt version, never the 'gpt-4o' default.
    expect(new Set(analyses.rows.map((x) => x.analyzed_by))).toEqual(new Set(["gemini-2.0-flash-001"]));
    expect(analyses.rows.every((x) => x.prompt_version === LAB_ANALYSIS_PROMPT_VERSION && x.format === "Screen recording")).toBe(true);
    // The analysis batches were 25 posts or fewer and carried the run id.
    const batches = boss.sent.filter((s) => s.queue === "analysis");
    expect(batches.every((b) => (b.data.post_ids as string[]).length <= 25 && b.data.run_id === r.json().run_id)).toBe(true);
    // Leakage guard 6.3: no outcome counts in the analysis prompt.
    expect(prompts.some((p) => /Views:|Likes:|Comments:/.test(p))).toBe(false);
    const measures = await db.admin.query(`SELECT count(*)::int AS n FROM public.lab_measures`);
    expect(measures.rows[0].n).toBe(16);
    const outbox = await db.admin.query(`SELECT kind, count(*)::int AS n, sum(tokens_in)::int AS tin FROM public.usage_outbox GROUP BY kind ORDER BY kind`);
    expect(outbox.rows).toEqual([{ kind: "apify", n: 2, tin: null }, { kind: "llm", n: 16, tin: 16 * 210 }]);
    // W10: the IG likesCount -1 read is null, not -1 or 0.
    expect((await db.admin.query(`SELECT count(*)::int AS n FROM public.post_metrics WHERE likes IS NULL`)).rows[0].n).toBe(2);
    expect((await db.admin.query(`SELECT count(*)::int AS n FROM public.post_metrics WHERE saves IS NOT NULL`)).rows[0].n).toBe(0);
  });

  it("W12: a creator snapshot is written with each scrape", async () => {
    const s = await db.admin.query(`SELECT count(*)::int AS n, max(followers)::int AS f FROM public.creator_snapshots`);
    expect(s.rows[0]).toEqual({ n: 2, f: 12000 });
  });
});
