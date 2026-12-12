/**
 * RSS Service — NestJS port of supabase/functions/fetch-rss/index.ts
 *
 * Provides conditional fetch with ETag/If-Modified-Since, SSRF protection,
 * 5MB feed size guard, and 30s timeout. Delegates XML parsing to the shared
 * rss-parser utility that ALPHA creates in shared/utils/.
 */

import { Injectable, Logger } from "@nestjs/common";
import { assertSafeUrl } from "../../shared/utils/url-validation";
import {
  parseRSSFeed,
  parseYouTubeAtom,
  type ParsedFeed,
  type YouTubeVideo,
} from "../../shared/utils/rss-parser";

export const MAX_FEED_SIZE = 5 * 1024 * 1024; // 5 MB
const FETCH_TIMEOUT_MS = 30_000; // 30 seconds

export interface FeedFetchResult {
  items: ParsedFeed["items"];
  feedTitle: string | null;
  etag: string | null;
  lastModified: string | null;
  notModified: boolean;
}

export interface RawFetchResult {
  xml: string | null;
  notModified: boolean;
  newEtag: string | null;
  newLastModified: string | null;
}

@Injectable()
export class RssService {
  private readonly logger = new Logger(RssService.name);

  /**
   * Fetch an RSS/Atom feed with conditional GET support (ETag / Last-Modified).
   *
   * Returns a structured result including parsed items and updated cache headers.
   * On 304 Not Modified, returns { notModified: true, items: [], feedTitle: '' }.
   *
   * Ported from: supabase/functions/fetch-rss/index.ts#fetchFeedWithConditionals
   */
  async fetchFeed(
    url: string,
    etag?: string | null,
    lastModified?: string | null,
  ): Promise<FeedFetchResult> {
    // SSRF protection — throws if URL targets private/loopback ranges
    assertSafeUrl(url);

    const raw = await this.fetchRaw(url, etag ?? null, lastModified ?? null);

    if (raw.notModified) {
      return {
        items: [],
        feedTitle: null,
        etag: raw.newEtag,
        lastModified: raw.newLastModified,
        notModified: true,
      };
    }

    const { items, feedTitle } = this.parseFeed(raw.xml!);

    return {
      items,
      feedTitle,
      etag: raw.newEtag,
      lastModified: raw.newLastModified,
      notModified: false,
    };
  }

  /**
   * Parse an RSS 2.0 or Atom feed XML string.
   * Delegates to the shared rss-parser utility (fast-xml-parser, immune to ReDoS).
   */
  parseFeed(xml: string): ParsedFeed {
    return parseRSSFeed(xml);
  }

  /**
   * Parse a YouTube Atom feed and extract structured video data.
   * Delegates to the shared rss-parser utility.
   */
  parseYouTubeFeed(xml: string): YouTubeVideo[] {
    return parseYouTubeAtom(xml);
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /**
   * Perform the raw conditional HTTP GET.
   *
   * Implements:
   * - If-None-Match / ETag headers
   * - If-Modified-Since / Last-Modified headers
   * - 304 short-circuit
   * - Content-Length pre-check (5 MB guard)
   * - Body size guard (5 MB after read)
   * - 30 s AbortController timeout
   */
  private async fetchRaw(
    url: string,
    currentEtag: string | null,
    currentLastModified: string | null,
  ): Promise<RawFetchResult> {
    const headers: Record<string, string> = {
      "User-Agent": "CINTEL-RSS-Fetcher/2.0",
      Accept:
        "application/rss+xml, application/xml, text/xml, application/atom+xml, */*",
    };

    if (currentEtag) {
      headers["If-None-Match"] = currentEtag;
    }
    if (currentLastModified) {
      headers["If-Modified-Since"] = currentLastModified;
    }

    const controller = new AbortController();
    const timeoutHandle = setTimeout(
      () => controller.abort(),
      FETCH_TIMEOUT_MS,
    );

    let response: Response;
    try {
      response = await fetch(url, {
        headers,
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(
          `Feed fetch timed out after ${FETCH_TIMEOUT_MS / 1000}s: ${url}`,
        );
      }
      throw error;
    } finally {
      clearTimeout(timeoutHandle);
    }

    // 304 Not Modified — content unchanged
    if (response.status === 304) {
      return {
        xml: null,
        notModified: true,
        newEtag: response.headers.get("etag") ?? currentEtag,
        newLastModified:
          response.headers.get("last-modified") ?? currentLastModified,
      };
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    // Content-Length pre-check to avoid downloading oversized feeds
    const contentLengthHeader = response.headers.get("content-length");
    if (contentLengthHeader) {
      const contentLength = parseInt(contentLengthHeader, 10);
      if (!isNaN(contentLength) && contentLength > MAX_FEED_SIZE) {
        throw new Error(
          `Feed exceeds 5MB limit (${Math.round(contentLength / 1024 / 1024)}MB): ${url}`,
        );
      }
    }

    const xml = await response.text();

    // Body size guard — checks actual bytes received
    if (xml.length > MAX_FEED_SIZE) {
      throw new Error(
        `Feed body exceeds 5MB limit (${Math.round(xml.length / 1024 / 1024)}MB): ${url}`,
      );
    }

    this.logger.debug(`Fetched feed: ${url} (${xml.length} bytes)`);

    return {
      xml,
      notModified: false,
      newEtag: response.headers.get("etag"),
      newLastModified: response.headers.get("last-modified"),
    };
  }
}
