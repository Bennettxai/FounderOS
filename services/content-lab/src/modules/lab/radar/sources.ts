/**
 * The Radar's sources (M03 §6.4 M5, §6.5; GladOS 05 §3, §19): what each
 * reads, what it needs, and its state. Free sources run in the fork's
 * `lab-radar` job; priced ones (X watch list, TikTok Creative Center,
 * Product Hunt) are Apify runs Go starts on the `apify.radar_*` lines.
 */
import type { PlanEstimate } from "../spend/pricing";
import type { RadarFamily } from "./rules";

export type RadarSourceRow = "hn" | "hf" | "github" | "vendor" | "vendor_rsshub" | "wikipedia" | "x" | "producthunt" | "tiktok_cc";
export type RadarSourceState = "live" | "not_set_up" | "error";

export const RADAR_UA = "FounderOS-ContentLab/1.0";
/** Wikimedia answers 429 to a User-Agent without a contact; the contact URL goes in it (GladOS 05 §3). */
export const radarUa = (contactUrl?: string | null) => (contactUrl ? `${RADAR_UA} (+${contactUrl})` : RADAR_UA);

export type VendorFeed = { vendor: string; url?: string; rsshub?: string; lexicon?: boolean };
/** Vendor posts: native RSS or Atom, read directly; pages without a feed need an RSSHub route (RSSHUB_URL; no public fallback). */
export const VENDOR_FEEDS: readonly VendorFeed[] = [
  { vendor: "openai", url: "https://openai.com/news/rss.xml" },
  { vendor: "google", url: "https://blog.google/technology/ai/rss/" },
  { vendor: "google", url: "https://blog.google/products/gemini/rss/" },
  { vendor: "deepmind", url: "https://deepmind.google/blog/rss.xml" },
  { vendor: "mistral", url: "https://mistral.ai/news/rss" },
  { vendor: "meta", url: "https://about.fb.com/news/feed/", lexicon: true },
  { vendor: "huggingface", url: "https://huggingface.co/blog/feed.xml" },
  { vendor: "qwen", url: "https://qwenlm.github.io/blog/index.xml" },
  { vendor: "github", url: "https://github.blog/changelog/feed/", lexicon: true },
  // No RSS on these pages (GladOS read their links instead). RSSHub routes, not yet checked live (UPSTREAM.md).
  { vendor: "anthropic", rsshub: "/anthropic/news" },
  { vendor: "meta", rsshub: "/meta/ai/blog" },
];

export type RadarEnv = { contactUrl: string | null; rsshubUrl: string | null; githubToken: string | null; productHuntToken: string | null };
export const radarEnv = (get: (k: string) => string | undefined): RadarEnv => ({
  contactUrl: get("LAB_CONTACT_URL") || null,
  rsshubUrl: get("RSSHUB_URL") || null,
  githubToken: get("GITHUB_TOKEN") || null,
  productHuntToken: get("PRODUCTHUNT_TOKEN") || null,
});

/** The feeds a tick reads: every direct feed, and the RSSHub ones only with RSSHUB_URL. */
export function vendorFeeds(env: Pick<RadarEnv, "rsshubUrl">): { vendor: string; url: string; lexicon: boolean }[] {
  return VENDOR_FEEDS.flatMap((f) => {
    if (f.url) return [{ vendor: f.vendor, url: f.url, lexicon: Boolean(f.lexicon) }];
    if (f.rsshub && env.rsshubUrl) return [{ vendor: f.vendor, url: `${env.rsshubUrl.replace(/\/+$/, "")}${f.rsshub}`, lexicon: Boolean(f.lexicon) }];
    return [];
  });
}

export type SourceStatus = { okAt: string | null; error: string | null; items: number | null };
export type RadarSourceView = { id: RadarSourceRow; label: string; family: RadarFamily | null; cadence: string; cost: "free" | "priced"; line: string | null; state: RadarSourceState; detail: string | null; setup: string | null };

const SERVICE_SETUP = "/connections#contentlab";
const APIFY_SETUP = "/connections#apify";

/** Every source's state (§3.11 honesty): Not set up says what is missing and where to set it. */
export function sourceStates(o: { env: { contact: boolean; rsshub: boolean; githubToken: boolean; productHuntToken: boolean }; apify: boolean; watchHandles: number; status: Record<string, SourceStatus> }): RadarSourceView[] {
  const err = (id: string) => o.status[id]?.error ?? null;
  const free = (id: RadarSourceRow, label: string, family: RadarFamily | null, cadence: string, detail: string | null = null): RadarSourceView => ({
    id, label, family, cadence, cost: "free", line: null, state: err(id) ? "error" : "live", detail: err(id) ?? detail, setup: err(id) ? SERVICE_SETUP : null,
  });
  const needs = (id: RadarSourceRow, label: string, family: RadarFamily | null, cadence: string, cost: "free" | "priced", line: string | null, missing: string | null, setup: string): RadarSourceView =>
    missing
      ? { id, label, family, cadence, cost, line, state: "not_set_up", detail: missing, setup }
      : { id, label, family, cadence, cost, line, state: err(id) ? "error" : "live", detail: err(id), setup: err(id) ? setup : null };
  return [
    free("hn", "Hacker News", "hn", "hourly"),
    free("hf", "Hugging Face models and spaces", "hf", "hourly"),
    free("github", "GitHub", "github", "hourly", o.env.githubToken ? null : "No GITHUB_TOKEN: the fake-star check is off, so only organisations and accounts older than 180 days count."),
    free("vendor", "Vendor posts", "vendor", "hourly"),
    needs("vendor_rsshub", "Vendor pages through RSSHub (Anthropic, Meta AI)", "vendor", "hourly", "free", null, o.env.rsshub ? null : "Set RSSHUB_URL in the Content Lab service's .env. These pages have no feed of their own.", SERVICE_SETUP),
    needs("wikipedia", "Wikipedia pageviews (spike or adopted)", null, "daily", "free", null, o.env.contact ? null : "Set LAB_CONTACT_URL in the Content Lab service's .env. Wikimedia asks for a contact in the User-Agent.", SERVICE_SETUP),
    needs("x", "X watch list", "x", "hourly", "priced", "apify.radar_x", !o.apify ? "Needs an Apify key." : o.watchHandles === 0 ? "Add X accounts to watch in Setup, Sources." : null, !o.apify ? APIFY_SETUP : "?setup=sources"),
    needs("tiktok_cc", "TikTok Creative Center", "tiktok", "daily", "priced", "apify.radar_tiktok", o.apify ? null : "Needs an Apify key.", APIFY_SETUP),
    o.env.productHuntToken
      ? free("producthunt", "Product Hunt (token)", "producthunt", "hourly")
      : needs("producthunt", "Product Hunt", "producthunt", "daily", "priced", "apify.radar_producthunt", o.apify ? null : "Needs an Apify key or PRODUCTHUNT_TOKEN.", APIFY_SETUP),
  ];
}

