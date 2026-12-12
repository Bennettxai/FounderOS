import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildDb, SKIP_DB } from "../db/harness";
import { makeWorkspace } from "../db/fixtures";
import { pickProvider, SttService, type SttProvider } from "@/modules/lab/transcribe/stt";
import { WorkspaceTx } from "@/modules/internal/workspace-tx";

describe("STT provider choice (M03 §6.4 M3, §11 Q3)", () => {
  it("openai when its key exists, else gemini, else not set up", () => {
    expect(pickProvider({ OPENAI_API_KEY: "o" })?.name).toBe("openai");
    expect(pickProvider({ GEMINI_API_KEY: "g" })?.name).toBe("gemini");
    expect(pickProvider({ OPENAI_API_KEY: "o", GEMINI_API_KEY: "g", LAB_STT_PROVIDER: "gemini" })?.name).toBe("gemini");
    expect(pickProvider({})).toBeNull();
  });
});

describe.skipIf(SKIP_DB)("STT with the fake provider (M03-S10) on local Postgres", () => {
  let db: Awaited<ReturnType<typeof buildDb>>;
  beforeAll(async () => {
    db = await buildDb("fos_cintel_test_stt");
  }, 90_000);
  afterAll(async () => db?.close());

  it("writes text, words, duration and one outbox row per file; TikTok is skipped", async () => {
    const W = await makeWorkspace(db.internal, "W");
    const c = (await db.admin.query(`INSERT INTO public.creators (workspace_id, name, handle, platform, lab_kind) VALUES ($1, 'me', 'me', 'instagram', 'owned') RETURNING id`, [W.ws])).rows[0].id;
    const ig = (await db.admin.query(`INSERT INTO public.posts (workspace_id, creator_id, platform, post_url, media_url, duration_seconds, posted_at) VALUES ($1, $2, 'instagram', 'https://x.invalid/r1', 'https://cdn.invalid/r1.mp4', 60, now()) RETURNING id`, [W.ws, c])).rows[0].id;
    const tt = (await db.admin.query(`INSERT INTO public.posts (workspace_id, creator_id, platform, post_url, media_url, posted_at) VALUES ($1, $2, 'tiktok', 'https://x.invalid/t1', 'https://cdn.invalid/t1.mp4', now()) RETURNING id`, [W.ws, c])).rows[0].id;
    const fake: SttProvider = { name: "fake", transcribe: async () => ({ text: "I built an agent that answers my email in four seconds", language: "en", durationS: 60, model: "fake-stt" }) };
    const svc = new SttService(new WorkspaceTx().usePool(db.internal), fake, 0.006, async () => new ArrayBuffer(8));
    const out = await svc.transcribeRun(W.ws, null, [ig, tt]);
    expect(out).toEqual({ done: 1, costUsd: 0.006 });
    const t = await db.admin.query(`SELECT words, duration_s::float8 AS d, provider FROM public.lab_transcripts`);
    expect(t.rows).toEqual([{ words: 11, d: 60, provider: "fake" }]);
    expect((await db.admin.query(`SELECT transcript FROM public.posts WHERE id = $1`, [ig])).rows[0].transcript).toMatch(/^I built/);
    const o = await db.admin.query(`SELECT kind, unit, quantity::float8 AS q, cost_usd::float8 AS c FROM public.usage_outbox`);
    expect(o.rows).toEqual([{ kind: "stt", unit: "minute", q: 1, c: 0.006 }]);
  });

  it("no provider answers not_configured", async () => {
    const svc = new SttService(new WorkspaceTx().usePool(db.internal), null, 0.006);
    expect(svc.state()).toBe("not_configured");
    await expect(svc.transcribeRun("00000000-0000-0000-0000-000000000000", null, ["x"])).rejects.toMatchObject({ status: 503, code: "not_configured" });
  });
});
