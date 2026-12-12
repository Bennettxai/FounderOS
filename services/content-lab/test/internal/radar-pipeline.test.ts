import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { buildDb, SKIP_DB } from "../db/harness";
import { fakeApify, makeWorkspace } from "../db/fixtures";
import { headers, internalApp, type SentJob } from "./app";
import { WorkspaceTx } from "@/modules/internal/workspace-tx";
import type { Http, RawItem } from "@/modules/lab/radar/fetch";
import { runPipeline } from "@/modules/lab/radar/pipeline";
import { radarDaily, radarHourly } from "@/modules/lab/radar/tick";
import { RunExecutor } from "@/modules/lab/runs/executor";
import { ApifyService } from "@/modules/scraping/apify.service";

/**
 * M03-S13 on local Postgres: the Radar pipeline under RLS (items, events,
 * t0, coverage, windows), the event actions, the priced runs through the
 * executor with the fake Apify, and the free ticks on recorded responses.
 */
const FX = path.resolve(__dirname, "../fixtures/radar");
const fx = (f: string) => readFileSync(path.join(FX, f), "utf8");
const H = 3_600_000;
const item = (o: Partial<RawItem> & Pick<RawItem, "source" | "externalId" | "title">): RawItem => ({ url: null, metric: null, rank: null, sourceTime: null, isLaunch: false, meta: {}, ...o });

