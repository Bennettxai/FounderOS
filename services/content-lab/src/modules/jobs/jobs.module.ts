import { Global, Module } from "@nestjs/common";
import { pgBossProvider } from "./pgboss.provider";
import { PG_BOSS_TOKEN } from "../../config/constants";

/**
 * Global Jobs module — provides the pg-boss instance to all other modules.
 * Marked @Global so pg-boss is available everywhere without repeated imports.
 */
@Global()
@Module({
  providers: [pgBossProvider],
  exports: [PG_BOSS_TOKEN],
})
export class JobsModule {}
