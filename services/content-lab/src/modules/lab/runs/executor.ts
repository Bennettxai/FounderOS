import { Logger } from "@nestjs/common";
import { APIFY_ACTORS, ApifyService } from "../../scraping/apify.service";
import { normalizeApifyResults, nonNegative } from "../../../shared/utils/post-normalizer";
import type { ScrapingPlatform } from "../../../shared/types/platform";
import { QUEUE_NAMES } from "../../../config/constants";
import { demoApifyFetch, isDemoWorkspace } from "../../internal/demo-workspace";
import { runAborts, takeRunToken } from "../../internal/lab.service";
import type { WorkspaceTx } from "../../internal/workspace-tx";
import { planSnapshots } from "../snapshots/planner";
import type { LabPlatform } from "../measure/types";
import * as store from "../store/lab.store";
import type { SttService } from "../transcribe/stt";
import { productHuntItems, tiktokItems, xItems, type RawItem } from "../radar/fetch";
import { runPipeline } from "../radar/pipeline";
import { PRODUCTHUNT_INPUT, RADAR_ACTORS, TIKTOK_CC_INPUT, xWatchInput, type RadarKind } from "../radar/sources";

type Boss = { send: (q: string, data: object, opts?: object) => Promise<string | null> };
type Row = store.RunRow["progress_json"]["rows"][number];

export const ANALYSIS_BATCH = 25;

const RADAR_PARSERS: Record<RadarKind, (items: unknown[]) => RawItem[]> = { radar_x: xItems, radar_tiktok: tiktokItems, radar_producthunt: productHuntItems };
const RADAR_STATUS_ID: Record<RadarKind, string> = { radar_x: "x", radar_tiktok: "tiktok_cc", radar_producthunt: "producthunt" };

/** Single-post inputs per platform (GladOS 04 §4.1). */
export function singlePostInput(platform: LabPlatform, urls: string[]): unknown {
  switch (platform) {
    case "instagram":
      return { username: urls, resultsLimit: urls.length, dataDetailLevel: "detailedData" };
    case "tiktok":
      return { postURLs: urls, resultsPerPage: 1, shouldDownloadVideos: false, shouldDownloadCovers: false };
    case "youtube":
      return { startUrls: urls.map((url) => ({ url })), maxResults: urls.length };
    case "linkedin":
      return { targetUrls: urls, maxPosts: 1 };
    default:
      return { startUrls: urls.map((url) => ({ url })) };
  }
}

/**
 * Executes one Go-started run (§6.5, §6.6 step 5): metered Apify calls under
 * the run's max_usd with the run's own key, posts and metrics written under
 * RLS, one outbox row per Apify run, then the W2 producer: `analysis` jobs in
 * batches of 25 for posts without an analysis, and a measures recompute.
 */
export class RunExecutor {
  private readonly log = new Logger("RunExecutor");

  constructor(private readonly tx: WorkspaceTx, private readonly apify: ApifyService, private readonly boss: Boss | undefined, private readonly stt?: SttService) {}

  /** W12-16: the demo workspace's Apify, answered in this process (demo-workspace.ts). */
  private demoApify(): ApifyService {
    const a = new ApifyService({ get: () => "local" } as never);
    a.fetchImpl = demoApifyFetch();
    a.pollMs = 1;
    return a;
  }