// ---- priced runs: actors, inputs and prices ----

export const RADAR_KINDS = ["radar_x", "radar_tiktok", "radar_producthunt"] as const;
export type RadarKind = (typeof RADAR_KINDS)[number];
export const RADAR_ACTORS: Record<RadarKind, string> = { radar_x: "apidojo/tweet-scraper", radar_tiktok: "rastriq/tiktok-trends-scraper", radar_producthunt: "s-r/producthunt-launches" };

export const X_WATCH_MAX_HANDLES = 20;
export const X_WATCH_MAX_ITEMS = 100;

/** One OR-combined `from:` query per 20 watched handles (a query per handle would pay the 50-tweet minimum each). */
export function xWatchInput(handles: readonly string[], lastOkAt: string | null): { searchTerms: string[]; maxItems: number; sort: "Latest"; start?: string } {
  const hs = [...new Set(handles.map((h) => h.replace(/^@/, "").toLowerCase()).filter(Boolean))].sort();
  const terms: string[] = [];
  for (let i = 0; i < hs.length; i += X_WATCH_MAX_HANDLES) terms.push(`(${hs.slice(i, i + X_WATCH_MAX_HANDLES).map((h) => `from:${h}`).join(" OR ")}) -filter:replies`);
  const out: { searchTerms: string[]; maxItems: number; sort: "Latest"; start?: string } = { searchTerms: terms, maxItems: X_WATCH_MAX_ITEMS * terms.length, sort: "Latest" };
  if (lastOkAt) out.start = new Date(Date.parse(lastOkAt) - 24 * 3_600_000).toISOString().slice(0, 10);
  return out;
}
export const TIKTOK_CC_INPUT = { countries: ["US"], period: "7", maxItemsPerType: 50, trendTypes: ["hashtags"], includeDetails: false };
export const PRODUCTHUNT_INPUT = { period: "daily", date: "yesterday", limit: 30 };

/** Published actor prices (GladOS 05 §19, read 2026-10-11): per result, per start, and the per-query minimum. */
export const RADAR_PRICES: Record<RadarKind, { perItem: number; perRun: number; minPerQuery: number }> = {
  radar_x: { perItem: 0.4 / 1000, perRun: 0, minPerQuery: 50 },
  radar_tiktok: { perItem: 1.0 / 1000, perRun: 0.025, minPerQuery: 0 },
  radar_producthunt: { perItem: 0.00075, perRun: 0.002, minPerQuery: 0 },
};
export const RADAR_PRICE_SOURCE = "Apify actor listings for apidojo/tweet-scraper, rastriq/tiktok-trends-scraper and s-r/producthunt-launches, read 2026-10-11 (GladOS 05 §19)";

const round4 = (v: number) => Math.round(v * 10_000) / 10_000;

/** A radar run's plan: items, the estimate band (-15 % / +25 %) and why nothing runs when a prerequisite is missing. */
export function radarPlan(line: string, kind: RadarKind, o: { watchHandles: readonly string[]; productHuntToken: boolean; calibration: number }): PlanEstimate {
  let items = 0;
  let queries = 0;
  const skipped: { reason: string; platform: string }[] = [];
  if (kind === "radar_x") {
    queries = Math.ceil(new Set(o.watchHandles).size / X_WATCH_MAX_HANDLES);
    items = queries * X_WATCH_MAX_ITEMS;
    if (queries === 0) skipped.push({ reason: "no_watch_list", platform: "twitter" });
  } else if (kind === "radar_tiktok") {
    queries = 1;
    items = TIKTOK_CC_INPUT.maxItemsPerType;
  } else if (o.productHuntToken) {
    skipped.push({ reason: "token_path_free", platform: "producthunt" });
  } else {
    queries = 1;
    items = PRODUCTHUNT_INPUT.limit;
  }
  const p = RADAR_PRICES[kind];
  const usd = Math.max(items, p.minPerQuery * queries) * p.perItem + queries * p.perRun;
  const c = o.calibration > 0 ? o.calibration : 1;
  const point = usd * c;
  return { line, kind, items, est_usd: { low: round4(point * 0.85), point: round4(point), high: round4(point * 1.25) }, thinned: false, skipped, price_source: RADAR_PRICE_SOURCE, calibration: c };
}
