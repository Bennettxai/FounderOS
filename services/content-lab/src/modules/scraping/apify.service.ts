import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { AppEnv } from "../../config/env.validation";
import type { ScrapingPlatform } from "../../shared/types/platform";

export type { ScrapingPlatform };

export const PLATFORM_TIMEOUTS: Record<ScrapingPlatform, number> = {
  youtube: 120_000,
  instagram: 120_000,
  tiktok: 120_000,
  twitter: 120_000,
  linkedin: 120_000,
  facebook: 120_000,
};

/**
 * W13 (M03 §6.3, GladOS AC-04-3): the actor inputs CINTEL shipped disagreed
 * with 3 of 5 current Apify schemas. These are GladOS v2's verified inputs:
 * YouTube without downloadSubtitles; X `{searchTerms: ['from:h -filter:replies'],
 * maxItems >= 50}`; LinkedIn `targetUrls`; TikTok `shouldDownloadCovers: false`;
 * Instagram `dataDetailLevel: 'detailedData'` (billed as two events).
 */
export const X_MIN_ITEMS = 50;
export const APIFY_ACTORS: Record<
  ScrapingPlatform,
  { actorId: string; buildInput: (handles: string[], limit: number) => unknown }
> = {
  instagram: {
    actorId: "apify/instagram-post-scraper",
    buildInput: (handles, limit) => ({
      username: handles,
      resultsLimit: limit,
      dataDetailLevel: "detailedData",
      skipPinnedPosts: false,
    }),
  },
  youtube: {
    actorId: "streamers/youtube-scraper",
    buildInput: (handles, limit) => ({
      startUrls: handles.map((h) => ({ url: `https://www.youtube.com/@${h}/videos` })),
      maxResults: limit,
    }),
  },
  tiktok: {
    actorId: "clockworks/tiktok-scraper",
    buildInput: (handles, limit) => ({
      profiles: handles,
      resultsPerPage: limit,
      shouldDownloadVideos: false,
      shouldDownloadCovers: false,
    }),
  },
  twitter: {
    actorId: "apidojo/tweet-scraper",
    buildInput: (handles, limit) => ({
      searchTerms: handles.map((h) => `from:${h} -filter:replies`),
      maxItems: Math.max(X_MIN_ITEMS, limit),
      sort: "Latest",
    }),
  },
  linkedin: {
    actorId: "harvestapi/linkedin-profile-posts",
    buildInput: (handles, limit) => ({
      targetUrls: handles.map((h) => `https://www.linkedin.com/in/${h}/`),
      maxPosts: limit,
    }),
  },
  facebook: {
    actorId: "apify/facebook-posts-scraper",
    buildInput: (handles, limit) => ({
      startUrls: handles.map((h) => ({ url: `https://www.facebook.com/${h}/` })),
      resultsLimit: limit,
    }),
  },
};

/** One metered Apify run: its items and the charge from its own run record (§6.8). */
export type MeteredRun = { runId: string; status: string; items: unknown[]; usageTotalUsd: number | null };
export type RunOptions = { token?: string; maxTotalChargeUsd: number; timeoutMs?: number; pollMs?: number; signal?: AbortSignal };

@Injectable()
export class ApifyService {
  private readonly logger = new Logger(ApifyService.name);

  constructor(private readonly config: ConfigService<AppEnv, true>) {}

  /** Swappable for tests (the fork's fake Apify). */
  fetchImpl: typeof fetch = (...a) => fetch(...a);
  /** Run status poll interval (tests set 1 ms). */
  pollMs = 3000;

  private getToken(override?: string): string {
    // W15: one name, APIFY_TOKEN, overridden per run by the workspace key Go passes.
    const token = override || this.config.get("APIFY_TOKEN", { infer: true });
    if (!token) {
      throw new Error("APIFY_TOKEN is not configured");
    }
    return token;
  }

  /** Whether an install-level token exists (health details capability). */
  configured(): boolean {
    return Boolean(this.config.get("APIFY_TOKEN", { infer: true }));
  }

