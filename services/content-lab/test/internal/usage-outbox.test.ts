import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { buildDb, SKIP_DB } from "../db/harness";
import { fakeApify, igItems, makeWorkspace } from "../db/fixtures";
import { headers, internalApp } from "./app";
import { RunExecutor } from "@/modules/lab/runs/executor";
import { ApifyService } from "@/modules/scraping/apify.service";
import { WorkspaceTx } from "@/modules/internal/workspace-tx";
import { consumeCredit } from "@/shared/utils/credit-utils";

describe.skipIf(SKIP_DB)("usage outbox (M03-S17, W14) on local Postgres", () => {
  let db: Awaited<ReturnType<typeof buildDb>>;
  let app: NestFastifyApplication;
  let W: { ws: string; fos: string };
  beforeAll(async () => {
    db = await buildDb("fos_cintel_test_outbox");
    app = await internalApp({ pool: db.internal });
    W = await makeWorkspace(db.internal, "W");
    await app.inject({ method: "POST", url: "/internal/v1/sources", headers: headers(W.ws, W.fos), payload: { platform: "instagram", handle: "me", kind: "owned" } });
  }, 90_000);
  afterAll(async () => {
    await app?.close();
    await db?.close();
  });

  it("a fake run writes outbox rows, the pull pages them, ack marks them, and no CINTEL credit moves", async () => {
    const r = await app.inject({ method: "POST", url: "/internal/v1/runs", headers: headers(W.ws, W.fos), payload: { fos_run_id: crypto.randomUUID(), line: "apify.sync", kind: "sync", reservation_id: crypto.randomUUID(), max_usd: 3 } });
    const apify = new ApifyService({ get: () => "install_token_value" } as never);
    apify.fetchImpl = fakeApify({ "apify/instagram-post-scraper": igItems("me", 4, 500) }, 0.011).fetch;
    apify.pollMs = 1;
    await new RunExecutor(new WorkspaceTx().usePool(db.internal), apify, undefined).execute(W.ws, r.json().run_id);
    const page = (await app.inject({ method: "GET", url: "/internal/v1/usage?after=0", headers: headers(W.ws, W.fos) })).json();
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ kind: "apify", provider: "apify", unit: "item", quantity: 4, cost_usd: 0.011, run_id: r.json().run_id });
    expect(page.items[0].provider_ref).toMatch(/^apify:run\d+$/);
    expect((await app.inject({ method: "GET", url: `/internal/v1/usage?after=${page.last_id}`, headers: headers(W.ws, W.fos) })).json().items).toEqual([]);
    expect((await app.inject({ method: "POST", url: "/internal/v1/usage/ack", headers: headers(W.ws, W.fos), payload: { through_id: page.last_id } })).statusCode).toBe(204);
    expect((await db.admin.query(`SELECT count(*)::int AS n FROM public.usage_outbox WHERE acked_at IS NOT NULL`)).rows[0].n).toBe(1);
    expect((await db.admin.query(`SELECT count(*)::int AS n FROM public.credit_transactions`)).rows[0].n).toBe(0);
    expect((await db.admin.query(`SELECT count(*)::int AS n FROM public.usage_records`)).rows[0].n).toBe(0);
  });

  it("consumeCredit allows a FounderOS workspace and writes nothing (W14)", async () => {
    const calls: string[] = [];
    const supa = {
      from: (t: string) => ({ select: () => ({ eq: () => ({ single: async () => ({ data: t === "workspaces" ? { settings: { founderos_workspace_id: W.fos } } : null, error: null }) }) }) }),
      rpc: async (fn: string) => (calls.push(fn), { data: false, error: null }),
    };
    expect(await consumeCredit(supa as never, W.ws, "analysis", 1)).toEqual({ allowed: true });
    expect(calls).toEqual([]);
  });
});
