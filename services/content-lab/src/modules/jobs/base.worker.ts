import { Inject, Logger, OnModuleInit } from "@nestjs/common";
import PgBoss from "pg-boss";
import { PG_BOSS_TOKEN } from "../../config/constants";

/**
 * Abstract base class for all pg-boss queue workers.
 *
 * Subclasses must implement:
 * - queueName: the pg-boss queue to subscribe to
 * - process: the job handler function
 *
 * Workers auto-register on module init via OnModuleInit.
 */
export abstract class BaseWorker<T extends object> implements OnModuleInit {
  protected abstract readonly queueName: string;
  protected abstract readonly logger: Logger;

  constructor(@Inject(PG_BOSS_TOKEN) protected readonly boss: PgBoss) {}

  async onModuleInit(): Promise<void> {
    await this.boss.work(
      this.queueName,
      { teamSize: 5, teamConcurrency: 2 },
      async (job: PgBoss.Job<T>) => {
        this.logger.log(`[${this.queueName}] Processing job ${job.id}`);
        try {
          await this.process(job);
          this.logger.log(`[${this.queueName}] Completed job ${job.id}`);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.logger.error(
            `[${this.queueName}] Failed job ${job.id}: ${message}`,
          );
          throw err; // Re-throw so pg-boss marks the job as failed
        }
      },
    );

    this.logger.log(`[${this.queueName}] Worker registered`);
  }

  protected abstract process(job: PgBoss.Job<T>): Promise<void>;
}
