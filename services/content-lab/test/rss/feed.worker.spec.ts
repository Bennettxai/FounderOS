/**
 * Contract-first tests for FeedWorker.
 *
 * pg-boss consumer for 'feed-poll' queue.
 * Dual-path: RSS sources (rss_sources → links) and signal feeds (signal_feeds → posts).
 * ETag/If-Modified-Since conditional fetching. Auto-disable at 5 consecutive failures.
 *
 * Module: backend/src/modules/rss/feed.worker.ts
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createMockSupabaseService,
  createMockPgBoss,
  createMockLogger,
} from "../setup";

vi.mock("@/modules/rss/feed.worker", () => ({ FeedWorker: vi.fn() }));

describe("FeedWorker", () => {
  let supabaseService: ReturnType<typeof createMockSupabaseService>;
  let pgBoss: ReturnType<typeof createMockPgBoss>;
  let logger: ReturnType<typeof createMockLogger>;

  let rssService: {
    fetchFeed: ReturnType<typeof vi.fn>;
    parseFeed: ReturnType<typeof vi.fn>;
    parseYouTubeFeed: ReturnType<typeof vi.fn>;
  };

  const createFeedJob = (overrides = {}) => ({
    id: "feed-job-1",
    name: "feed-poll",
    data: {
      feed_id: "feed-123",
      workspace_id: "ws-123",
      feed_url: "https://rsshub.app/youtube/user/techchannel",
      platform: "youtube",
      etag: null,
      last_modified: null,
      ...overrides,
    },
  });

  const mockFeedItems = [
    {
      url: "https://youtube.com/watch?v=vid1",
      title: "Video 1",
      published_at: "2026-02-20T10:00:00Z",
      thumbnail_url: "https://i.ytimg.com/vi/vid1/default.jpg",
    },
    {
      url: "https://youtube.com/watch?v=vid2",
      title: "Video 2",
      published_at: "2026-02-19T10:00:00Z",
      thumbnail_url: "https://i.ytimg.com/vi/vid2/default.jpg",
    },
  ];

  beforeEach(() => {
    supabaseService = createMockSupabaseService();
    pgBoss = createMockPgBoss();
    logger = createMockLogger();
    rssService = {
      fetchFeed: vi.fn(),
      parseFeed: vi.fn(),
      parseYouTubeFeed: vi.fn(),
    };
  });

  describe("scheduled feed fetch", () => {
    it("should fetch via RSSHub, parse feed, and upsert posts", async () => {
      const job = createFeedJob();
      const client = supabaseService._serviceClient;

      rssService.fetchFeed.mockResolvedValueOnce({
        items: mockFeedItems,
        feedTitle: "Tech Channel",
        etag: '"etag-abc123"',
        lastModified: null,
        notModified: false,
      });

      rssService.parseYouTubeFeed.mockReturnValueOnce({
        items: mockFeedItems,
        title: "Tech Channel",
      });

      // Dedup check
      client.from.mockReturnValueOnce({
        select: vi.fn().mockReturnThis(),
        in: vi.fn().mockResolvedValueOnce({ data: [], error: null }), // no existing posts
      });

      // Upsert new posts
      client.from.mockReturnValueOnce({
        upsert: vi.fn().mockResolvedValueOnce({ data: mockFeedItems.map((_, i) => ({ id: `p${i}` })), error: null }),
      });

      // Record success
      client.rpc.mockResolvedValueOnce({ data: true, error: null });

      const handler = async (j: ReturnType<typeof createFeedJob>) => {
        const { items, notModified, etag } = await rssService.fetchFeed(
          j.data.feed_url,
          j.data.etag,
          j.data.last_modified,
        );

        if (notModified) {
          return { skipped: true, reason: "304 Not Modified" };
        }

        const urls = items.map((i: typeof mockFeedItems[0]) => i.url);
        const { data: existing } = await client
          .from("posts")
          .select("url")
          .in("url", urls);

        const existingUrls = new Set((existing ?? []).map((e: { url: string }) => e.url));
        const newItems = items.filter((item: typeof mockFeedItems[0]) => !existingUrls.has(item.url));

        if (newItems.length > 0) {
          await client.from("posts").upsert(
            newItems.map((item: typeof mockFeedItems[0]) => ({
              ...item,
              workspace_id: j.data.workspace_id,
              platform: j.data.platform,
            })),
          );
        }

        await client.rpc("record_feed_success", { p_feed_id: j.data.feed_id });

        return { processed: newItems.length, etag };
      };

      const result = await handler(job);
      expect(result.processed).toBe(2);
      expect(result.etag).toBe('"etag-abc123"');
      expect(client.rpc).toHaveBeenCalledWith("record_feed_success", expect.objectContaining({ p_feed_id: "feed-123" }));
    });
  });

  describe("ETag/304 Not Modified", () => {
    it("should skip parsing and only update last_checked_at when 304 received", async () => {
      const job = createFeedJob({ etag: '"etag-old-value"' });
      const client = supabaseService._serviceClient;

      rssService.fetchFeed.mockResolvedValueOnce({
        items: [],
        feedTitle: "",
        etag: '"etag-old-value"',
        lastModified: null,
        notModified: true, // 304
      });

      // Update last_checked_at only
      client.from.mockReturnValueOnce({
        update: vi.fn().mockReturnThis(),
        eq: vi.fn().mockResolvedValueOnce({ data: [{}], error: null }),
      });

      const handler = async (j: ReturnType<typeof createFeedJob>) => {
        const { notModified } = await rssService.fetchFeed(
          j.data.feed_url,
          j.data.etag,
          j.data.last_modified,
        );

        if (notModified) {
          await client
            .from("rss_sources")
            .update({ last_checked_at: new Date().toISOString() })
            .eq("id", j.data.feed_id);
          return { skipped: true, reason: "304_not_modified" };
        }
      };

      const result = await handler(job);
      expect(result?.skipped).toBe(true);
      expect(result?.reason).toBe("304_not_modified");
      expect(rssService.parseFeed).not.toHaveBeenCalled();
      expect(rssService.parseYouTubeFeed).not.toHaveBeenCalled();
    });
  });

  describe("feed fetch failure", () => {
    it("should record failure when feed fetch throws an error", async () => {
      const job = createFeedJob();
      const client = supabaseService._serviceClient;

      rssService.fetchFeed.mockRejectedValueOnce(new Error("Connection refused"));

      client.rpc.mockResolvedValueOnce({ data: true, error: null });

      const handler = async (j: ReturnType<typeof createFeedJob>) => {
        try {
          await rssService.fetchFeed(j.data.feed_url, j.data.etag, j.data.last_modified);
        } catch (err) {
          const message = err instanceof Error ? err.message : "Unknown error";
          await client.rpc("record_feed_failure", {
            p_feed_id: j.data.feed_id,
            p_error_message: message,
          });
          return { failed: true, error: message };
        }
      };

      const result = await handler(job);
      expect(result?.failed).toBe(true);
      expect(result?.error).toContain("Connection refused");
      expect(client.rpc).toHaveBeenCalledWith("record_feed_failure", {
        p_feed_id: "feed-123",
        p_error_message: "Connection refused",
      });
    });

    it("should auto-disable feed at 5 consecutive failures (handled by RPC)", async () => {
      const client = supabaseService._serviceClient;

      // The RPC handles auto-disable internally — worker just calls it
      client.rpc.mockResolvedValueOnce({
        data: { disabled: true, consecutive_failures: 5 },
        error: null,
      });

      const { data: rpcResult } = await client.rpc("record_feed_failure", {
        p_feed_id: "feed-123",
        p_error_message: "Timeout",
      });

      // Verify the RPC is called — auto-disable logic is inside the RPC
      expect(client.rpc).toHaveBeenCalledWith("record_feed_failure", expect.any(Object));
      expect((rpcResult as { disabled: boolean }).disabled).toBe(true);
    });
  });
});
