import { Inject, Injectable, Logger, Module, OnModuleInit, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { CRON_SCHEDULES, PG_BOSS_TOKEN, QUEUE_NAMES } from "../../config/constants";
import { AiModule } from "../ai/ai.module";
import { GeminiService } from "../ai/gemini.service";
import { InternalModule } from "../internal/internal.module";
import { WorkspaceTx } from "../internal/workspace-tx";
import { ApifyService } from "../scraping/apify.service";
import { ScrapingModule } from "../scraping/scraping.module";
import { analyzePosts } from "./analysis";
import { gradeLedger, housekeep, persistProfiles, recompute, sweepAnalysis, workspaceIds, writeBrief } from "./jobs";
import { RunExecutor } from "./runs/executor";
import { pickProvider, SttService } from "./transcribe/stt";
import { labHooks } from "./hooks";
import type { Http } from "./radar/fetch";
import { radarEnv, type RadarEnv } from "./radar/sources";
import { radarDaily, radarHourly } from "./radar/tick";

type Boss = {
  work: (q: string, opts: object, fn: (job: { id: string; data: Record<string, unknown> }) => Promise<unknown>) => Promise<unknown>;
  send: (q: string, data: object, opts?: object) => Promise<string | null>;
  schedule: (q: string, cron: string, data?: object, opts?: object) => Promise<unknown>;
};

/** The free schedules the fork owns (§6.5). Money jobs are Go's (W4). */
export const LAB_SCHEDULES: { queue: string; cron: string }[] = [
  { queue: QUEUE_NAMES.LAB_MEASURE, cron: CRON_SCHEDULES.LAB_MEASURE },
  { queue: QUEUE_NAMES.LAB_ANALYSIS_SWEEP, cron: CRON_SCHEDULES.LAB_ANALYSIS_SWEEP },
  { queue: QUEUE_NAMES.LAB_LEDGER, cron: CRON_SCHEDULES.LAB_LEDGER },
  { queue: QUEUE_NAMES.LAB_HOUSEKEEP, cron: CRON_SCHEDULES.LAB_HOUSEKEEP },
  { queue: QUEUE_NAMES.LAB_RADAR, cron: CRON_SCHEDULES.LAB_RADAR },
  { queue: QUEUE_NAMES.LAB_RADAR_DAILY, cron: CRON_SCHEDULES.LAB_RADAR_DAILY },
];

/** Runs a job for one workspace, or for every FounderOS workspace when the payload has none. */
async function each(tx: WorkspaceTx, data: Record<string, unknown>, fn: (ws: string) => Promise<unknown>): Promise<void> {
  const ws = typeof data["workspace_id"] === "string" ? [data["workspace_id"] as string] : await workspaceIds(tx);
  for (const w of ws) await fn(w);
}

@Injectable()
export class LabWorkers implements OnModuleInit {
  private readonly log = new Logger("LabWorkers");
  readonly executor: RunExecutor;
  readonly stt: SttService;

  constructor(
    private readonly tx: WorkspaceTx,
    private readonly apify: ApifyService,
    private readonly gemini: GeminiService,
    private readonly config: ConfigService,
    @Optional() @Inject(PG_BOSS_TOKEN) private readonly boss?: Boss,
  ) {
    const env = { OPENAI_API_KEY: config.get<string>("OPENAI_API_KEY"), GEMINI_API_KEY: config.get<string>("GEMINI_API_KEY"), LAB_STT_PROVIDER: config.get<string>("LAB_STT_PROVIDER") };
    this.stt = new SttService(tx, pickProvider(env), Number(config.get("LAB_STT_PRICE_PER_MIN_USD") ?? 0.006));
    this.executor = new RunExecutor(tx, apify, boss, this.stt);
    labHooks.analyze = (ws, runId, ids) => this.analyze(ws, runId, ids);
    labHooks.brief = () => this.briefAll();
  }

  async onModuleInit(): Promise<void> {
    const b = this.boss;
    if (!b) return;
    const tz = this.config.get<string>("LAB_TZ") || "UTC";
    for (const s of LAB_SCHEDULES) await b.schedule(s.queue, s.cron, {}, { tz });
    await b.work(QUEUE_NAMES.LAB_RUN, { teamSize: 2, teamConcurrency: 1 }, async (j) => this.executor.execute(String(j.data["workspace_id"]), String(j.data["run_id"])));
    await b.work(QUEUE_NAMES.LAB_MEASURE, { teamSize: 1, teamConcurrency: 1 }, async (j) => each(this.tx, j.data, (ws) => recompute(this.tx, b, ws)));
    await b.work(QUEUE_NAMES.LAB_PLAYBOOK, { teamSize: 1, teamConcurrency: 1 }, async (j) => each(this.tx, j.data, (ws) => persistProfiles(this.tx, ws)));
    await b.work(QUEUE_NAMES.LAB_LEDGER, { teamSize: 1, teamConcurrency: 1 }, async (j) => each(this.tx, j.data, (ws) => gradeLedger(this.tx, ws)));
    await b.work(QUEUE_NAMES.LAB_HOUSEKEEP, { teamSize: 1, teamConcurrency: 1 }, async (j) => each(this.tx, j.data, (ws) => housekeep(this.tx, ws)));
    await b.work(QUEUE_NAMES.LAB_ANALYSIS_SWEEP, { teamSize: 1, teamConcurrency: 1 }, async (j) => each(this.tx, j.data, (ws) => sweepAnalysis(this.tx, b, ws)));
    // The Radar's free sources fetch once per tick for every workspace (they are public); a payload workspace narrows it.
    const radarWs = (d: Record<string, unknown>) => (typeof d["workspace_id"] === "string" ? [d["workspace_id"] as string] : undefined);
    await b.work(QUEUE_NAMES.LAB_RADAR, { teamSize: 1, teamConcurrency: 1 }, async (j) => radarHourly(this.tx, this.http, this.radarEnv(), new Date(), radarWs(j.data)));
    await b.work(QUEUE_NAMES.LAB_RADAR_DAILY, { teamSize: 1, teamConcurrency: 1 }, async (j) => radarDaily(this.tx, this.http, this.radarEnv(), new Date(), radarWs(j.data)));
    this.log.log("Lab workers registered");
  }

  /** Swappable for tests: the Radar's HTTP (public endpoints, 20 s timeout). */
  http: Http = (url, init) => fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(20_000) });

  radarEnv(): RadarEnv {
    return radarEnv((k) => this.config.get<string>(k) ?? process.env[k]);
  }

  /** The FounderOS branch of the `analysis` queue (W2): called by AnalysisWorker for jobs with a run_id. */
  analyze(ws: string, runId: string | null, postIds: string[]) {
    return this.tx.run(ws, (c) => analyzePosts(c, this.gemini, runId, postIds));
  }

  /** The FounderOS branch of `daily-report` (free, deterministic). */
  briefAll() {
    return each(this.tx, {}, (ws) => writeBrief(this.tx, ws));
  }
}

@Module({
  imports: [InternalModule, ScrapingModule, AiModule],
  providers: [LabWorkers],
  exports: [LabWorkers],
})
export class LabModule {}
