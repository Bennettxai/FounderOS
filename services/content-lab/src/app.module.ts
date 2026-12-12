import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { ScheduleModule } from "@nestjs/schedule";
import { ThrottlerModule } from "@nestjs/throttler";
import { envValidationSchema } from "./config/env.validation";
import { SupabaseModule } from "./modules/supabase/supabase.module";
import { AuthModule } from "./modules/auth/auth.module";
import { HealthModule } from "./modules/health/health.module";
import { JobsModule } from "./modules/jobs/jobs.module";
import { ScrapingModule } from "./modules/scraping/scraping.module";
import { ScoringModule } from "./modules/scoring/scoring.module";
import { ExportModule } from "./modules/export/export.module";
import { AiModule } from "./modules/ai/ai.module";
import { RssModule } from "./modules/rss/rss.module";
import { InternalModule } from "./modules/internal/internal.module";
import { LabModule } from "./modules/lab/lab.module";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: (config: Record<string, unknown>) =>
        envValidationSchema.parse(config),
    }),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot([
      { name: "short", ttl: 1000, limit: 10 },
      { name: "medium", ttl: 10000, limit: 50 },
      { name: "long", ttl: 60000, limit: 200 },
    ]),
    SupabaseModule,
    AuthModule,
    HealthModule,
    JobsModule,
    ScrapingModule,
    ScoringModule,
    ExportModule,
    AiModule,
    RssModule,
    InternalModule,
    LabModule,
  ],
})
export class AppModule {}
