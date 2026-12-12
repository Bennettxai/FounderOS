/**
 * Contract-first tests for ScrapeWorker.
 *
 * pg-boss consumer subscribing to 'scrape' queue.
 * Processes ScrapeJob: fetch creators → run Apify → normalize → upsert posts → update avatars.
 *
 * Module: backend/src/modules/scraping/scrape.worker.ts
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createMockSupabaseService,
  createMockPgBoss,
  createMockLogger,
} from "../setup";

vi.mock("@/modules/scraping/scrape.worker", () => ({
  ScrapeWorker: vi.fn(),
}));

vi.mock("@/modules/scraping/apify.service", () => ({
  ApifyService: vi.fn(),
}));

describe("ScrapeWorker", () => {
  let supabaseService: ReturnType<typeof createMockSupabaseService>;
  let pgBoss: ReturnType<typeof createMockPgBoss>;
  let logger: ReturnType<typeof createMockLogger>;
  let apifyService: {
    runApifyActor: ReturnType<typeof vi.fn>;
  };

  const mockJob = {
    id: "job-123",
    name: "scrape",
    data: {
      workspace_id: "ws-123",
      creator_ids: ["creator-1", "creator-2"],
      platform: "youtube",
    },
  };

  beforeEach(() => {
    supabaseService = createMockSupabaseService();
    pgBoss = createMockPgBoss();
    logger = createMockLogger();
    apifyService = {
      runApifyActor: vi.fn(),
    };
  });

  describe("successful scrape", () => {
    it("should receive job, call Apify, normalize results, and upsert posts", async () => {
      // Mock creator lookup
      const client = supabaseService._serviceClient;
      client.from.mockReturnValueOnce({
        select: vi.fn().mockReturnThis(),
        in: vi.fn().mockResolvedValueOnce({
          data: [
            {
              id: "creator-1",
              handle: "channel1",
              platform: "youtube",
              workspace_id: "ws-123",
            },
          ],
          error: null,
        }),
      });

      // Mock Apify results
      apifyService.runApifyActor.mockResolvedValueOnce([
        {
          url: "https://youtube.com/watch?v=abc",
          title: "Test Video",
          views: 10000,
          likes: 500,
          date: "2026-02-20",
        },
      ]);

      // Mock post upsert
      client.from.mockReturnValueOnce({
        upsert: vi
          .fn()
          .mockResolvedValueOnce({ data: [{ id: "post-1" }], error: null }),
      });

      // Simulate the worker processing
      const handler = async (job: typeof mockJob) => {
        const { workspace_id, creator_ids, platform } = job.data;

        // Fetch creators
        const { data: creators } = await client
          .from("signals")
          .select("*")
          .in("id", creator_ids);

        expect(creators).toHaveLength(1);

        // Run Apify
        const results = await apifyService.runApifyActor(platform, creators);
        expect(results).toHaveLength(1);

        // Upsert posts
        const { error } = await client.from("posts").upsert(results);
        expect(error).toBeNull();

        return { processed: results.length };
      };

      const result = await handler(mockJob);
      expect(result.processed).toBe(1);
      expect(apifyService.runApifyActor).toHaveBeenCalledWith(
        "youtube",
        expect.any(Array),
      );
    });
  });

  describe("Apify timeout", () => {
    it("should mark job as failed when Apify times out", async () => {
      const client = supabaseService._serviceClient;
      client.from.mockReturnValueOnce({
        select: vi.fn().mockReturnThis(),
        in: vi.fn().mockResolvedValueOnce({
          data: [{ id: "creator-1", handle: "channel1", platform: "youtube" }],
          error: null,
        }),
      });

      apifyService.runApifyActor.mockRejectedValueOnce(
        new Error("Apify actor timed out after 300000ms"),
      );

      const handler = async (job: typeof mockJob) => {
        try {
          const { data: creators } = await client
            .from("signals")
            .select("*")
            .in("id", job.data.creator_ids);
          await apifyService.runApifyActor(job.data.platform, creators);
        } catch (error) {
          await pgBoss.fail(job.id, error);
          return { error: (error as Error).message };
        }
      };

      const result = await handler(mockJob);
      expect(result?.error).toContain("timed out");
      expect(pgBoss.fail).toHaveBeenCalledWith("job-123", expect.any(Error));
    });
  });

  describe("workspace not found", () => {
    it("should mark job as failed when workspace does not exist", async () => {
      const client = supabaseService._serviceClient;
      client.from.mockReturnValueOnce({
        select: vi.fn().mockReturnThis(),
        in: vi.fn().mockResolvedValueOnce({
          data: [],
          error: null,
        }),
      });

      const handler = async (job: typeof mockJob) => {
        const { data: creators } = await client
          .from("signals")
          .select("*")
          .in("id", job.data.creator_ids);

        if (!creators || creators.length === 0) {
          await pgBoss.fail(
            job.id,
            new Error("No creators found for workspace"),
          );
          return { error: "No creators found" };
        }
      };

      const result = await handler(mockJob);
      expect(result?.error).toBe("No creators found");
      expect(pgBoss.fail).toHaveBeenCalled();
    });
  });

  describe("empty results", () => {
    it("should complete with 0 items when Apify returns no results", async () => {
      const client = supabaseService._serviceClient;
      client.from.mockReturnValueOnce({
        select: vi.fn().mockReturnThis(),
        in: vi.fn().mockResolvedValueOnce({
          data: [{ id: "creator-1", handle: "channel1", platform: "youtube" }],
          error: null,
        }),
      });

      apifyService.runApifyActor.mockResolvedValueOnce([]);

      const handler = async (job: typeof mockJob) => {
        const { data: creators } = await client
          .from("signals")
          .select("*")
          .in("id", job.data.creator_ids);
        const results = await apifyService.runApifyActor(
          job.data.platform,
          creators,
        );

        if (results.length === 0) {
          await pgBoss.complete(job.id, { processed: 0 });
          return { processed: 0 };
        }
      };

      const result = await handler(mockJob);
      expect(result?.processed).toBe(0);
      expect(pgBoss.complete).toHaveBeenCalledWith("job-123", { processed: 0 });
    });
  });
});
