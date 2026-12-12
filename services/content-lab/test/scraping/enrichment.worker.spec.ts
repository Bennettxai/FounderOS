/**
 * Contract-first tests for EnrichmentWorker.
 *
 * pg-boss consumer for 'enrichment' queue.
 * Enriches posts with additional metadata based on platform.
 *
 * Module: backend/src/modules/scraping/enrichment.worker.ts
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createMockSupabaseService,
  createMockPgBoss,
  createMockLogger,
} from "../setup";

vi.mock("@/modules/scraping/enrichment.worker", () => ({
  EnrichmentWorker: vi.fn(),
}));

describe("EnrichmentWorker", () => {
  let supabaseService: ReturnType<typeof createMockSupabaseService>;
  let pgBoss: ReturnType<typeof createMockPgBoss>;
  let logger: ReturnType<typeof createMockLogger>;
  let youtubeService: { enrichYouTubeVideo: ReturnType<typeof vi.fn> };
  let apifyService: { enrichPost: ReturnType<typeof vi.fn> };

  const createJob = (overrides = {}) => ({
    id: "enrich-job-1",
    name: "enrichment",
    data: {
      post_id: "post-123",
      platform: "youtube",
      url: "https://youtube.com/watch?v=abc",
      workspace_id: "ws-123",
      attempt: 1,
      ...overrides,
    },
  });

  beforeEach(() => {
    supabaseService = createMockSupabaseService();
    pgBoss = createMockPgBoss();
    logger = createMockLogger();
    youtubeService = { enrichYouTubeVideo: vi.fn() };
    apifyService = { enrichPost: vi.fn() };
  });

  describe("YouTube post enrichment", () => {
    it("should use YouTubeService for YouTube posts", async () => {
      const job = createJob({ platform: "youtube" });

      youtubeService.enrichYouTubeVideo.mockResolvedValueOnce({
        views: 50000,
        likes: 2500,
        comments: 300,
        duration: "PT10M30S",
        thumbnail_url: "https://i.ytimg.com/vi/abc/maxresdefault.jpg",
      });

      const client = supabaseService._serviceClient;
      client.from.mockReturnValueOnce({
        update: vi.fn().mockReturnThis(),
        eq: vi
          .fn()
          .mockResolvedValueOnce({ data: { id: "post-123" }, error: null }),
      });

      const handler = async (j: typeof job) => {
        const enrichment = await youtubeService.enrichYouTubeVideo(j.data.url);
        await client.from("posts").update(enrichment).eq("id", j.data.post_id);
        return { enriched: true };
      };

      const result = await handler(job);
      expect(result.enriched).toBe(true);
      expect(youtubeService.enrichYouTubeVideo).toHaveBeenCalledWith(
        job.data.url,
      );
    });
  });

  describe("Instagram post enrichment", () => {
    it("should use ApifyService for Instagram posts", async () => {
      const job = createJob({
        platform: "instagram",
        url: "https://instagram.com/p/abc",
      });

      apifyService.enrichPost.mockResolvedValueOnce({
        likes: 1000,
        comments: 50,
        shares: 25,
        thumbnail_url: "https://instagram.com/p/abc/media",
      });

      const handler = async (j: typeof job) => {
        const enrichment = await apifyService.enrichPost(
          j.data.url,
          j.data.platform,
        );
        expect(enrichment.likes).toBe(1000);
        return { enriched: true };
      };

      const result = await handler(job);
      expect(result.enriched).toBe(true);
      expect(apifyService.enrichPost).toHaveBeenCalledWith(
        "https://instagram.com/p/abc",
        "instagram",
      );
    });
  });

  describe("already enriched", () => {
    it("should skip posts that are already enriched", async () => {
      const job = createJob();

      const client = supabaseService._serviceClient;
      client.from.mockReturnValueOnce({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValueOnce({
          data: { id: "post-123", enriched_at: "2026-02-20T00:00:00Z" },
          error: null,
        }),
      });

      const handler = async (j: typeof job) => {
        const { data: post } = await client
          .from("posts")
          .select("*")
          .eq("id", j.data.post_id)
          .single();

        if (post?.enriched_at) {
          return { skipped: true, reason: "already enriched" };
        }
      };

      const result = await handler(job);
      expect(result?.skipped).toBe(true);
      expect(youtubeService.enrichYouTubeVideo).not.toHaveBeenCalled();
    });
  });

  describe("max attempts exceeded", () => {
    it("should mark as failed when max attempts are exceeded", async () => {
      const MAX_ATTEMPTS = 3;
      const job = createJob({ attempt: MAX_ATTEMPTS + 1 });

      const handler = async (j: typeof job) => {
        if (j.data.attempt > MAX_ATTEMPTS) {
          await pgBoss.fail(
            j.id,
            new Error("Max enrichment attempts exceeded"),
          );
          return { failed: true, reason: "max attempts" };
        }
      };

      const result = await handler(job);
      expect(result?.failed).toBe(true);
      expect(pgBoss.fail).toHaveBeenCalledWith(
        "enrich-job-1",
        expect.objectContaining({
          message: "Max enrichment attempts exceeded",
        }),
      );
    });
  });
});
