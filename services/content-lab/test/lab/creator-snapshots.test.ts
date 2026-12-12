import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { buildDb, SKIP_DB } from "../db/harness";
import { fakeApify, igItems, makeWorkspace } from "../db/fixtures";
import { headers, internalApp } from "../internal/app";
import { WorkspaceTx } from "@/modules/internal/workspace-tx";
import { RunExecutor } from "@/modules/lab/runs/executor";
import * as store from "@/modules/lab/store/lab.store";
import { ApifyService } from "@/modules/scraping/apify.service";

/**
 * W12 (M03 §6.3, M2): CINTEL overwrote `creators.follower_count` on every
 * scrape (GladOS G5), so followers as of posting were lost. Every scrape now
 * writes a `creator_snapshots` row before the overwrite; the history is what
 * the EB prior reads.
 */
describe.skipIf(SKIP_DB)("creator snapshots (W12)", () => {
  let db: Awaited<ReturnType<typeof buildDb>>;
  let app: NestFastifyApplication;
  let W: { ws: string; fos: string };
  let creator: string;
  const tx = () => new WorkspaceTx().usePool(db.internal);

  beforeAll(async () => {
    db = await buildDb("fos_cintel_test_snapshots");
    app = await internalApp({ pool: db.internal });
    W = await makeWorkspace(db.internal, "W");
    const r = await app.inject({ method: "POST", url: "/internal/v1/sources", headers: headers(W.ws, W.fos), payload: { platform: "instagram", handle: "me", kind: "owned" } });
    creator = r.json().id;
  }, 90_000);
  afterAll(async () => {
    await app?.close();
    await db?.close();
  });

  const snaps = async () => (await db.admin.query(`SELECT followers, captured_at FROM public.creator_snapshots WHERE creator_id = $1 ORDER BY captured_at`, [creator])).rows;
  const count = async () => Number((await db.admin.query(`SELECT follower_count FROM public.creators WHERE id = $1`, [creator])).rows[0].follower_count);

  it("each read keeps its own row; the creator row carries the latest", async () => {
    await tx().run(W.ws, (c) => store.snapshotCreator(c, creator, "2026-11-01T00:00:00Z", { followers: 1000, following: 10, totalPosts: 50 }));
    await tx().run(W.ws, (c) => store.snapshotCreator(c, creator, "2026-11-10T00:00:00Z", { followers: 1500, following: 11, totalPosts: 55 }));
    expect((await snaps()).map((s) => (s.followers === null ? null : Number(s.followers)))).toEqual([1000, 1500]);
    expect(await count()).toBe(1500);
  });

  it("a read without a follower figure is recorded as unknown and never zeroes the creator", async () => {
    await tx().run(W.ws, (c) => store.snapshotCreator(c, creator, "2026-11-12T00:00:00Z", { followers: null, following: null, totalPosts: null }));
    expect((await snaps()).map((s) => (s.followers === null ? null : Number(s.followers)))).toEqual([1000, 1500, null]);
    expect(await count()).toBe(1500);
  });

  it("a sync run writes the snapshot from the scrape before updating the creator", async () => {
    const apify = new ApifyService({ get: () => undefined } as never);
    const items = igItems("me", 3, 1000).map((x) => ({ ...x, ownerFollowersCount: 2100 }));
    apify.fetchImpl = fakeApify({ "apify/instagram-post-scraper": items }, 0.01).fetch;
    apify.pollMs = 1;
    const r = await app.inject({ method: "POST", url: "/internal/v1/runs", headers: headers(W.ws, W.fos), payload: { fos_run_id: crypto.randomUUID(), line: "apify.sync", kind: "sync", reservation_id: crypto.randomUUID(), max_usd: 1, credentials: { apify_token: "apify_api_SNAPKEY12345" } } });
    const done = await new RunExecutor(tx(), apify, undefined).execute(W.ws, r.json().run_id);
    expect(done?.state).toBe("done");
    const s = await snaps();
    expect(s.map((x) => (x.followers === null ? null : Number(x.followers)))).toEqual([1000, 1500, null, 2100]);
    expect(await count()).toBe(2100);
    // Snapshots are the workspace's own: another workspace sees none.
    const B = await makeWorkspace(db.internal, "B");
    const other = await tx().run(B.ws, (c) => c.query(`SELECT count(*)::int AS n FROM public.creator_snapshots`));
    expect(other.rows[0].n).toBe(0);
  });
});
