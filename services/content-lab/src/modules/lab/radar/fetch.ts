/**
 * Radar fetchers (M03 §6.4 M5; endpoints and shapes from GladOS 05 §3, read
 * 2026-10-11). Each takes the HTTP function, so tests run them against
 * recorded responses; none of them writes. Apify results for the priced
 * sources are parsed here too.
 */
import { parseRSSFeed } from "../../../shared/utils/rss-parser";
import { AI_LEXICON, hfOrg, LAUNCH_RE, normTokens, REUPLOADER_ORGS, VENDOR_X_HANDLES } from "./names";
import type { RadarSourceId } from "./rules";
import { radarUa } from "./sources";

export type Http = (url: string, init?: RequestInit) => Promise<Response>;
export type RawItem = { source: RadarSourceId; externalId: string; title: string; url: string | null; metric: number | null; rank: number | null; sourceTime: string | null; isLaunch: boolean; meta: Record<string, unknown> };

const H = 3_600_000;
const DAY = 24 * H;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const isoOrNull = (v: unknown): string | null => {
  const s = str(v);
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

async function getJson(http: Http, url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const r = await http(url, { headers: { "User-Agent": headers["User-Agent"] ?? radarUa(), Accept: "application/json", ...headers } });
  if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}`);
  return r.json();
}

/** HN through Algolia: stories over 20 points in the last 36 h that match the AI lexicon (not Ask or Tell HN). */
export async function fetchHn(http: Http, now: Date, ua?: string): Promise<RawItem[]> {
  const since = Math.floor(now.getTime() / 1000) - 129_600;
  const out: RawItem[] = [];
  for (let page = 0; page < 3; page++) {
    // The filter must be percent-encoded: Algolia answers 400 to a raw `>` (seen 2026-11-23).
    const q = new URLSearchParams({ tags: "story", numericFilters: `created_at_i>${since},points>20`, hitsPerPage: "1000", page: String(page) });
    const body = (await getJson(http, `https://hn.algolia.com/api/v1/search_by_date?${q}`, ua ? { "User-Agent": ua } : {})) as { hits?: Record<string, unknown>[]; nbPages?: number };
    for (const h of body.hits ?? []) {
      const title = str(h["title"]);
      const id = str(h["objectID"]);
      if (!title || !id || /^(ask|tell) hn:/i.test(title) || !AI_LEXICON.test(title)) continue;
      out.push({ source: "hn", externalId: id, title, url: str(h["url"]) ?? `https://news.ycombinator.com/item?id=${id}`, metric: num(h["points"]), rank: null, sourceTime: isoOrNull(h["created_at"]), isLaunch: false, meta: { comments: num(h["num_comments"]), discussion: `https://news.ycombinator.com/item?id=${id}` } });
    }
    if ((body.nbPages ?? 1) <= page + 1) break;
  }
  return out;
}

/** Hugging Face trending models (rank = position); quant and mirror reuploads are marked and never qualify. */
export async function fetchHfModels(http: Http, ua?: string): Promise<RawItem[]> {
  const rows = (await getJson(http, "https://huggingface.co/api/models?sort=trendingScore&direction=-1&limit=50", ua ? { "User-Agent": ua } : {})) as Record<string, unknown>[];
  return (Array.isArray(rows) ? rows : []).flatMap((m, i) => {
    const id = str(m["id"]) ?? str(m["modelId"]);
    if (!id) return [];
    return [{ source: "hf_models" as const, externalId: id, title: id, url: `https://huggingface.co/${id}`, metric: num(m["trendingScore"]), rank: i + 1, sourceTime: null, isLaunch: false, meta: { createdAt: isoOrNull(m["createdAt"]), likes: num(m["likes"]), pipeline: str(m["pipeline_tag"]), reupload: REUPLOADER_ORGS.includes(hfOrg(id)) } }];
  });
}

/** Hugging Face trending spaces (attach only). */
export async function fetchHfSpaces(http: Http, ua?: string): Promise<RawItem[]> {
  const rows = (await getJson(http, "https://huggingface.co/api/spaces?sort=trendingScore&direction=-1&limit=30", ua ? { "User-Agent": ua } : {})) as Record<string, unknown>[];
  return (Array.isArray(rows) ? rows : []).flatMap((m, i) => {
    const id = str(m["id"]);
    return id ? [{ source: "hf_spaces" as const, externalId: id, title: id, url: `https://huggingface.co/spaces/${id}`, metric: num(m["trendingScore"]), rank: i + 1, sourceTime: null, isLaunch: false, meta: { createdAt: isoOrNull(m["createdAt"]), sdk: str(m["sdk"]) } }] : [];
  });
}