  async execute(ws: string, runId: string): Promise<store.RunRow | null> {
    const [run, demo] = await this.tx.run(ws, async (c) => [await store.getRun(c, runId), await isDemoWorkspace(c)] as const);
    if (!run || run.state !== "queued") return run;
    const token = demo ? undefined : takeRunToken(run.id);
    if (demo) takeRunToken(run.id);
    const apify = demo ? this.demoApify() : this.apify;
    const abort = new AbortController();
    runAborts.set(run.id, abort);
    const rows: Row[] = [];
    let spent = 0;
    let unknown = false;
    const setProgress = (extra: Partial<Parameters<typeof store.updateRun>[2]> = {}) => this.tx.run(ws, (c) => store.updateRun(c, run.id, { progress: { rows }, ...extra }));
    await setProgress({ state: "running", started: true });
    try {
      const jobs = await this.jobs(ws, run);
      for (const j of jobs) rows.push({ kind: run.kind, platform: j.platform, state: "queued", done: 0, total: j.total, cost_usd: null });
      await setProgress();
      for (let i = 0; i < jobs.length; i++) {
        if (abort.signal.aborted) break;
        const j = jobs[i];
        rows[i].state = "running";
        await setProgress();
        if (j.kind === "transcribe" && demo) {
          // The demo workspace's posts carry their words already: no speech to text.
          Object.assign(rows[i], { state: "done", done: (j.postIds ?? []).length, cost_usd: 0 });
          continue;
        }
        if (j.kind === "transcribe") {
          if (!this.stt) throw new Error("Speech to text is not set up on the service.");
          const out = await this.stt.transcribeRun(ws, run.id, j.postIds ?? []);
          spent += out.costUsd ?? 0;
          unknown ||= out.costUsd === null;
          Object.assign(rows[i], { state: "done", done: out.done, cost_usd: out.costUsd });
          continue;
        }
        const left = Math.max(0, run.max_usd - spent);
        if (left <= 0) {
          rows[i].state = "skipped";
          continue;
        }
        const res = await apify.runMetered(j.actor ?? APIFY_ACTORS[j.platform as ScrapingPlatform].actorId, j.input, { token, maxTotalChargeUsd: Math.round(left * 100) / 100, signal: abort.signal });
        if (j.radar) {
          // A priced Radar source: its rows become pings in the workspace's Radar pipeline (§6.4 M5).
          const raw = RADAR_PARSERS[j.radar](res.items);
          const now = new Date();
          await this.tx.run(ws, async (c) => {
            await runPipeline(c, raw, now, { [RADAR_STATUS_ID[j.radar!]]: { okAt: res.status === "SUCCEEDED" ? now.toISOString() : null, error: res.status === "SUCCEEDED" ? null : `Apify run ${res.status.toLowerCase()}`, items: raw.length } });
            await store.writeOutbox(c, { run_id: run.id, kind: "apify", provider: "apify", quantity: res.items.length, unit: "item", cost_usd: res.usageTotalUsd, provider_ref: `apify:${res.runId}` });
            await store.updateRun(c, run.id, { apify_run_id: res.runId });
          });
          if (res.usageTotalUsd === null) unknown = true;
          spent += res.usageTotalUsd ?? 0;
          Object.assign(rows[i], { state: res.status === "SUCCEEDED" ? "done" : res.status.toLowerCase(), done: raw.length, cost_usd: res.usageTotalUsd });
          await setProgress();
          continue;
        }
        const normalized = normalizeApifyResults(j.platform as ScrapingPlatform, res.items);
        const at = new Date().toISOString();
        await this.tx.run(ws, async (c) => {
          for (const p of normalized) {
            if (!p.post_url) continue;
            const creatorId = j.creatorId ?? (await this.creatorFor(c, j, p.post_url));
            if (!creatorId) continue;
            await store.upsertPostRead(c, {
              creatorId, platform: j.platform, postUrl: p.post_url, externalId: p.external_id ?? null, caption: p.caption ?? "", contentType: p.content_type ?? null,
              postedAt: p.posted_at ?? null, thumbnailUrl: p.thumbnail_url ?? null, mediaUrl: p.media_url ?? null, durationS: p.duration_seconds || null, transcript: p.transcript || null,
              metrics: { capturedAt: at, views: p.views ?? null, likes: p.likes ?? null, comments: p.comments ?? null, shares: p.shares ?? null, saves: p.saves ?? null, quotes: p.quotes ?? null },
              readKind: run.kind === "sync" || run.kind === "verify" ? "sync" : "snapshot",
              targetAgeH: j.targets?.get(p.post_url) ?? null,
            });
          }
          if (j.creatorId) {
            const followers = (res.items as Record<string, unknown>[]).map((x) => nonNegative(x["ownerFollowersCount"], (x["authorMeta"] as Record<string, unknown> | undefined)?.["fans"], (x["author"] as Record<string, unknown> | undefined)?.["followers"])).find((x) => x !== null);
            await store.snapshotCreator(c, j.creatorId, at, { followers: followers ?? null, following: null, totalPosts: null });
          }
          await store.writeOutbox(c, { run_id: run.id, kind: "apify", provider: "apify", quantity: res.items.length, unit: "item", cost_usd: res.usageTotalUsd, provider_ref: `apify:${res.runId}` });
          await store.updateRun(c, run.id, { apify_run_id: res.runId });
        });
        if (res.usageTotalUsd === null) unknown = true;
        spent += res.usageTotalUsd ?? 0;
        Object.assign(rows[i], { state: res.status === "SUCCEEDED" ? "done" : res.status.toLowerCase(), done: normalized.length, cost_usd: res.usageTotalUsd });
        await setProgress();
      }
      const stopped = abort.signal.aborted;
      await setProgress({ state: stopped ? "stopped" : "done", finished: true, actual_usd: unknown && spent === 0 ? null : spent, actual_source: unknown ? "unknown" : run.kind === "transcribe" ? "minutes" : "apify_run" });
      await this.afterRun(ws, run.id);
    } catch (e) {
      const msg = ((e as Error).message ?? "Run failed.").replace(token ?? "\u0000", "[redacted]").slice(0, 500);
      this.log.error(`run ${run.id} failed: ${msg}`);
      await setProgress({ state: "failed", finished: true, error: msg, actual_usd: spent || null, actual_source: spent ? "apify_run" : "unknown" });
    } finally {
      runAborts.delete(run.id);
    }
    return this.tx.run(ws, (c) => store.getRun(c, run.id));
  }

