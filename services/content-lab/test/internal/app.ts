import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { ConfigModule } from "@nestjs/config";
import { Global, Module } from "@nestjs/common";
import type { Pool } from "pg";
import { InternalModule } from "@/modules/internal/internal.module";
import { WorkspaceTx } from "@/modules/internal/workspace-tx";
import { PG_BOSS_TOKEN } from "@/config/constants";
import { GLOBAL_PREFIX, PREFIX_EXCLUDE } from "@/listen";

export const KEY = "k".repeat(40);

export type SentJob = { queue: string; data: Record<string, unknown> };

/** A Nest app with the internal module on a real fos_internal pool (or a stub). */
export async function internalApp(opts: { pool?: Pool; tx?: Partial<WorkspaceTx>; sent?: SentJob[] } = {}): Promise<NestFastifyApplication> {
  process.env["INTERNAL_API_KEY"] = KEY;
  const boss = { send: async (queue: string, data: Record<string, unknown>) => (opts.sent?.push({ queue, data }), "job") };
  @Global()
  @Module({ providers: [{ provide: PG_BOSS_TOKEN, useValue: boss }], exports: [PG_BOSS_TOKEN] })
  class TestJobsModule {}
  const mod = await Test.createTestingModule({
    imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), TestJobsModule, InternalModule],
  })
    .overrideProvider(WorkspaceTx)
    .useValue(opts.pool ? new WorkspaceTx().usePool(opts.pool) : opts.tx)
    .compile();
  const app = mod.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  app.setGlobalPrefix(GLOBAL_PREFIX, { exclude: PREFIX_EXCLUDE });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}

export function headers(acting?: string, fos?: string, key = KEY): Record<string, string> {
  const h: Record<string, string> = { "x-internal-key": key };
  if (acting) h["x-acting-workspace"] = acting;
  if (fos) h["x-fos-workspace"] = fos;
  return h;
}
