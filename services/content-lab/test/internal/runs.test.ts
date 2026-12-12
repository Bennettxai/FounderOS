import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { buildDb, SKIP_DB } from "../db/harness";
import { fakeApify, igItems, makeWorkspace } from "../db/fixtures";
import { headers, internalApp, type SentJob } from "./app";
import { RunExecutor } from "@/modules/lab/runs/executor";
import { ApifyService } from "@/modules/scraping/apify.service";
import { WorkspaceTx } from "@/modules/internal/workspace-tx";

describe.skipIf(SKIP_DB)("runs (M03-S06) on local Postgres", () => {
  let db: Awaited<ReturnType<typeof buildDb>>;
  let app: NestFastifyApplication;
  let W: { ws: string; fos: string };
  const sent: SentJob[] = [];
  const h = () => headers(W.ws, W.fos);

  beforeAll(async () => {
    db = await buildDb("fos_cintel_test_runs");
    app = await internalApp({ pool: db.internal, sent });
    W = await makeWorkspace(db.internal, "W");
    await app.inject({ method: "POST", url: "/internal/v1/sources", headers: h(), payload: { platform: "instagram", handle: "me", kind: "owned" } });
    await app.inject({ method: "POST", url: "/internal/v1/sources", headers: h(), payload: { platform: "tiktok", handle: "them", kind: "tracked" } });
  }, 90_000);
  afterAll(async () => {
    await app?.close();
    await db?.close();
  });

  it("plan has no side effects and prices from the published table", async () => {
    const before = await db.admin.query(`SELECT (SELECT count(*) FROM public.lab_runs) + (SELECT count(*) FROM public.usage_outbox) AS n`);
    const r = await app.inject({ method: "POST", url: "/internal/v1/runs/plan", headers: h(), payload: { line: "apify.sync", kind: "sync" } });
    expect(r.statusCode).toBe(200);
    const p = r.json();
    expect(p.items).toBe(60);
    // 30 Instagram at $2.70 / 1,000 plus 30 TikTok at $3.70 / 1,000 plus one $0.001 start.
    expect(p.est_usd.point).toBeCloseTo(0.081 + 0.111 + 0.001, 4);
    expect(p.est_usd.low).toBeLessThan(p.est_usd.point);
    expect(p.est_usd.high).toBeGreaterThan(p.est_usd.point);
    const after = await db.admin.query(`SELECT (SELECT count(*) FROM public.lab_runs) + (SELECT count(*) FROM public.usage_outbox) AS n`);
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it("a costed run without a reservation answers 409 no_reservation", async () => {
    const r = await app.inject({ method: "POST", url: "/internal/v1/runs", headers: h(), payload: { fos_run_id: crypto.randomUUID(), line: "apify.sync", kind: "sync", max_usd: 3 } });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("no_reservation");
  });

  it("start queues once per fos_run_id, progress rows advance, the key is never stored", async () => {
    const fosRun = crypto.randomUUID();
    const body = { fos_run_id: fosRun, line: "apify.sync", kind: "sync", reservation_id: crypto.randomUUID(), max_usd: 3, credentials: { apify_token: "apify_api_WORKSPACEKEY123" } };
    const r = await app.inject({ method: "POST", url: "/internal/v1/runs", headers: h(), payload: body });
    expect(r.statusCode).toBe(202);
    const again = await app.inject({ method: "POST", url: "/internal/v1/runs", headers: h(), payload: body });
    expect(again.json().run_id).toBe(r.json().run_id);
    expect(sent.filter((s) => s.queue === "lab-run")).toHaveLength(1);
    const apify = new ApifyService({ get: () => undefined } as never);
    const fake = fakeApify({ "apify/instagram-post-scraper": igItems("me", 6, 1000), "clockworks/tiktok-scraper": [] }, 0.02);
    apify.fetchImpl = fake.fetch;
    apify.pollMs = 1;
    const tx = new WorkspaceTx().usePool(db.internal);
    const done = await new RunExecutor(tx, apify, undefined).execute(W.ws, r.json().run_id);
    expect(done?.state).toBe("done");
    expect(done?.progress_json.rows.map((x) => [x.platform, x.state, x.done])).toEqual([["instagram", "done", 6], ["tiktok", "done", 0]]);
    expect(done?.actual_usd).toBeCloseTo(0.04, 6);
    // The workspace key went to Apify as the bearer token and nowhere else.
    const dump = JSON.stringify((await db.admin.query(`SELECT * FROM public.lab_runs`)).rows) + JSON.stringify((await db.admin.query(`SELECT * FROM public.usage_outbox`)).rows);
    expect(dump).not.toContain("WORKSPACEKEY");
    expect(fake.calls[0].url).toContain("maxTotalChargeUsd=3");
    const g = await app.inject({ method: "GET", url: `/internal/v1/runs/${r.json().run_id}`, headers: h() });
    expect(g.json()).toMatchObject({ state: "done", actual_source: "apify_run" });
  });

  it("stop aborts a queued run; stopping again is 409", async () => {
    const r = await app.inject({ method: "POST", url: "/internal/v1/runs", headers: h(), payload: { fos_run_id: crypto.randomUUID(), line: "apify.sync", kind: "sync", reservation_id: crypto.randomUUID(), max_usd: 1 } });
    const s = await app.inject({ method: "POST", url: `/internal/v1/runs/${r.json().run_id}/stop`, headers: h() });
    expect(s.json()).toEqual({ state: "stopped" });
    expect((await app.inject({ method: "POST", url: `/internal/v1/runs/${r.json().run_id}/stop`, headers: h() })).statusCode).toBe(409);
  });

  it("money jobs answer 409 scheduled_by_founderos; free jobs switch", async () => {
    expect((await app.inject({ method: "PUT", url: "/internal/v1/schedule/sync", headers: h(), payload: { enabled: false } })).json().error.code).toBe("scheduled_by_founderos");
    const ok = await app.inject({ method: "PUT", url: "/internal/v1/schedule/lab-radar", headers: h(), payload: { enabled: false } });
    expect(ok.json()).toMatchObject({ job: "lab-radar", enabled: false });
    const due = await app.inject({ method: "GET", url: "/internal/v1/schedule/due?now=2026-11-23T05:00:00Z", headers: h() });
    expect(due.json().items.map((x: { job: string }) => x.job)).toContain("sync");
  });
});
