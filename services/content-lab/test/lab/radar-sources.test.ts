import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fetchGithub, fetchHfModels, fetchHfSpaces, fetchHn, fetchVendor, githubTrust, hnAttention, productHuntItems, tiktokItems, wikiArticle, wikiViews, xItems, type Http } from "@/modules/lab/radar/fetch";
import { radarPlan, radarUa, sourceStates, vendorFeeds, xWatchInput } from "@/modules/lab/radar/sources";
import { fetchFree } from "@/modules/lab/radar/tick";

/**
 * The Radar's fetchers against recorded responses (no live calls). hn.json,
 * hf-models.json, hf-spaces.json, github-llm.json, openai-rss.xml and
 * hf-blog.xml were recorded from the live endpoints on 2026-11-23 with no
 * key and trimmed; the Wikipedia, RSSHub and Apify files are built to the
 * shapes GladOS 05 §3 verified (those sources need a contact URL, an RSSHub
 * host or a priced run).
 */
const FX = path.resolve(__dirname, "../fixtures/radar");
const text = (f: string) => readFileSync(path.join(FX, f), "utf8");
const json = (f: string) => JSON.parse(text(f));
const NOW = new Date("2026-11-23T18:00:00.000Z");

function recorded(routes: Record<string, string | ((url: string) => Response)>) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const http: Http = async (url, init) => {
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    for (const [prefix, f] of Object.entries(routes)) {
      if (!url.startsWith(prefix)) continue;
      if (typeof f === "function") return f(url);
      return new Response(text(f), { status: 200, headers: { "content-type": f.endsWith(".xml") ? "application/rss+xml" : "application/json" } });
    }
    return new Response("not recorded", { status: 404 });
  };
  return { http, calls };
}

