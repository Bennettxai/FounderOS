import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { buildDb, SKIP_DB } from "./db/harness";
import { fakeApify, igItems, makeWorkspace } from "./db/fixtures";
import { headers, internalApp, type SentJob } from "./internal/app";
import { GeminiService } from "@/modules/ai/gemini.service";
import { DemoEgressError, demoApifyFetch, demoWorkspaceIds } from "@/modules/internal/demo-workspace";
import { importDemoWorld, type DemoWorld } from "@/modules/internal/demo-world";
import { WorkspaceTx } from "@/modules/internal/workspace-tx";
import { analyzePosts } from "@/modules/lab/analysis";
import { radarDaily, radarHourly } from "@/modules/lab/radar/tick";
import type { Http } from "@/modules/lab/radar/fetch";
import { RunExecutor } from "@/modules/lab/runs/executor";
import { ApifyService } from "@/modules/scraping/apify.service";

/**
 * W12-16, the fork's side: a demo workspace's Content Lab never calls a
 * provider (Apify, Gemini, speech to text, the Radar's public sources),
 * whatever keys the service has; the world import is idempotent and marks
 * the workspace for good. The real workspace next to it is the control: the
 * same calls reach the (fake) providers there.
 */
const day = (n: number) => new Date(Date.UTC(2026, 10, 24) - n * 86_400_000).toISOString();

function world(): DemoWorld {
  const accounts: DemoWorld["accounts"] = [
    { platform: "instagram", handle: "@pinecrest.studio", label: "Pinecrest Studio", kind: "owned", followers: 20734 },
    { platform: "tiktok", handle: "pinecreststudio", label: "Pinecrest", kind: "owned", followers: 20583 },
    { platform: "instagram", handle: "thelocalgrowthlab", label: "Dana Whitcombe", kind: "tracked", followers: 48210 },
  ];
  const posts: DemoWorld["posts"] = Array.from({ length: 12 }, (_, i) => ({
    platform: i % 2 ? ("tiktok" as const) : ("instagram" as const),
    handle: i % 2 ? "pinecreststudio" : "pinecrest.studio",
    url: `https://pinecrest.studio/posts/${i + 1}`,
    caption: `How a local business booked ${10 + i} more calls a month`,
    posted_at: day(30 - i * 2),
    reads: [1, 7].map((age) => ({ at: new Date(Date.parse(day(30 - i * 2)) + age * 86_400_000).toISOString(), views: 1000 * age + i * 37, likes: 40 * age, comments: 3 * age, shares: age, saves: 2 * age })),
  }));
  return { accounts, posts };
}

