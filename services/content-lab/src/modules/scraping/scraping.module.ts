import { Module } from "@nestjs/common";
import { ApifyService } from "./apify.service";
import { YouTubeService } from "./youtube.service";
import { ScrapeWorker } from "./scrape.worker";
import { EnrichmentWorker } from "./enrichment.worker";
import { TranscriptWorker } from "./transcript.worker";
import { ScrapingController } from "./scraping.controller";

@Module({
  controllers: [ScrapingController],
  providers: [
    ApifyService,
    YouTubeService,
    ScrapeWorker,
    EnrichmentWorker,
    TranscriptWorker,
  ],
  exports: [ApifyService, YouTubeService],
})
export class ScrapingModule {}