export const GITHUB_TOPICS = ["llm", "ai-agents", "mcp", "generative-ai"];

/** GitHub repositories created in the last 14 days on the four AI topics, by stars (4 search calls, under the 10-a-minute limit). */
export async function fetchGithub(http: Http, now: Date, token?: string | null, ua?: string): Promise<RawItem[]> {
  const since = new Date(now.getTime() - 14 * DAY).toISOString().slice(0, 10);
  const headers: Record<string, string> = { Accept: "application/vnd.github+json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(ua ? { "User-Agent": ua } : {}) };
  const seen = new Map<string, RawItem>();
  for (const t of GITHUB_TOPICS) {
    const q = new URLSearchParams({ q: `created:>${since} topic:${t}`, sort: "stars", order: "desc", per_page: "30" });
    const body = (await getJson(http, `https://api.github.com/search/repositories?${q}`, headers)) as { items?: Record<string, unknown>[] };
    for (const r of body.items ?? []) {
      const name = str(r["full_name"]);
      if (!name || seen.has(name)) continue;
      const owner = (r["owner"] ?? {}) as Record<string, unknown>;
      seen.set(name, { source: "github", externalId: name, title: name, url: str(r["html_url"]), metric: num(r["stargazers_count"]), rank: null, sourceTime: null, isLaunch: false, meta: { full_name: name, description: str(r["description"]), created_at: isoOrNull(r["created_at"]), owner: str(owner["login"]), owner_type: str(owner["type"]), topics: r["topics"] ?? [] } });
    }
  }
  return [...seen.values()];
}

/**
 * The fake-star check (GladOS 05 §5.5). With GITHUB_TOKEN: the last 100
 * stargazers must not land half in one hour (lockstep), and of 20 sampled
 * accounts under half may be new (30 days before starring) or empty. Without
 * it: only organisations and owners older than 180 days count.
 */
export async function githubTrust(http: Http, item: RawItem, now: Date, token?: string | null, ua?: string): Promise<{ ok: boolean; reason: string }> {
  const owner = String(item.meta["owner"] ?? "");
  const headers: Record<string, string> = { Accept: "application/vnd.github+json", ...(ua ? { "User-Agent": ua } : {}) };
  if (!token) {
    if (item.meta["owner_type"] === "Organization") return { ok: true, reason: "GitHub: owned by an organisation" };
    const u = (await getJson(http, `https://api.github.com/users/${encodeURIComponent(owner)}`, headers)) as Record<string, unknown>;
    const created = Date.parse(String(u["created_at"] ?? ""));
    const old = Number.isFinite(created) && now.getTime() - created >= 180 * DAY;
    return old ? { ok: true, reason: "GitHub: owner account older than 180 days" } : { ok: false, reason: "GitHub: owner account is new and the fake-star check needs GITHUB_TOKEN" };
  }
  const auth = { ...headers, Authorization: `Bearer ${token}` };
  const stars = Number(item.metric ?? 0);
  const last = Math.max(1, Math.ceil(stars / 100));
  const page = (await getJson(http, `https://api.github.com/repos/${item.externalId}/stargazers?per_page=100&page=${last}`, { ...auth, Accept: "application/vnd.github.star+json" })) as { starred_at?: string; user?: { login?: string } }[];
  const rows = Array.isArray(page) ? page : [];
  const buckets = new Map<number, number>();
  for (const r of rows) {
    const t = Date.parse(r.starred_at ?? "");
    if (Number.isFinite(t)) buckets.set(Math.floor(t / H), (buckets.get(Math.floor(t / H)) ?? 0) + 1);
  }
  const top = Math.max(0, ...buckets.values());
  if (rows.length >= 20 && top / rows.length >= 0.5) return { ok: false, reason: `GitHub: stars look bought (${top} of ${rows.length} recent stars in one hour)` };
  const sample = rows.filter((_, i) => i % 5 === 0).slice(0, 20);
  let suspicious = 0;
  for (const s of sample) {
    if (!s.user?.login) continue;
    const u = (await getJson(http, `https://api.github.com/users/${encodeURIComponent(s.user.login)}`, auth)) as Record<string, unknown>;
    const created = Date.parse(String(u["created_at"] ?? ""));
    const starred = Date.parse(s.starred_at ?? "");
    if ((Number.isFinite(created) && Number.isFinite(starred) && starred - created <= 30 * DAY) || (num(u["public_repos"]) === 0 && num(u["followers"]) === 0)) suspicious++;
  }
  if (sample.length > 0 && suspicious / sample.length >= 0.5) return { ok: false, reason: `GitHub: stars look bought (${suspicious} of ${sample.length} sampled accounts are new or empty)` };
  return { ok: true, reason: "GitHub: stars pass the fake-star check" };
}

/** Vendor posts from RSS or Atom (the kept rss module's parser). A launch post matches the launch phrase. */
export async function fetchVendor(http: Http, feeds: readonly { vendor: string; url: string; lexicon: boolean }[], ua?: string): Promise<{ items: RawItem[]; errors: string[] }> {
  const items: RawItem[] = [];
  const errors: string[] = [];
  for (const f of feeds) {
    try {
      const r = await http(f.url, { headers: { "User-Agent": ua ?? radarUa(), Accept: "application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.5" } });
      if (!r.ok) throw new Error(`answered ${r.status}`);
      const feed = parseRSSFeed(await r.text());
      for (const it of feed.items) {
        const title = str(it.title);
        const link = str(it.link);
        if (!title || !link) continue;
        if (f.lexicon && !AI_LEXICON.test(`${title} ${it.description ?? ""}`)) continue;
        items.push({ source: "vendor", externalId: link, title, url: link, metric: null, rank: null, sourceTime: isoOrNull(it.pubDate), isLaunch: LAUNCH_RE.test(title), meta: { vendor: f.vendor } });
      }
    } catch (e) {
      errors.push(`${f.vendor} (${new URL(f.url).hostname}): ${(e as Error).message}`);
    }
  }
  return { items, errors };
}

/** The Wikipedia article for an event: the first opensearch title that carries every non-version token of the event's name. */
export async function wikiArticle(http: Http, name: string, contactUrl: string): Promise<string | null> {
  const body = (await getJson(http, `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(name)}&limit=3&format=json`, { "User-Agent": radarUa(contactUrl) })) as unknown[];
  const titles = Array.isArray(body?.[1]) ? (body[1] as string[]) : [];
  const want = name.toLowerCase().split(/[\s-]+/).filter((t) => t && !/^v?\d+(\.\d+)*$/.test(t));
  return titles.find((t) => want.every((w) => t.toLowerCase().includes(w))) ?? null;
}

const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10).replace(/-/g, "");