  /** W2: analysis for every post without one, in batches of 25, then a recompute. */
  async afterRun(ws: string, runId: string): Promise<void> {
    if (!this.boss) return;
    const ids = await this.tx.run(ws, (c) => store.postsWithoutAnalysis(c));
    for (let i = 0; i < ids.length; i += ANALYSIS_BATCH) {
      await this.boss.send(QUEUE_NAMES.ANALYSIS, { workspace_id: ws, run_id: runId, post_ids: ids.slice(i, i + ANALYSIS_BATCH) });
    }
    await this.boss.send(QUEUE_NAMES.LAB_MEASURE, { workspace_id: ws, run_id: runId });
  }

  private async creatorFor(c: Parameters<typeof store.getSource>[0], _j: unknown, postUrl: string): Promise<string | null> {
    const r = await c.query<{ creator_id: string }>(`SELECT creator_id FROM public.posts WHERE post_url = $1`, [postUrl]);
    return r.rows[0]?.creator_id ?? null;
  }

  private async jobs(ws: string, run: store.RunRow) {
    type Job = { kind: string; platform: LabPlatform; input: unknown; total: number; creatorId?: string; postIds?: string[]; targets?: Map<string, number>; actor?: string; radar?: RadarKind };
    return this.tx.run(ws, async (c): Promise<Job[]> => {
      if (run.kind === "radar_x") {
        const handles = (await store.listSources(c, { limit: 500 })).items.filter((s) => !s.paused && s.kind === "watch" && s.platform === "twitter").map((s) => s.handle);
        if (handles.length === 0) return [];
        const st = await c.query<{ value: Record<string, { okAt: string | null }> }>(`SELECT value FROM public.lab_priors WHERE key = 'radar:status'`);
        const input = xWatchInput(handles, st.rows[0]?.value?.["x"]?.okAt ?? null);
        return [{ kind: run.kind, platform: "twitter", input, total: input.maxItems, actor: RADAR_ACTORS.radar_x, radar: "radar_x" }];
      }
      if (run.kind === "radar_tiktok") return [{ kind: run.kind, platform: "tiktok", input: TIKTOK_CC_INPUT, total: TIKTOK_CC_INPUT.maxItemsPerType, actor: RADAR_ACTORS.radar_tiktok, radar: "radar_tiktok" }];
      if (run.kind === "radar_producthunt") return [{ kind: run.kind, platform: "producthunt" as LabPlatform, input: PRODUCTHUNT_INPUT, total: PRODUCTHUNT_INPUT.limit, actor: RADAR_ACTORS.radar_producthunt, radar: "radar_producthunt" }];
      if (run.kind === "sync" || run.kind === "verify") {
        const limit = run.kind === "verify" ? 1 : Math.min(100, Number(run.scope_json["limit"] ?? 30) || 30);
        const srcs = (await store.listSources(c, { limit: 500 })).items.filter((s) => !s.paused && s.kind !== "watch");
        return srcs.map((s) => ({ kind: run.kind, platform: s.platform as LabPlatform, input: APIFY_ACTORS[s.platform as ScrapingPlatform].buildInput([s.handle], limit), total: limit, creatorId: s.id }));
      }
      if (run.kind === "snapshots" || run.kind === "x") {
        const owned = await c.query(`SELECT p.id, p.post_url, p.platform::text AS platform, p.posted_at, c.lab_paused, c.handle FROM public.posts p JOIN public.creators c ON c.id = p.creator_id WHERE c.lab_kind = 'owned' AND p.posted_at > now() - interval '15 days'`);
        const reads = await c.query(`SELECT post_id, captured_at FROM public.post_metrics WHERE post_id = ANY($1::uuid[])`, [owned.rows.map((r) => r.id)]);
        const posts = owned.rows.filter((r) => (run.kind === "x") === (r.platform === "twitter")).map((r) => ({ id: r.id, platform: r.platform as LabPlatform, postedAt: new Date(r.posted_at).toISOString(), owned: true, paused: r.lab_paused, reads: reads.rows.filter((x) => x.post_id === r.id).map((x) => ({ capturedAt: new Date(x.captured_at).toISOString() })) }));
        const plan = planSnapshots(posts, new Date(), { usedCents: Number(run.scope_json["line_used_cents"] ?? 0), capCents: Number(run.scope_json["line_cap_cents"] ?? 1_000_000) });
        return plan.reads.map((r) => {
          const urls = r.posts.map((d) => owned.rows.find((x) => x.id === d.postId)!.post_url as string);
          const targets = new Map(r.posts.map((d) => [owned.rows.find((x) => x.id === d.postId)!.post_url as string, d.targetH]));
          if (r.platform === "twitter") {
            const handles = [...new Set(r.posts.map((d) => owned.rows.find((x) => x.id === d.postId)!.handle as string))];
            return { kind: run.kind, platform: r.platform, input: APIFY_ACTORS.twitter.buildInput(handles, 50), total: r.posts.length, targets };
          }
          return { kind: run.kind, platform: r.platform, input: singlePostInput(r.platform, urls), total: r.posts.length, targets };
        });
      }
      if (run.kind === "transcribe") {
        const r = await c.query<{ id: string }>(`SELECT p.id FROM public.posts p WHERE (p.transcript IS NULL OR p.transcript = '') AND p.platform::text IN ('instagram', 'youtube') AND p.media_url IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM public.lab_transcripts t WHERE t.post_id = p.id) ORDER BY p.posted_at DESC LIMIT 50`);
        return r.rows.length ? [{ kind: "transcribe", platform: "instagram", input: null, total: r.rows.length, postIds: r.rows.map((x) => x.id) }] : [];
      }
      return [];
    });
  }
}
