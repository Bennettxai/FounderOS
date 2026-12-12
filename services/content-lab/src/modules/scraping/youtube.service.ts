import { Injectable, Logger } from "@nestjs/common";
import { safeFetch } from "../../shared/utils/url-validation";

// ─── Types ────────────────────────────────────────────────────

export interface YouTubeVideoData {
  external_id: string;
  post_url: string;
  caption: string;
  content_type: "video" | "short";
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  thumbnail_url: string | null;
  media_url: string | null;
  posted_at: string | null;
  duration_seconds: number | null;
  hashtags: string[];
  mentions: string[];
  transcript: string | null;
}

export interface YouTubeComment {
  author: string;
  text: string;
  likes: number;
  published: string;
  reply_count: number;
}

export interface YouTubeEnrichmentResult {
  video: YouTubeVideoData;
  top_comments: YouTubeComment[];
  channel_name: string;
  channel_id: string;
  description: string;
  is_live: boolean;
}

/** Extract YouTube video ID from various URL formats */
export function extractVideoId(url: string): string | null {
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/v\/)([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/,
  ];
  for (const pattern of patterns) {
    const match = url.match(pattern);
    if (match?.[1]) return match[1];
  }
  return null;
}

function extractHashtags(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/#\w+/g);
  return matches ? matches.map((t) => t.slice(1).toLowerCase()) : [];
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/\n/g, " ");
}

/**
 * YouTubeService — fetches transcript from caption track XML.
 * Full InnerTube integration is available in Deno-based edge functions.
 * This service provides a Node.js-compatible transcript fetcher using
 * the caption track URL approach.
 */
@Injectable()
export class YouTubeService {
  private readonly logger = new Logger(YouTubeService.name);

  /**
   * Fetch the transcript for a video using its caption track URL.
   * The caption track URL is typically fetched via Apify or InnerTube separately.
   */
  async fetchTranscriptFromUrl(
    captionTrackUrl: string,
  ): Promise<string | null> {
    try {
      const resp = await safeFetch(captionTrackUrl);
      if (!resp.ok) return null;

      const xml = await resp.text();
      const segments: string[] = [];
      const regex = /<text[^>]*>([\s\S]*?)<\/text>/g;
      let match;

      while ((match = regex.exec(xml)) !== null) {
        const rawInner = (match[1] ?? "").replace(/<[^>]+>/g, "");
        const text = decodeHtmlEntities(rawInner).trim();
        if (text) segments.push(text);
      }

      const fullText = segments.join(" ").replace(/\s+/g, " ").trim();
      return fullText || null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`[youtube] Transcript fetch failed: ${msg}`);
      return null;
    }
  }

  /**
   * Extract video ID from a YouTube URL.
   */
  extractVideoId(url: string): string | null {
    return extractVideoId(url);
  }

  /**
   * Build a minimal YouTubeVideoData from Apify result data.
   * Full enrichment happens in the edge function (Deno/youtubei.js).
   */
  buildVideoData(
    externalId: string,
    rawData: Record<string, unknown>,
    transcript: string | null,
  ): YouTubeVideoData {
    const title = String(rawData["title"] ?? rawData["caption"] ?? "");
    return {
      external_id: externalId,
      post_url: `https://www.youtube.com/watch?v=${externalId}`,
      caption: title,
      content_type:
        ((rawData["duration_seconds"] as number) ?? 0) < 60 ? "short" : "video",
      views: (rawData["views"] as number) ?? 0,
      likes: (rawData["likes"] as number) ?? 0,
      comments: (rawData["comments"] as number) ?? 0,
      shares: 0,
      saves: 0,
      thumbnail_url: (rawData["thumbnail_url"] as string) ?? null,
      media_url: null,
      posted_at: (rawData["posted_at"] as string) ?? null,
      duration_seconds: (rawData["duration_seconds"] as number) ?? null,
      hashtags: extractHashtags(title),
      mentions: [],
      transcript,
    };
  }
}