/** Daily pageviews of one article (user agents, all access). */
export async function wikiViews(http: Http, article: string, fromMs: number, toMs: number, contactUrl: string): Promise<{ day: string; v: number }[]> {
  const body = (await getJson(http, `https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user/${encodeURIComponent(article.replace(/ /g, "_"))}/daily/${ymd(fromMs)}/${ymd(toMs)}`, { "User-Agent": radarUa(contactUrl) })) as { items?: { timestamp?: string; views?: number }[] };
  return (body.items ?? []).filter((i) => i.timestamp && typeof i.views === "number").map((i) => ({ day: `${i.timestamp!.slice(0, 4)}-${i.timestamp!.slice(4, 6)}-${i.timestamp!.slice(6, 8)}`, v: i.views! }));
}

/** Attention without an article: HN story points per day for the name since t0 - 30 d (class basis `hn`). */
export async function hnAttention(http: Http, name: string, sinceMs: number, ua?: string): Promise<{ day: string; v: number }[]> {
  const q = new URLSearchParams({ query: name, tags: "story", numericFilters: `created_at_i>${Math.floor(sinceMs / 1000)}`, hitsPerPage: "200" });
  const body = (await getJson(http, `https://hn.algolia.com/api/v1/search?${q}`, ua ? { "User-Agent": ua } : {})) as { hits?: Record<string, unknown>[] };
  const byDay = new Map<string, number>();
  for (const h of body.hits ?? []) {
    const at = isoOrNull(h["created_at"]);
    if (at) byDay.set(at.slice(0, 10), (byDay.get(at.slice(0, 10)) ?? 0) + (num(h["points"]) ?? 0));
  }
  return [...byDay.entries()].sort().map(([day, v]) => ({ day, v }));
}