  /**
   * Runs an actor under a hard charge cap (maxTotalChargeUsd, LAB_RUN_MAX_USD)
   * with the run's own token, and reads the charge from the run record
   * (`usageTotalUsd`; null when the record doesn't carry it, live check LC-3).
   * The token is never logged.
   */
  async runMetered(actorId: string, input: unknown, opts: RunOptions): Promise<MeteredRun> {
    const token = this.getToken(opts.token);
    const f = this.fetchImpl;
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
    const act = actorId.replace("/", "~");
    const start = await f(`https://api.apify.com/v2/acts/${act}/runs?maxTotalChargeUsd=${encodeURIComponent(String(opts.maxTotalChargeUsd))}`, { method: "POST", headers, body: JSON.stringify(input), signal: opts.signal });
    if (!start.ok) throw new Error(`Apify refused the run: ${start.status} ${(await start.text()).replace(token, "[redacted]").slice(0, 300)}`);
    const run = ((await start.json()) as { data?: { id?: string; defaultDatasetId?: string; status?: string } }).data ?? {};
    if (!run.id) throw new Error("Apify returned no run id");
    const began = Date.now();
    let status = run.status ?? "READY";
    let record: Record<string, unknown> = {};
    while (status === "READY" || status === "RUNNING") {
      if (Date.now() - began > (opts.timeoutMs ?? 300_000)) throw new Error("Apify run timed out");
      if (opts.signal?.aborted) {
        await f(`https://api.apify.com/v2/actor-runs/${run.id}/abort`, { method: "POST", headers });
        status = "ABORTED";
        break;
      }
      await new Promise((r) => setTimeout(r, opts.pollMs ?? this.pollMs));
      const s = await f(`https://api.apify.com/v2/actor-runs/${run.id}`, { headers });
      if (!s.ok) throw new Error(`Apify run status failed: ${s.status}`);
      record = ((await s.json()) as { data?: Record<string, unknown> }).data ?? {};
      status = String(record["status"] ?? "");
    }
    const usage = typeof record["usageTotalUsd"] === "number" ? (record["usageTotalUsd"] as number) : null;
    let items: unknown[] = [];
    const dataset = (record["defaultDatasetId"] as string | undefined) ?? run.defaultDatasetId;
    // Aborted and timed-out runs were paid for: ingest what they returned.
    if (dataset && ["SUCCEEDED", "ABORTED", "TIMED-OUT"].includes(status)) {
      const r = await f(`https://api.apify.com/v2/datasets/${dataset}/items?clean=true`, { headers });
      if (r.ok) items = (await r.json()) as unknown[];
    }
    return { runId: run.id, status, items, usageTotalUsd: usage };
  }

  async runActor(
    actorId: string,
    input: unknown,
    timeout: number = 120_000,
  ): Promise<unknown[]> {
    const apiToken = this.getToken();
    const apiActorId = actorId.replace("/", "~");

    this.logger.log(`[apify] Starting actor: ${apiActorId}`);

    const runResponse = await fetch(
      `https://api.apify.com/v2/acts/${apiActorId}/runs`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiToken}`,
        },
        body: JSON.stringify(input),
      },
    );

    if (!runResponse.ok) {
      const error = await runResponse.text();
      throw new Error(`Failed to start Apify actor: ${error}`);
    }

    const runData = (await runResponse.json()) as {
      data?: { id?: string; defaultDatasetId?: string };
    };
    const runId = runData.data?.id;

    if (!runId) {
      throw new Error("No run ID returned from Apify");
    }

    this.logger.log(`[apify] Run started: ${runId}`);

    // Poll for completion
    const startTime = Date.now();
    let status = "RUNNING";

    while (status === "RUNNING" || status === "READY") {
      if (Date.now() - startTime > timeout) {
        throw new Error(`Apify run timed out after ${timeout}ms`);
      }

      await new Promise<void>((resolve) => setTimeout(resolve, 3000));

      const statusResponse = await fetch(
        `https://api.apify.com/v2/actor-runs/${runId}`,
        { headers: { Authorization: `Bearer ${apiToken}` } },
      );

      if (!statusResponse.ok) {
        throw new Error("Failed to check Apify run status");
      }

      const statusData = (await statusResponse.json()) as {
        data?: { status?: string };
      };
      status = statusData.data?.status ?? "";
      if (!status) {
        throw new Error(
          `Apify returned unexpected status response for run ${runId}`,
        );
      }
      this.logger.log(`[apify] Run status: ${status}`);
    }

    if (status !== "SUCCEEDED") {
      throw new Error(`Apify run failed with status: ${status}`);
    }

    const datasetId = runData.data?.defaultDatasetId;
    if (!datasetId) {
      throw new Error("No dataset ID returned from Apify");
    }

    const resultsResponse = await fetch(
      `https://api.apify.com/v2/datasets/${datasetId}/items`,
      { headers: { Authorization: `Bearer ${apiToken}` } },
    );

    if (!resultsResponse.ok) {
      throw new Error("Failed to fetch Apify results");
    }

    const results = (await resultsResponse.json()) as unknown[];
    this.logger.log(`[apify] Returned ${results.length} items`);

    return results;
  }

  async scrapeCreator(
    platform: ScrapingPlatform,
    handles: string[],
    limit: number,
  ): Promise<unknown[]> {
    const actorConfig = APIFY_ACTORS[platform];
    const input = actorConfig.buildInput(handles, limit);
    const timeout = PLATFORM_TIMEOUTS[platform];

    return this.runActor(actorConfig.actorId, input, timeout);
  }
}
