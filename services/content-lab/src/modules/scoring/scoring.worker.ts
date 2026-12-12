import { Inject, Injectable, Logger } from "@nestjs/common";
import PgBoss from "pg-boss";
import { BaseWorker } from "../jobs/base.worker";
import { ScoringService } from "./scoring.service";
import { QUEUE_NAMES, CRON_SCHEDULES, PG_BOSS_TOKEN } from "../../config/constants";
import type { ScoringJobPayload } from "../../shared/types/jobs";

@Injectable()
export class ScoringWorker extends BaseWorker<ScoringJobPayload> {
  protected readonly queueName = QUEUE_NAMES.SCORING;
  protected readonly logger = new Logger(ScoringWorker.name);

  constructor(
    private readonly scoringService: ScoringService,
    // Fix (2026-11-23): without @Inject the subclass inherited BaseWorker's
    // parameter metadata (PG_BOSS at index 0), so Nest could not build the
    // worker and CINTEL's backend did not boot.
    @Inject(PG_BOSS_TOKEN) boss: PgBoss,
  ) {
    super(boss);
  }

  async onModuleInit(): Promise<void> {
    await this.boss.schedule(this.queueName, CRON_SCHEDULES.SCORE_RECALC, {});
    await super.onModuleInit();
  }

  protected async process(job: PgBoss.Job<ScoringJobPayload>): Promise<void> {
    const { post_id } = job.data;
    await this.scoringService.recalculatePostScore(post_id);
  }
}
