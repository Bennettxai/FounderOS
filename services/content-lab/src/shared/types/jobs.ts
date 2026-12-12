/**
 * pg-boss job payload type definitions.
 * All queue payloads must be serializable to JSON.
 */

import type { ScrapingPlatform } from "./platform";

export interface ScrapeJobPayload {
  workspace_id: string;
  creator_id: string;
  platform: ScrapingPlatform;
  handle: string;
  limit?: number;
}

export interface EnrichmentJobPayload {
  post_id: string;
  post_url: string;
  platform: ScrapingPlatform;
  workspace_id: string;
}

export interface TranscriptJobPayload {
  post_id: string;
  video_url: string;
  external_id: string;
}

export interface AiAnalyzeJobPayload {
  post_id: string;
  workspace_id: string;
  stage: 1 | 2 | 3;
  force?: boolean;
}

export interface RssFetchJobPayload {
  feed_id: string;
  feed_url: string;
  workspace_id: string;
}

export interface ScoringJobPayload {
  post_id: string;
  workspace_id: string;
  recalculate?: boolean;
}

export interface ExportJobPayload {
  workspace_id: string;
  user_id: string;
  export_format: "csv" | "json" | "pdf";
  filters?: {
    platform?: ScrapingPlatform;
    date_from?: string;
    date_to?: string;
    creator_id?: string;
  };
}

/** Discriminated union of all job payloads */
export type JobPayload =
  | ScrapeJobPayload
  | EnrichmentJobPayload
  | TranscriptJobPayload
  | AiAnalyzeJobPayload
  | RssFetchJobPayload
  | ScoringJobPayload
  | ExportJobPayload;
