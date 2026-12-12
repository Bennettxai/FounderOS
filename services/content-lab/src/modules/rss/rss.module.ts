/**
 * RSS Module — NestJS module for all RSS/feed functionality
 *
 * Provides: RssService, RsshubService, FeedWorker, FeedCoordinatorService
 * Controller: RssController (POST /feeds/fetch, GET /feeds/status)
 * Imports: JobsModule (pg-boss), SupabaseModule
 */

import { Module } from "@nestjs/common";
import { RssController } from "./rss.controller";
import { RssService } from "./rss.service";
import { RsshubService } from "./rsshub.service";
import { FeedWorker } from "./feed.worker";
import { FeedCoordinatorService } from "./feed-coordinator.service";

@Module({
  controllers: [RssController],
  providers: [RssService, RsshubService, FeedWorker, FeedCoordinatorService],
  exports: [RssService, RsshubService, FeedWorker, FeedCoordinatorService],
})
export class RssModule {}
