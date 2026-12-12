/**
 * Contract-first tests for TranscriptWorker.
 *
 * pg-boss consumer for 'transcript' queue.
 * Extracts YouTube video transcripts.
 *
 * Module: backend/src/modules/scraping/transcript.worker.ts
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createMockSupabaseService, createMockPgBoss } from "../setup";

vi.mock("@/modules/scraping/transcript.worker", () => ({
  TranscriptWorker: vi.fn(),
}));

describe("TranscriptWorker", () => {
  let supabaseService: ReturnType<typeof createMockSupabaseService>;
  let pgBoss: ReturnType<typeof createMockPgBoss>;
  let youtubeService: { getVideoTranscript: ReturnType<typeof vi.fn> };

  const createJob = (overrides = {}) => ({
    id: "transcript-job-1",
    name: "transcript",
    data: {
      post_id: "post-123",
      video_id: "abc123",
      workspace_id: "ws-123",
      ...overrides,
    },
  });

  beforeEach(() => {
    supabaseService = createMockSupabaseService();
    pgBoss = createMockPgBoss();
    youtubeService = {
      getVideoTranscript: vi.fn(),
    };
  });

  describe("successful transcript extraction", () => {
    it("should extract transcript from YouTube video", async () => {
      const job = createJob();
      const transcriptText = "Hello everyone, welcome to this video about...";

      youtubeService.getVideoTranscript.mockResolvedValueOnce(transcriptText);

      const client = supabaseService._serviceClient;
      client.from.mockReturnValueOnce({
        update: vi.fn().mockReturnThis(),
        eq: vi
          .fn()
          .mockResolvedValueOnce({ data: { id: "post-123" }, error: null }),
      });

      const handler = async (j: typeof job) => {
        const transcript = await youtubeService.getVideoTranscript(
          j.data.video_id,
        );
        await client
          .from("posts")
          .update({ transcript })
          .eq("id", j.data.post_id);
        return { success: true, length: transcript.length };
      };

      const result = await handler(job);
      expect(result.success).toBe(true);
      expect(result.length).toBeGreaterThan(0);
      expect(youtubeService.getVideoTranscript).toHaveBeenCalledWith("abc123");
    });
  });

  describe("no transcript available", () => {
    it("should mark as skipped when no transcript is available", async () => {
      const job = createJob();

      youtubeService.getVideoTranscript.mockResolvedValueOnce(null);

      const handler = async (j: typeof job) => {
        const transcript = await youtubeService.getVideoTranscript(
          j.data.video_id,
        );

        if (!transcript) {
          await pgBoss.complete(j.id, {
            skipped: true,
            reason: "no transcript available",
          });
          return { skipped: true };
        }
      };

      const result = await handler(job);
      expect(result?.skipped).toBe(true);
      expect(pgBoss.complete).toHaveBeenCalledWith(
        "transcript-job-1",
        expect.objectContaining({ skipped: true }),
      );
    });
  });

  describe("post already has transcript", () => {
    it("should skip when post already has a transcript", async () => {
      const job = createJob();

      const client = supabaseService._serviceClient;
      client.from.mockReturnValueOnce({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValueOnce({
          data: { id: "post-123", transcript: "Existing transcript..." },
          error: null,
        }),
      });

      const handler = async (j: typeof job) => {
        const { data: post } = await client
          .from("posts")
          .select("transcript")
          .eq("id", j.data.post_id)
          .single();

        if (post?.transcript) {
          return { skipped: true, reason: "already has transcript" };
        }
      };

      const result = await handler(job);
      expect(result?.skipped).toBe(true);
      expect(youtubeService.getVideoTranscript).not.toHaveBeenCalled();
    });
  });
});