describe.skipIf(SKIP_DB)("demo workspace (W12-16) on local Postgres", () => {
  let db: Awaited<ReturnType<typeof buildDb>>;
  let app: NestFastifyApplication;
  let tx: WorkspaceTx;
  let D: { ws: string; fos: string };
  let R: { ws: string; fos: string };
  const sent: SentJob[] = [];
  // Every request anything in the process makes; the demo workspace's must stay empty.
  const egress: string[] = [];

  beforeAll(async () => {
    db = await buildDb("fos_cintel_test_demo");
    app = await internalApp({ pool: db.internal, sent });
    tx = new WorkspaceTx().usePool(db.internal);
    D = await makeWorkspace(db.internal, "Pinecrest");
    R = await makeWorkspace(db.internal, "Real");
    vi.stubGlobal("fetch", async (url: string | URL | Request) => {
      egress.push(String(url instanceof Request ? url.url : url));
      return new Response("refused in tests", { status: 599 });
    });
  }, 90_000);
  afterAll(async () => {
    vi.unstubAllGlobals();
    await app?.close();
    await db?.close();
  });

  const counts = async (ws: string) =>
    (
      await db.admin.query<{ creators: number; posts: number; reads: number }>(
        `SELECT (SELECT count(*)::int FROM public.creators WHERE workspace_id = $1) AS creators, (SELECT count(*)::int FROM public.posts WHERE workspace_id = $1) AS posts,
                (SELECT count(*)::int FROM public.post_metrics WHERE workspace_id = $1) AS reads`,
        [ws],
      )
    ).rows[0];

  it("world import is idempotent", async () => {
    const first = await importDemoWorld(tx, D.fos, world());
    expect(first).toEqual({ workspace: D.ws, accounts: 3, posts: 12, reads: 24 });
    const after1 = await counts(D.ws);
    const second = await importDemoWorld(tx, D.fos, world());
    expect(second).toEqual({ workspace: D.ws, accounts: 3, posts: 12, reads: 0 });
    expect(await counts(D.ws)).toEqual(after1);
    expect(after1).toEqual({ creators: 3, posts: 12, reads: 24 });
    // Marked for good, and only that workspace; the real one is untouched.
    expect([...(await demoWorkspaceIds(tx))]).toEqual([D.ws]);
    expect(await counts(R.ws)).toEqual({ creators: 0, posts: 0, reads: 0 });
    await expect(db.admin.query(`UPDATE public.workspaces SET settings = settings - 'founderos_demo' WHERE id = $1`, [D.ws])).rejects.toThrow(/stays a demo workspace/);
    // An unknown FounderOS workspace, or a post for an account outside the world, is refused.
    await expect(importDemoWorld(tx, crypto.randomUUID(), world())).rejects.toMatchObject({ status: 404 });
    const bad = world();
    bad.posts[0]!.handle = "someoneelse";
    await expect(importDemoWorld(tx, D.fos, bad)).rejects.toMatchObject({ status: 400 });
    // The Lab reads the imported world like any other.
    const src = await app.inject({ method: "GET", url: "/internal/v1/sources", headers: headers(D.ws, D.fos) });
    expect(src.json().items.map((s: { handle: string; kind: string }) => `${s.handle}:${s.kind}`).sort()).toEqual(["pinecrest.studio:owned", "pinecreststudio:owned", "thelocalgrowthlab:tracked"]);
  });

  it("demo workspace never calls providers", async () => {
    egress.length = 0;
    // The service has every key, so a real workspace would call out.
    const apify = new ApifyService({ get: () => "apify_api_CANARYKEY000000" } as never);
    const seen = fakeApify({ "apify/instagram-post-scraper": (input) => igItems(String((input.username as string[] | undefined)?.[0] ?? "x"), 4, 1000), "clockworks/tiktok-scraper": [] }, 0.02);
    apify.fetchImpl = seen.fetch;
    apify.pollMs = 1;
    const exec = new RunExecutor(tx, apify, undefined);
    const start = (w: { ws: string; fos: string }, kind = "sync") =>
      app.inject({ method: "POST", url: "/internal/v1/runs", headers: headers(w.ws, w.fos), payload: { fos_run_id: crypto.randomUUID(), line: "apify.sync", kind, reservation_id: crypto.randomUUID(), max_usd: 3, credentials: { apify_token: "apify_api_WORKSPACEKEY123" } } });

    // A sync in the demo workspace completes, at no charge, on the local Apify.
    const run = await start(D);
    expect(run.statusCode, run.body).toBe(202);
    const done = await exec.execute(D.ws, run.json().run_id);
    expect(done?.state).toBe("done");
    expect(done?.actual_usd ?? 0).toBe(0);
    expect(seen.calls).toEqual([]);
    expect(await counts(D.ws)).toEqual({ creators: 3, posts: 12, reads: 24 });

    // Analysis: no model call.
    const env: Record<string, string> = { GEMINI_API_KEY: "g".repeat(30), FOS_MODE: "1" };
    const gemini = new GeminiService({ get: (k: string) => env[k] } as never, {} as never);
    const ids = (await db.admin.query<{ id: string }>(`SELECT id FROM public.posts WHERE workspace_id = $1`, [D.ws])).rows.map((r) => r.id);
    const a = await tx.run(D.ws, (c) => analyzePosts(c, gemini, null, ids));
    expect(a).toEqual({ analyzed: 0, skipped: 12, notConfigured: false });

    // The Radar: with only the demo workspace there is nothing to fetch.
    const http = vi.fn<Http>(async () => new Response("[]", { status: 200 }));
    const radarEnv = { contactUrl: "https://pinecrest.studio/contact", rsshubUrl: null, githubToken: "ghp_canary", productHuntToken: "ph_canary" };
    expect(await radarHourly(tx, http, radarEnv, new Date(), [D.ws])).toEqual({});
    expect((await radarDaily(tx, http, radarEnv, new Date(), [D.ws])).classified).toBe(0);
    expect(http).not.toHaveBeenCalled();

    // The local Apify refuses anything that isn't its own run API.
    await expect(demoApifyFetch()("https://api.apify.com/v2/users/me")).rejects.toBeInstanceOf(DemoEgressError);
    expect(egress).toEqual([]);

    // The control: the same sync in the real workspace reaches Apify with its key.
    await app.inject({ method: "POST", url: "/internal/v1/sources", headers: headers(R.ws, R.fos), payload: { platform: "instagram", handle: "me", kind: "owned" } });
    const real = await start(R);
    expect((await exec.execute(R.ws, real.json().run_id))?.state).toBe("done");
    expect(seen.calls.length).toBeGreaterThan(0);
    expect(egress).toEqual([]);
  });
});