describe.skipIf(SKIP_DB)("the Radar pipeline (M03-S13) on local Postgres", () => {
  let db: Awaited<ReturnType<typeof buildDb>>;
  let app: NestFastifyApplication;
  let tx: WorkspaceTx;
  let W: { ws: string; fos: string };
  let B: { ws: string; fos: string };
  const sent: SentJob[] = [];
  const h = () => headers(W.ws, W.fos);
  const t0 = new Date("2026-11-20T08:00:00.000Z");
  const at = (hours: number) => new Date(t0.getTime() + hours * H);

  beforeAll(async () => {
    db = await buildDb("fos_cintel_test_radar");
    app = await internalApp({ pool: db.internal, sent });
    tx = new WorkspaceTx().usePool(db.internal);
    W = await makeWorkspace(db.internal, "W");
    B = await makeWorkspace(db.internal, "B");
  }, 90_000);
  afterAll(async () => {
    await app?.close();
    await db?.close();
  });

  const events = () => db.admin.query(`SELECT * FROM public.lab_events WHERE workspace_id = $1 ORDER BY first_seen_at`, [W.ws]).then((r) => r.rows);

  it("two families within 72 h confirm a candidate at the earliest qualifying time (T2)", async () => {
    const r1 = await tx.run(W.ws, (c) => runPipeline(c, [item({ source: "hn", externalId: "1", title: "Show HN: Inkling 2 Mini (open weights)", metric: 400, sourceTime: at(-0.5).toISOString() })], at(0)));
    expect(r1).toMatchObject({ stored: 1, qualified: 1, created: 1, confirmed: 0 });
    let ev = await events();
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ name: "Inkling 2 Mini", key: "inkling-2-mini", status: "candidate", class: "unknown" });
    const r2 = await tx.run(W.ws, (c) => runPipeline(c, [item({ source: "hf_models", externalId: "thinkingmachines/Inkling-2-Mini", title: "thinkingmachines/Inkling-2-Mini", metric: 900, rank: 1, meta: { createdAt: at(-72).toISOString(), reupload: false } })], at(2)));
    expect(r2).toMatchObject({ attached: 1, created: 0, confirmed: 1 });
    ev = await events();
    expect(ev[0]).toMatchObject({ status: "confirmed", t0_rule: "two_sources", window_state: "open" });
    expect(new Date(ev[0].t0).toISOString()).toBe(at(-0.5).toISOString());
    const pings = await db.admin.query(`SELECT source FROM public.lab_event_pings WHERE event_id = $1 ORDER BY at`, [ev[0].id]);
    expect(pings.rows.map((p) => p.source)).toEqual(["hn", "hf"]);
  });

  it("a vendor launch confirms alone (T1); later pings attach by key or contain and add aliases; a reupload never qualifies", async () => {
    await tx.run(W.ws, (c) => runPipeline(c, [item({ source: "vendor", externalId: "https://www.anthropic.com/news/claude-opus-5-5", title: "Introducing Claude Opus 5.5", url: "https://www.anthropic.com/news/claude-opus-5-5", isLaunch: true, sourceTime: at(1).toISOString(), meta: { vendor: "anthropic" } })], at(3)));
    await tx.run(W.ws, (c) => runPipeline(c, [
      item({ source: "hn", externalId: "2", title: "Opus 5.5", metric: 50, sourceTime: at(3).toISOString() }),
      item({ source: "hf_models", externalId: "unsloth/Inkling-2-Mini-GGUF", title: "unsloth/Inkling-2-Mini-GGUF", metric: 100, rank: 2, meta: { createdAt: at(-10).toISOString(), reupload: true } }),
    ], at(4)));
    const ev = await events();
    const opus = ev.find((e) => e.key === "claude-opus-5.5")!;
    expect(opus).toMatchObject({ status: "confirmed", t0_rule: "vendor", aliases: ["opus-5.5"] });
    const gguf = await db.admin.query(`SELECT qualifies, event_id FROM public.lab_radar_items WHERE external_id = 'unsloth/Inkling-2-Mini-GGUF'`);
    expect(gguf.rows[0].qualifies).toBe(false);
    expect(gguf.rows[0].event_id).toBe(ev.find((e) => e.key === "inkling-2-mini")!.id);
  });

  it("an unconfirmed candidate expires after 72 h", async () => {
    await tx.run(W.ws, (c) => runPipeline(c, [item({ source: "github", externalId: "someone/tiny-agent", title: "someone/tiny-agent", metric: 800, meta: { full_name: "someone/tiny-agent", created_at: at(-24).toISOString(), trust: { ok: true, reason: "GitHub: owned by an organisation" } } })], at(5)));
    expect((await events()).find((e) => e.key === "tiny-agent")?.status).toBe("candidate");
    await tx.run(W.ws, (c) => runPipeline(c, [], at(5 + 73)));
    expect((await events()).find((e) => e.key === "tiny-agent")?.status).toBe("expired");
  });

  it("coverage: tracked posts naming the event, with their angle; the window counts covering creators", async () => {
    const src = await app.inject({ method: "POST", url: "/internal/v1/sources", headers: h(), payload: { platform: "instagram", handle: "creator_one", kind: "tracked" } });
    const sid = src.json().id;
    await db.admin.query(`INSERT INTO public.posts (workspace_id, creator_id, platform, post_url, posted_at, caption) VALUES ($1, $2, 'instagram', 'https://x.invalid/c/1', $3, 'Claude Opus 5.5 vs GPT-6: which is better?'), ($1, $2, 'instagram', 'https://x.invalid/c/2', $3, 'my lunch')`, [W.ws, sid, at(6).toISOString()]);
    const r = await tx.run(W.ws, (c) => runPipeline(c, [], at(8)));
    expect(r.coverage).toBe(1);
    const cov = await db.admin.query(`SELECT v.angle, v.match_rule, v.is_owned, v.confidence FROM public.lab_event_coverage v JOIN public.lab_events e ON e.id = v.event_id WHERE e.key = 'claude-opus-5.5'`);
    expect(cov.rows).toEqual([{ angle: "comparison", match_rule: "name", is_owned: false, confidence: "high" }]);
  });

  it("the X crowd rule: 3 watched accounts naming one event within 6 h make one qualifying X ping", async () => {
    const tweets = ["a", "b", "c"].map((u, i) => item({ source: "x", externalId: `t${i}`, title: `Claude Opus 5.5 thoughts from ${u}`, sourceTime: at(7 + i * 0.5).toISOString(), meta: { author: `creator_${u}`, vendor: false } }));
    await tx.run(W.ws, (c) => runPipeline(c, tweets.slice(0, 2), at(8)));
    let x = await db.admin.query(`SELECT * FROM public.lab_radar_items WHERE source = 'x' AND meta ? 'synthetic'`);
    expect(x.rowCount).toBe(0);
    await tx.run(W.ws, (c) => runPipeline(c, tweets, at(9)));
    x = await db.admin.query(`SELECT metric, qualifies, reason FROM public.lab_radar_items WHERE source = 'x' AND meta ? 'synthetic'`);
    expect(x.rows).toEqual([{ metric: "3", qualifies: true, reason: "X: 3 watched accounts within 6 hours" }]);
  });

  it("the Radar page: confirmed events are lanes, candidates are Watching, sources say what is Not set up", async () => {
    await tx.run(W.ws, (c) => runPipeline(c, [item({ source: "github", externalId: "x/fresh-thing", title: "x/fresh-thing", metric: 900, meta: { full_name: "x/fresh-thing", created_at: at(-2).toISOString(), trust: { ok: true, reason: "" } } })], new Date()));
    const r = await app.inject({ method: "GET", url: "/internal/v1/pages/radar", headers: h() });
    expect(r.statusCode).toBe(200);
    const v = r.json();
    expect(v.lanes.map((l: { name: string }) => l.name).sort()).toEqual(["Claude Opus 5.5", "Inkling 2 Mini"]);
    expect(v.watching.map((w: { name: string; source: string }) => [w.name, w.source])).toEqual([["fresh thing", "GitHub"]]);
    const s = Object.fromEntries(v.sources.map((x: { id: string; state: string }) => [x.id, x.state]));
    expect(s).toMatchObject({ hn: "live", wikipedia: "not_set_up", vendor_rsshub: "not_set_up", x: "not_set_up", tiktok_cc: "not_set_up" });
    // No tracked creator has broken out on either event yet, so the lead-time ledger has no rows (the rule is unit-tested in radar-window).
    expect(v.lead_time).toEqual([]);
  });

  it("merge moves pings and coverage's event; dismiss hides it; rename renames", async () => {
    const ev = await events();
    const inkling = ev.find((e) => e.key === "inkling-2-mini")!;
    const opus = ev.find((e) => e.key === "claude-opus-5.5")!;
    expect((await app.inject({ method: "POST", url: `/internal/v1/radar/events/${opus.id}`, headers: h(), payload: { action: "rename", name: "Claude Opus 5.5 (Anthropic)" } })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: `/internal/v1/radar/events/${inkling.id}`, headers: h(), payload: { action: "merge", into: opus.id } })).statusCode).toBe(200);
    const pings = await db.admin.query(`SELECT count(*)::int AS n FROM public.lab_event_pings WHERE event_id = $1`, [inkling.id]);
    expect(pings.rows[0].n).toBe(0);
    expect((await app.inject({ method: "POST", url: `/internal/v1/radar/events/${opus.id}`, headers: h(), payload: { action: "dismiss" } })).statusCode).toBe(200);
    const v = (await app.inject({ method: "GET", url: "/internal/v1/pages/radar", headers: h() })).json();
    expect(v.lanes).toEqual([]);
    // B never sees W's Radar.
    expect((await app.inject({ method: "GET", url: `/internal/v1/sheets/event/${opus.id}`, headers: headers(B.ws, B.fos) })).statusCode).toBe(404);
    const raw = await db.internal.query(`SELECT count(*)::int AS n FROM public.lab_radar_items`);
    expect(raw.rows[0].n).toBe(0);
  });

  it("priced runs: plan prices from the actor listing; radar_x runs (no 409) through the fake Apify into the pipeline", async () => {
    const plan = await app.inject({ method: "POST", url: "/internal/v1/runs/plan", headers: h(), payload: { line: "apify.radar_tiktok", kind: "radar_tiktok" } });
    expect(plan.json()).toMatchObject({ items: 50, est_usd: { point: 0.075 } });
    const none = await app.inject({ method: "POST", url: "/internal/v1/runs/plan", headers: h(), payload: { line: "apify.radar_x", kind: "radar_x" } });
    expect(none.json()).toMatchObject({ items: 0, skipped: [{ reason: "no_watch_list" }] });
    await app.inject({ method: "POST", url: "/internal/v1/sources", headers: h(), payload: { platform: "twitter", handle: "OpenAI", kind: "watch" } });
    const r = await app.inject({ method: "POST", url: "/internal/v1/runs", headers: h(), payload: { fos_run_id: crypto.randomUUID(), line: "apify.radar_x", kind: "radar_x", reservation_id: crypto.randomUUID(), max_usd: 1, credentials: { apify_token: "apify_api_RADARKEY123" } } });
    expect(r.statusCode).toBe(202);
    const apify = new ApifyService({ get: () => undefined } as never);
    const fake = fakeApify({ "apidojo/tweet-scraper": JSON.parse(fx("x-tweets.json")).items }, 0.04);
    apify.fetchImpl = fake.fetch;
    apify.pollMs = 1;
    const done = await new RunExecutor(tx, apify, undefined).execute(W.ws, r.json().run_id);
    expect(done?.error ?? null).toBeNull();
    expect(done).toMatchObject({ state: "done", actual_source: "apify_run" });
    expect(done?.progress_json.rows.map((x) => [x.platform, x.state, x.done])).toEqual([["twitter", "done", 4]]);
    expect(fake.calls[0].body).toMatchObject({ searchTerms: ["(from:openai) -filter:replies"], maxItems: 100, sort: "Latest" });
    const astra = (await events()).find((e) => e.key === "gpt-6-astra");
    expect(astra).toMatchObject({ status: "confirmed", t0_rule: "vendor" });
    const out = await db.admin.query(`SELECT kind, quantity, cost_usd FROM public.usage_outbox WHERE run_id = $1`, [r.json().run_id]);
    expect(out.rows).toEqual([{ kind: "apify", quantity: "5", cost_usd: "0.04" }]);
    const st = await db.admin.query(`SELECT value FROM public.lab_priors WHERE workspace_id = $1 AND key = 'radar:status'`, [W.ws]);
    expect(st.rows[0].value.x).toMatchObject({ error: null, items: 4 });
  });

  it("schedule/due includes the radar money jobs once their prerequisites exist", async () => {
    const due = await app.inject({ method: "GET", url: "/internal/v1/schedule/due?now=2026-11-21T09:00:00Z", headers: h() });
    const jobs = due.json().items.map((i: { job: string; line: string }) => [i.job, i.line]);
    expect(jobs).toEqual(expect.arrayContaining([["radar.x", "apify.radar_x"], ["radar.tiktok_cc", "apify.radar_tiktok"], ["radar.producthunt", "apify.radar_producthunt"]]));
    const sch = await app.inject({ method: "PUT", url: "/internal/v1/schedule/radar.x", headers: h(), payload: { enabled: false } });
    expect(sch.statusCode).toBe(409);
  });

  it("the hourly tick on recorded responses, and the daily attention pass classifies from Wikipedia pageviews", async () => {
    const C = await makeWorkspace(db.internal, "C");
    const routes: [string, string][] = [
      ["https://hn.algolia.com/api/v1/search_by_date", "hn.json"],
      ["https://huggingface.co/api/models", "hf-models.json"],
      ["https://huggingface.co/api/spaces", "hf-spaces.json"],
      ["https://api.github.com/search/repositories", "github-llm.json"],
      ["https://openai.com/news/rss.xml", "openai-rss.xml"],
      ["https://huggingface.co/blog/feed.xml", "hf-blog.xml"],
      ["https://en.wikipedia.org/w/api.php", "wiki-opensearch.json"],
      ["https://wikimedia.org/api/rest_v1/metrics/pageviews", "wiki-pageviews.json"],
    ];
    const http: Http = async (url) => {
      const hit = routes.find(([p]) => url.startsWith(p));
      if (hit) return new Response(fx(hit[1]), { status: 200 });
      if (url.startsWith("https://api.github.com/users/")) return new Response(JSON.stringify({ created_at: "2012-01-01T00:00:00Z" }), { status: 200 });
      return new Response("no", { status: 404 });
    };
    const now = new Date("2026-11-23T18:00:00.000Z");
    const env = { contactUrl: "https://example.com/contact", rsshubUrl: null, githubToken: null, productHuntToken: null };
    const res = await radarHourly(tx, http, env, now, [C.ws]);
    expect(res[C.ws].stored).toBeGreaterThan(30);
    const inkling = await db.admin.query(`SELECT * FROM public.lab_events WHERE workspace_id = $1 AND key = 'inkling-2-mini'`, [C.ws]);
    expect(inkling.rows[0]).toMatchObject({ status: "candidate", name: "inkling-2-mini" });
    // Confirm it by hand (a second family) and backdate t0 so the class rule can decide.
    await db.admin.query(`UPDATE public.lab_events SET name = 'Inkling 2', status = 'confirmed', t0 = '2026-11-11T00:00:00Z', window_opens_at = '2026-11-11T00:00:00Z' WHERE id = $1`, [inkling.rows[0].id]);
    const d = await radarDaily(tx, http, env, now, [C.ws]);
    expect(d.classified).toBe(1);
    const after = await db.admin.query(`SELECT class, class_basis, wiki_article, jsonb_array_length(attention_json) AS n FROM public.lab_events WHERE id = $1`, [inkling.rows[0].id]);
    expect(after.rows[0]).toEqual({ class: "spike", class_basis: "wikipedia", wiki_article: "Inkling 2 (language model)", n: 18 });
    const st = await db.admin.query(`SELECT value FROM public.lab_priors WHERE workspace_id = $1 AND key = 'radar:status'`, [C.ws]);
    expect(Object.keys(st.rows[0].value).sort()).toEqual(["github", "hf", "hn", "vendor", "wikipedia"]);
  });
});
