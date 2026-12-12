/**
 * AI module — DELTA territory.
 *
 * Provides:
 * - GeminiService (global — used by all AI workers)
 * - AnalysisWorker — pg-boss 'analysis' queue consumer
 * - ChatController — GET /api/v1/chat/stream (SSE)
 * - ChatService — 12 tool implementations
 * - InsightsWorker — pg-boss 'insights' queue consumer
 * - DailyReportWorker — pg-boss 'daily-report' cron worker
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { GeminiService } from "./gemini.service";
import { AnalysisWorker } from "./analysis.worker";
import { ChatController } from "./chat.controller";
import { ChatService } from "./chat.service";
import { InsightsWorker } from "./insights.worker";
import { DailyReportWorker } from "./daily-report.worker";

@Module({
  imports: [AuthModule],
  controllers: [ChatController],
  providers: [
    GeminiService,
    AnalysisWorker,
    ChatService,
    InsightsWorker,
    DailyReportWorker,
  ],
  exports: [GeminiService, AnalysisWorker, InsightsWorker, DailyReportWorker],
})
export class AiModule {}
