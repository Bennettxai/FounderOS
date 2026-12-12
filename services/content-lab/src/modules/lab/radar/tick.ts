/**
 * The `lab-radar` free job (M03 §6.5): HN, Hugging Face, GitHub and vendor
 * posts hourly; Wikipedia attention daily. Fetches once per tick (the
 * sources are public and the same for every workspace), then runs each
 * workspace's pipeline in its own RLS transaction. A failing source marks
 * only itself; the tick goes on.
 */
import { Logger } from "@nestjs/common";
import { withoutDemo } from "../../internal/demo-workspace";
import type { WorkspaceTx } from "../../internal/workspace-tx";
import { workspaceIds } from "../jobs";
import { fetchGithub, fetchHfModels, fetchHfSpaces, fetchHn, fetchProductHuntToken, fetchVendor, githubTrust, hnAttention, wikiArticle, wikiViews, type Http, type RawItem } from "./fetch";
import { applyAttention, attentionTargets, persistWindows, pruneItems, runPipeline, writeStatus, type PipelineResult } from "./pipeline";
import type { AttentionDay } from "./rules";
import { radarUa, vendorFeeds, type RadarEnv, type SourceStatus } from "./sources";

const log = new Logger("LabRadar");
const H = 3_600_000;
const DAY = 24 * H;
/** GitHub fake-star checks per tick (with a token each costs about 21 core requests). */
export const GITHUB_TRUST_PER_TICK = 3;
/** Wikimedia requests per tick, one a second (GladOS 05 §3.6). */
export const WIKI_PER_TICK = 40;

export type FreeFetch = { items: RawItem[]; status: Record<string, SourceStatus> };

/** Every hourly free source, once. */
export async function fetchFree(http: Http, env: RadarEnv, now: Date): Promise<FreeFetch> {
  const ua = radarUa(env.contactUrl);
  const items: RawItem[] = [];
  const status: Record<string, SourceStatus> = {};
  const at = now.toISOString();
  const run = async (id: string, fn: () => Promise<RawItem[]>) => {
    try {
      const got = await fn();
      items.push(...got);
      status[id] = { okAt: at, error: null, items: got.length };
    } catch (e) {
      status[id] = { okAt: null, error: (e as Error).message.slice(0, 200), items: null };
      log.warn(`radar ${id}: ${(e as Error).message}`);
    }
  };
  await run("hn", () => fetchHn(http, now, ua));
  await run("hf", async () => [...(await fetchHfModels(http, ua)), ...(await fetchHfSpaces(http, ua))]);
  await run("github", async () => {
    const repos = await fetchGithub(http, now, env.githubToken, ua);
    // The fake-star check only for repos that could qualify, the biggest first, a few a tick.
    const check = repos.filter((r) => (r.metric ?? 0) >= 100).sort((a, b) => (b.metric ?? 0) - (a.metric ?? 0)).slice(0, env.githubToken ? GITHUB_TRUST_PER_TICK : 10);
    for (const r of check) r.meta["trust"] = await githubTrust(http, r, now, env.githubToken, ua);
    return repos;
  });
  const feeds = vendorFeeds(env);
  const direct = feeds.filter((f) => !env.rsshubUrl || !f.url.startsWith(env.rsshubUrl.replace(/\/+$/, "")));
  const viaHub = feeds.filter((f) => !direct.includes(f));
  await run("vendor", async () => {
    const v = await fetchVendor(http, direct, ua);
    if (v.items.length === 0 && v.errors.length) throw new Error(v.errors.join("; "));
    return v.items;
  });
  if (viaHub.length) await run("vendor_rsshub", async () => {
    const v = await fetchVendor(http, viaHub, ua);
    if (v.items.length === 0 && v.errors.length) throw new Error(v.errors.join("; "));
    return v.items;
  });
  if (env.productHuntToken) await run("producthunt", () => fetchProductHuntToken(http, env.productHuntToken!, now, ua));
  return { items, status };
}

/** The hourly tick: fetch once, then every workspace's pipeline. The demo workspace is left out, and with only it there is nothing to fetch (W12-16). */
export async function radarHourly(tx: WorkspaceTx, http: Http, env: RadarEnv, now = new Date(), wsIds?: string[]): Promise<Record<string, PipelineResult>> {
  const out: Record<string, PipelineResult> = {};
  const ids = await withoutDemo(tx, wsIds ?? (await workspaceIds(tx)));
  if (ids.length === 0) return out;
  const fetched = await fetchFree(http, env, now);
  for (const ws of ids) out[ws] = await tx.run(ws, (c) => runPipeline(c, fetched.items, now, fetched.status));
  return out;
}

/**
 * The daily tick: each confirmed event's attention series (Wikipedia
 * pageviews with LAB_CONTACT_URL, else HN points per day), the class rule,
 * new waves, and pruning. Series are fetched outside the transaction and
 * shared across workspaces by event name.
 */
export async function radarDaily(tx: WorkspaceTx, http: Http, env: RadarEnv, now = new Date(), wsIds?: string[]): Promise<{ classified: number; wiki: SourceStatus }> {
  const cache = new Map<string, { series: AttentionDay[]; basis: "wikipedia" | "hn"; article: string | null }>();
  let wikiCalls = 0;
  let classified = 0;
  const wiki: SourceStatus = env.contactUrl ? { okAt: now.toISOString(), error: null, items: 0 } : { okAt: null, error: null, items: null };
  for (const ws of await withoutDemo(tx, wsIds ?? (await workspaceIds(tx)))) {
    const targets = await tx.run(ws, (c) => attentionTargets(c, now));
    const series: { e: (typeof targets)[number]; a: { series: AttentionDay[]; basis: "wikipedia" | "hn"; article: string | null } }[] = [];
    for (const e of targets) {
      let a = cache.get(e.key);
      if (!a) {
        try {
          const from = Date.parse(e.t0) - 14 * DAY;
          let article: string | null = e.wikiArticle || null;
          if (env.contactUrl && wikiCalls < WIKI_PER_TICK - 1) {
            if (e.wikiArticle === null) {
              article = await wikiArticle(http, e.name, env.contactUrl);
              wikiCalls++;
            }
            if (article) {
              a = { series: await wikiViews(http, article, from, now.getTime(), env.contactUrl), basis: "wikipedia", article };
              wikiCalls++;
              wiki.items = (wiki.items ?? 0) + 1;
            }
          }
          a ??= { series: await hnAttention(http, e.name, Date.parse(e.t0) - 30 * DAY, radarUa(env.contactUrl)), basis: "hn", article: article ?? (env.contactUrl ? "" : null) };
          cache.set(e.key, a);
        } catch (err) {
          if (env.contactUrl) wiki.error = (err as Error).message.slice(0, 200);
          continue;
        }
      }
      series.push({ e, a });
    }
    await tx.run(ws, async (c) => {
      for (const { e, a } of series) if ((await applyAttention(c, e, a, now)) !== e.klass) classified++;
      await pruneItems(c, now);
      await persistWindows(c, now);
      if (env.contactUrl) await writeStatus(c, { wikipedia: wiki });
    });
  }
  return { classified, wiki };
}
