/**
 * RSS module public API barrel.
 * Import from this file to access everything the RSS module exports.
 */

export { RssModule } from "./rss.module";
export { RssService } from "./rss.service";
export { RsshubService, SUPPORTED_PLATFORMS } from "./rsshub.service";
export { FeedWorker } from "./feed.worker";
export { FeedCoordinatorService } from "./feed-coordinator.service";
export { RssController } from "./rss.controller";

export type { FeedFetchResult, RawFetchResult } from "./rss.service";
export type { RSSHubPlatform } from "./rsshub.service";
export type { FeedPollPayload } from "./feed.worker";