describe("Radar fetchers on recorded responses (M03-S13)", () => {
  it("HN: AI stories only, Ask and Tell HN dropped, the filter percent-encoded", async () => {
    const { http, calls } = recorded({ "https://hn.algolia.com/api/v1/search_by_date": "hn.json" });
    const items = await fetchHn(http, NOW);
    expect(items.length).toBeGreaterThan(5);
    expect(items.every((i) => i.source === "hn" && i.metric !== null && i.sourceTime)).toBe(true);
    expect(items.map((i) => i.title)).toContain("Agent swarm trying to solve P vs. NP");
    expect(items.map((i) => i.title)).not.toContain("Whatever became of holography? (2011)");
    expect(calls[0].url).toContain("numericFilters=created_at_i%3E");
  });

  it("Hugging Face: rank is position, reuploaders marked", async () => {
    const { http } = recorded({ "https://huggingface.co/api/models": "hf-models.json", "https://huggingface.co/api/spaces": "hf-spaces.json" });
    const models = await fetchHfModels(http);
    expect(models[0]).toMatchObject({ source: "hf_models", externalId: "thinkingmachines/Inkling-2-Mini", rank: 1, meta: { reupload: false, createdAt: "2026-11-17T00:26:57.000Z" } });
    expect(models[1]).toMatchObject({ externalId: "unsloth/Inkling-2-Mini-GGUF", meta: { reupload: true } });
    const spaces = await fetchHfSpaces(http);
    expect(spaces.length).toBe(10);
    expect(spaces[0].rank).toBe(1);
  });

  it("GitHub: deduped across topics; without a token only organisations and old owners pass the star check", async () => {
    const { http, calls } = recorded({
      "https://api.github.com/search/repositories": "github-llm.json",
      "https://api.github.com/users/": () => new Response(JSON.stringify({ login: "x", created_at: "2026-11-01T00:00:00Z", public_repos: 0, followers: 0 }), { status: 200 }),
    });
    const repos = await fetchGithub(http, NOW, null);
    expect(repos.length).toBe(8);
    expect(calls.filter((c) => c.url.includes("/search/")).length).toBe(4);
    expect(calls[0].url).toContain("q=created%3A%3E2026-11-09+topic%3Allm");
    const org = repos.find((r) => r.meta["owner_type"] === "Organization")!;
    expect(await githubTrust(http, org, NOW, null)).toEqual({ ok: true, reason: "GitHub: owned by an organisation" });
    const user = repos.find((r) => r.meta["owner_type"] === "User")!;
    expect((await githubTrust(http, user, NOW, null)).ok).toBe(false);
  });

  it("GitHub with a token: half the recent stars in one hour is bought", async () => {
    const stars = Array.from({ length: 100 }, (_, i) => ({ starred_at: `2026-11-20T10:${String(i % 50).padStart(2, "0")}:00Z`, user: { login: `u${i}` } }));
    const { http, calls } = recorded({
      "https://api.github.com/repos/": () => new Response(JSON.stringify(stars), { status: 200 }),
      "https://api.github.com/users/": () => new Response(JSON.stringify({ created_at: "2015-01-01T00:00:00Z", public_repos: 5, followers: 3 }), { status: 200 }),
    });
    const item = { source: "github" as const, externalId: "a/b", title: "a/b", url: null, metric: 2765, rank: null, sourceTime: null, isLaunch: false, meta: { owner: "a", owner_type: "User" } };
    const r = await githubTrust(http, item, NOW, "ghp_test_token");
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/^GitHub: stars look bought \(100 of 100 recent stars in one hour\)$/);
    expect(calls[0].url).toContain("/stargazers?per_page=100&page=28");
    expect(calls[0].headers["Authorization"]).toBe("Bearer ghp_test_token");
  });

  it("vendor RSS through the rss module's parser; launch posts flagged; a failing feed is reported, not fatal", async () => {
    const { http } = recorded({ "https://openai.com/news/rss.xml": "openai-rss.xml", "https://huggingface.co/blog/feed.xml": "hf-blog.xml", "http://rsshub.local/anthropic/news": "anthropic-rsshub.xml" });
    const feeds = vendorFeeds({ rsshubUrl: "http://rsshub.local/" }).filter((f) => ["openai", "huggingface", "anthropic", "mistral"].includes(f.vendor));
    const v = await fetchVendor(http, feeds);
    expect(v.items.find((i) => i.title.startsWith("Welcome Inkling 2 Mini"))?.isLaunch).toBe(true);
    expect(v.items.find((i) => i.title === "Introducing Claude Opus 5.5")).toMatchObject({ isLaunch: true, sourceTime: "2026-11-19T17:00:00.000Z", meta: { vendor: "anthropic" } });
    expect(v.items.find((i) => i.title === "Our approach to election integrity")?.isLaunch).toBe(false);
    expect(v.items.filter((i) => i.meta["vendor"] === "openai").length).toBe(6);
    expect(v.errors).toEqual(["mistral (mistral.ai): answered 404"]);
  });

  it("without RSSHUB_URL the RSSHub pages are not read at all", () => {
    expect(vendorFeeds({ rsshubUrl: null }).some((f) => f.vendor === "anthropic")).toBe(false);
    expect(vendorFeeds({ rsshubUrl: "http://h:1200" }).find((f) => f.vendor === "anthropic")?.url).toBe("http://h:1200/anthropic/news");
  });

  it("Wikipedia carries the contact URL in its User-Agent; the article must carry the name's words", async () => {
    const { http, calls } = recorded({ "https://en.wikipedia.org/w/api.php": "wiki-opensearch.json", "https://wikimedia.org/api/rest_v1/metrics/pageviews": "wiki-pageviews.json" });
    expect(await wikiArticle(http, "Inkling 2", "https://example.com/contact")).toBe("Inkling 2 (language model)");
    expect(await wikiArticle(http, "Sora 3", "https://example.com/contact")).toBeNull();
    const views = await wikiViews(http, "Inkling 2 (language model)", Date.parse("2026-11-03T00:00:00Z"), Date.parse("2026-11-20T00:00:00Z"), "https://example.com/contact");
    expect(views[8]).toEqual({ day: "2026-11-11", v: 30000 });
    expect(calls.every((c) => c.headers["User-Agent"] === radarUa("https://example.com/contact"))).toBe(true);
    expect(calls[2].url).toContain("/Inkling_2_(language_model)/daily/20261103/20261120");
  });

  it("HN attention sums story points per day", async () => {
    const { http } = recorded({ "https://hn.algolia.com/api/v1/search": "hn.json" });
    const s = await hnAttention(http, "Inkling", Date.parse("2026-11-01T00:00:00Z"));
    expect(s.length).toBeGreaterThan(0);
    expect(s.every((d) => /^\d{4}-\d\d-\d\d$/.test(d.day) && d.v > 0)).toBe(true);
  });

  it("Apify rows: X watch list, TikTok Creative Center, Product Hunt", () => {
    const x = xItems(json("x-tweets.json").items);
    expect(x.length).toBe(4);
    expect(x[0]).toMatchObject({ isLaunch: true, meta: { author: "openai", vendor: true }, sourceTime: "2026-11-20T08:05:00.000Z" });
    expect(x.slice(1).every((t) => !t.isLaunch)).toBe(true);
    const tt = tiktokItems(json("tiktok-cc.json").items);
    expect(tt.map((t) => t.externalId)).toEqual(["veo3", "aiart"]);
    expect(tt[0]).toMatchObject({ metric: 3, rank: 3 });
    const ph = productHuntItems(json("producthunt.json").items);
    expect(ph.map((p) => [p.title, p.metric])).toEqual([["Astra Studio", 640]]);
  });

  it("one tick fetches every free source once; a failing source marks only itself", async () => {
    const { http } = recorded({
      "https://hn.algolia.com/api/v1/search_by_date": "hn.json",
      "https://huggingface.co/api/models": "hf-models.json",
      "https://huggingface.co/api/spaces": "hf-spaces.json",
      "https://api.github.com/search/repositories": () => new Response("rate limited", { status: 403 }),
      "https://openai.com/news/rss.xml": "openai-rss.xml",
    });
    const got = await fetchFree(http, { contactUrl: null, rsshubUrl: null, githubToken: null, productHuntToken: null }, NOW);
    expect(got.status["hn"]).toMatchObject({ error: null, okAt: NOW.toISOString() });
    expect(got.status["hf"].items).toBe(35);
    expect(got.status["github"]).toMatchObject({ okAt: null, error: "api.github.com answered 403" });
    expect(got.status["vendor"].error).toBeNull();
    expect(got.status["vendor_rsshub"]).toBeUndefined();
    expect(got.items.some((i) => i.source === "github")).toBe(false);
  });
});