/** Product Hunt with PRODUCTHUNT_TOKEN: the GraphQL v2 posts of the last 36 h (free), AI only. */
export async function fetchProductHuntToken(http: Http, token: string, now: Date, ua?: string): Promise<RawItem[]> {
  const after = new Date(now.getTime() - 36 * H).toISOString();
  const query = `query { posts(order: VOTES, postedAfter: "${after}", first: 30) { edges { node { id name tagline votesCount url createdAt topics { edges { node { name } } } } } } }`;
  const r = await http("https://api.producthunt.com/v2/api/graphql", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json", "User-Agent": ua ?? radarUa() }, body: JSON.stringify({ query }) });
  if (!r.ok) throw new Error(`api.producthunt.com answered ${r.status}`);
  const body = (await r.json()) as { data?: { posts?: { edges?: { node: Record<string, unknown> }[] } } };
  return productHuntRows((body.data?.posts?.edges ?? []).map((e) => {
    const n = e.node;
    const topics = ((n["topics"] as { edges?: { node: { name: string } }[] } | undefined)?.edges ?? []).map((t) => t.node.name);
    return { name: n["name"], tagline: n["tagline"], votes: n["votesCount"], url: n["url"], topics, date: n["createdAt"], id: n["id"] };
  }));
}

function productHuntRows(rows: Record<string, unknown>[]): RawItem[] {
  return rows.flatMap((r) => {
    const name = str(r["name"]);
    if (!name) return [];
    const topics = Array.isArray(r["topics"]) ? (r["topics"] as unknown[]).map(String) : [];
    if (!topics.includes("Artificial Intelligence") && !AI_LEXICON.test(`${name} ${str(r["tagline"]) ?? ""}`)) return [];
    const url = str(r["url"]);
    return [{ source: "producthunt" as const, externalId: str(r["id"]) ?? url ?? name, title: name, url, metric: num(r["votes"]), rank: null, sourceTime: isoOrNull(r["date"]), isLaunch: false, meta: { tagline: str(r["tagline"]), topics } }];
  });
}

/** Apify `s-r/producthunt-launches` rows. */
export const productHuntItems = (rows: unknown[]): RawItem[] => productHuntRows(rows.filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === "object"));

/** Apify `apidojo/tweet-scraper` rows: a watched vendor's launch phrase is a launch ping; other tweets attach by name. */
export function xItems(rows: unknown[]): RawItem[] {
  const seen = new Set<string>();
  return rows.flatMap((x) => {
    if (!x || typeof x !== "object") return [];
    const r = x as Record<string, unknown>;
    const id = str(r["id"]);
    const text = str(r["text"]) ?? str(r["fullText"]);
    if (!id || !text || seen.has(id)) return [];
    seen.add(id);
    const author = ((r["author"] ?? {}) as Record<string, unknown>)["userName"];
    const handle = String(author ?? "").toLowerCase();
    const vendor = VENDOR_X_HANDLES.includes(handle);
    return [{ source: "x" as const, externalId: id, title: text.slice(0, 280), url: str(r["url"]), metric: num(r["likeCount"]), rank: null, sourceTime: isoOrNull(r["createdAt"]), isLaunch: vendor && LAUNCH_RE.test(text), meta: { author: handle, vendor, retweets: num(r["retweetCount"]) } }];
  });
}

/** Apify `rastriq/tiktok-trends-scraper` hashtag rows that match the AI lexicon (metric = rank, lower is better). */
export function tiktokItems(rows: unknown[]): RawItem[] {
  return rows.flatMap((x) => {
    if (!x || typeof x !== "object") return [];
    const r = x as Record<string, unknown>;
    const tag = str(r["hashtag_name"]);
    // Hashtags run words together (veo3, soraai): test the split forms too.
    const probe = tag ? `${tag} ${normTokens(tag).join(" ")} ${tag.replace(/ai$/i, " ai")}` : "";
    if (!tag || (r["type"] !== undefined && r["type"] !== "hashtag" && r["type"] !== "hashtags") || !AI_LEXICON.test(probe)) return [];
    return [{ source: "tiktok_cc" as const, externalId: tag.toLowerCase(), title: `#${tag}`, url: str(r["detail_url"]), metric: num(r["rank"]), rank: num(r["rank"]), sourceTime: null, isLaunch: false, meta: { views: num(r["video_views"]), posts: num(r["publish_count"]) } }];
  });
}
