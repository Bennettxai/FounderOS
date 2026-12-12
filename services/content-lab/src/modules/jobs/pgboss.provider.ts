import { Logger } from "@nestjs/common";
import PgBoss from "pg-boss";
import { PG_BOSS_TOKEN } from "../../config/constants";

const logger = new Logger("PgBoss");

/**
 * Factory provider for pg-boss.
 * Creates, starts, and manages the pg-boss instance lifecycle.
 * Registered as a global singleton via JobsModule.
 */
export const pgBossProvider = {
  provide: PG_BOSS_TOKEN,
  useFactory: async (): Promise<PgBoss> => {
    const databaseUrl = process.env["DATABASE_URL"];
    if (!databaseUrl) {
      throw new Error(
        "DATABASE_URL environment variable is required for pg-boss",
      );
    }

    const boss = new PgBoss({
      connectionString: databaseUrl,
      // Retain completed jobs for 24 hours
      deleteAfterHours: 24,
      // Archive failed jobs for inspection
      archiveFailedAfterSeconds: 60 * 60 * 24 * 7, // 7 days
      // Polling interval
      maintenanceIntervalSeconds: 60,
    });

    boss.on("error", (error: Error) => {
      logger.error("[pg-boss] Error:", error.message);
    });

    boss.on("monitor-states", (states: PgBoss.MonitorStates) => {
      logger.debug("[pg-boss] Queue states:", JSON.stringify(states));
    });

    await boss.start();
    logger.log("[pg-boss] Started successfully");

    return boss;
  },
};