describe("Radar source states and priced plans (M03-S13, GladOS 05 §3.7, §19)", () => {
  const env = { contact: false, rsshub: false, githubToken: false, productHuntToken: false };
  it("each Not set up source says what is missing and where to set it", () => {
    const s = Object.fromEntries(sourceStates({ env, apify: true, watchHandles: 0, status: {} }).map((x) => [x.id, x]));
    expect(s["hn"].state).toBe("live");
    expect(s["wikipedia"]).toMatchObject({ state: "not_set_up", setup: "/connections#contentlab" });
    expect(s["wikipedia"].detail).toContain("LAB_CONTACT_URL");
    expect(s["vendor_rsshub"]).toMatchObject({ state: "not_set_up", setup: "/connections#contentlab" });
    expect(s["x"]).toMatchObject({ state: "not_set_up", setup: "?setup=sources", line: "apify.radar_x" });
    expect(s["tiktok_cc"].state).toBe("live");
    expect(s["github"].detail).toContain("GITHUB_TOKEN");
    const none = Object.fromEntries(sourceStates({ env, apify: false, watchHandles: 3, status: { hn: { okAt: null, error: "hn.algolia.com answered 503", items: null } } }).map((x) => [x.id, x]));
    expect(none["x"]).toMatchObject({ state: "not_set_up", setup: "/connections#apify" });
    expect(none["producthunt"]).toMatchObject({ state: "not_set_up", setup: "/connections#apify" });
    expect(none["hn"]).toMatchObject({ state: "error", detail: "hn.algolia.com answered 503" });
    const full = sourceStates({ env: { contact: true, rsshub: true, githubToken: true, productHuntToken: true }, apify: true, watchHandles: 2, status: {} });
    expect(full.every((x) => x.state === "live")).toBe(true);
    expect(full.find((x) => x.id === "producthunt")?.cost).toBe("free");
  });

  it("the X watch input: one OR query per 20 handles, sorted and deduped, start the day before the last good read", () => {
    const hs = Array.from({ length: 23 }, (_, i) => `@Acct${String(i).padStart(2, "0")}`).concat(["acct00"]);
    const input = xWatchInput(hs, "2026-11-20T10:00:00Z");
    expect(input.searchTerms.length).toBe(2);
    expect(input.searchTerms[0]).toMatch(/^\(from:acct00 OR from:acct01 .* OR from:acct19\) -filter:replies$/);
    expect(input).toMatchObject({ maxItems: 200, sort: "Latest", start: "2026-11-19" });
  });

  it("priced plans: X $0.04 a poll at 20 handles, TikTok $0.075 a day, Product Hunt $0.0245 a day (free with a token)", () => {
    const x = radarPlan("apify.radar_x", "radar_x", { watchHandles: ["a", "b"], productHuntToken: false, calibration: 1 });
    expect(x).toMatchObject({ items: 100, est_usd: { point: 0.04 }, skipped: [] });
    expect(radarPlan("apify.radar_x", "radar_x", { watchHandles: [], productHuntToken: false, calibration: 1 })).toMatchObject({ items: 0, est_usd: { point: 0 }, skipped: [{ reason: "no_watch_list", platform: "twitter" }] });
    expect(radarPlan("apify.radar_tiktok", "radar_tiktok", { watchHandles: [], productHuntToken: false, calibration: 1 }).est_usd.point).toBe(0.075);
    expect(radarPlan("apify.radar_producthunt", "radar_producthunt", { watchHandles: [], productHuntToken: false, calibration: 1 }).est_usd.point).toBe(0.0245);
    expect(radarPlan("apify.radar_producthunt", "radar_producthunt", { watchHandles: [], productHuntToken: true, calibration: 1 }).items).toBe(0);
    // A month at the spec's cadence fits the line caps: 30 x $0.075 = $2.25 under $3; 30 x $0.0245 = $0.74 under $1.
    expect(30 * 0.075).toBeLessThan(3);
    expect(30 * 0.0245).toBeLessThan(1);
  });
});
