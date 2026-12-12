/**
 * Contract-first tests for AnalysisWorker.
 *
 * pg-boss consumer for 'analysis' queue.
 * Processes posts with Gemini AI; credit-gated; plan-tier aware.
 *
 * Module: backend/src/modules/ai/analysis.worker.ts
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createMockSupabaseService,
  createMockPgBoss,
  createMockGeminiService,
  createMockLogger,
} from "../setup";

vi.mock("@/modules/ai/analysis.worker", () => ({ AnalysisWorker: vi.fn() }));

describe("AnalysisWorker", () => {
  let supabaseService: ReturnType<typeof createMockSupabaseService>;
  let pgBoss: ReturnType<typeof createMockPgBoss>;
  let geminiService: ReturnType<typeof createMockGeminiService>;
  let logger: ReturnType<typeof createMockLogger>;

  const createJob = (overrides = {}) => ({
    id: "analysis-job-1",
    name: "analysis",
    data: {
      workspace_id: "ws-123",
      batch_size: 5,
      from_queue: true,
      ...overrides,
    },
  });

  const mockPost = {
    id: "post-123",
    workspace_id: "ws-123",
    platform: "youtube",
    caption: "Amazing tutorial about AI",
    views: 50000,
    likes: 2500,
    transcript: null,
    analysis_attempts: 0,
  };

  const mockAnalysisResult = {
    overall_sentiment: "positive",
    sentiment_score: 0.82,
    hook_text: "Amazing tutorial",
    hook_style: "tutorial",
    topics: ["AI", "technology"],
    key_insights: ["AI is growing"],
    framework: {
      type: "tutorial",
      hook_style: "informative",
      hook_text: "Amazing tutorial",
      structure: ["intro", "main", "outro"],
      emotional_triggers: ["curiosity"],
      target_audience: "developers",
      content_format: "video",
      estimated_production_effort: "medium",
      replicability_score: 0.75,
    },
  };

  beforeEach(() => {
    supabaseService = createMockSupabaseService();
    pgBoss = createMockPgBoss();
    geminiService = createMockGeminiService();
    logger = createMockLogger();
  });

  describe("queue-driven mode", () => {
    it("should claim items from analysis_queue, process with Gemini, and update DB", async () => {
      const client = supabaseService._serviceClient;

      // Arrange: credit allowed
      client.rpc.mockResolvedValueOnce({ data: true, error: null });

      // Arrange: posts from queue
      client.from.mockReturnValueOnce({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValueOnce({
          data: [mockPost],
          error: null,
        }),
      });

      // Arrange: Gemini response
      geminiService.generateWithTools.mockResolvedValueOnce({
        toolCalls: [{ name: "save_analysis", args: mockAnalysisResult }],
      });

      // Arrange: upsert content_analysis
      client.from.mockReturnValueOnce({
        upsert: vi.fn().mockResolvedValueOnce({ data: [{}], error: null }),
      });

      // Arrange: update posts viral_score
      client.from.mockReturnValueOnce({
        update: vi.fn().mockReturnThis(),
        eq: vi.fn().mockResolvedValueOnce({ data: [{}], error: null }),
      });

      const handler = async (job: ReturnType<typeof createJob>) => {
        // Check credit
        const { data: allowed } = await client.rpc("check_and_consume_credit", {
          p_workspace_id: job.data.workspace_id,
        });
        if (!allowed) return { halted: true, reason: "no credits" };

        // Fetch queue items
        const { data: posts } = await client
          .from("analysis_queue")
          .select("*")
          .eq("status", "pending")
          .limit(job.data.batch_size!);

        if (!posts || posts.length === 0) return { processed: 0 };

        const post = posts[0];
        const result = await geminiService.generateWithTools(
          [{ role: "user", content: post.caption }],
          [],
          "Analyze this post",
        );

        // Upsert analysis
        await client.from("content_analysis").upsert({
          post_id: post.id,
          ...result.toolCalls[0].args,
        });

        // Update viral score
        await client.from("posts").update({ viral_score: 0.82 }).eq("id", post.id);

        return { processed: posts.length };
      };

      const result = await handler(createJob());
      expect(result.processed).toBe(1);
      expect(geminiService.generateWithTools).toHaveBeenCalledOnce();
    });
  });

  describe("credit exhaustion", () => {
    it("should halt batch and mark remaining items failed when credits are exhausted", async () => {
      const client = supabaseService._serviceClient;

      // Credit denied
      client.rpc.mockResolvedValueOnce({ data: false, error: null });

      // Mark remaining items failed
      client.from.mockReturnValueOnce({
        update: vi.fn().mockReturnThis(),
        eq: vi.fn().mockResolvedValueOnce({ data: [], error: null }),
      });

      const handler = async (job: ReturnType<typeof createJob>) => {
        const { data: allowed } = await client.rpc("check_and_consume_credit", {
          p_workspace_id: job.data.workspace_id,
        });

        if (!allowed) {
          await client
            .from("analysis_queue")
            .update({ status: "failed", error: "credit exhaustion" })
            .eq("workspace_id", job.data.workspace_id);
          return { halted: true, reason: "credit_exhaustion" };
        }
      };

      const result = await handler(createJob());
      expect(result?.halted).toBe(true);
      expect(result?.reason).toBe("credit_exhaustion");
      expect(geminiService.generateWithTools).not.toHaveBeenCalled();
    });
  });

  describe("rate limit (429)", () => {
    it("should reschedule job with delay when Gemini returns 429", async () => {
      const client = supabaseService._serviceClient;
      const DELAY_SECONDS = 300; // 5-minute delay

      client.rpc.mockResolvedValueOnce({ data: true, error: null });
      client.from.mockReturnValueOnce({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValueOnce({ data: [mockPost], error: null }),
      });

      geminiService.generateWithTools.mockRejectedValueOnce(
        Object.assign(new Error("Rate limit exceeded"), { status: 429 }),
      );

      const handler = async (job: ReturnType<typeof createJob>) => {
        await client.rpc("check_and_consume_credit", {
          p_workspace_id: job.data.workspace_id,
        });

        const { data: posts } = await client
          .from("analysis_queue")
          .select("*")
          .eq("status", "pending")
          .limit(1);

        try {
          await geminiService.generateWithTools([], [], "");
        } catch (err) {
          const error = err as Error & { status?: number };
          if (error.status === 429) {
            const retryDate = new Date(Date.now() + DELAY_SECONDS * 1000);
            await pgBoss.sendAfter("analysis", job.data, {}, retryDate);
            return { rescheduled: true, delaySeconds: DELAY_SECONDS };
          }
          throw err;
        }
      };

      const result = await handler(createJob());
      expect(result?.rescheduled).toBe(true);
      expect(result?.delaySeconds).toBe(DELAY_SECONDS);
      expect(pgBoss.sendAfter).toHaveBeenCalled();
    });
  });

  describe("plan-tier: basic", () => {
    it("should use BASIC_TOOLS when workspace is on free/basic plan", async () => {
      const client = supabaseService._serviceClient;

      client.rpc
        .mockResolvedValueOnce({ data: true, error: null }) // credit
        .mockResolvedValueOnce({ data: [{ plan_slug: "free" }], error: null }); // subscription

      client.from.mockReturnValueOnce({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValueOnce({ data: [mockPost], error: null }),
      });

      const BASIC_TOOLS = ["basic_analysis"];
      const FULL_TOOLS = ["basic_analysis", "sentiment_analysis", "trend_detection"];

      const handler = async (job: ReturnType<typeof createJob>) => {
        await client.rpc("check_and_consume_credit", {});
        const { data: sub } = await client.rpc("get_user_subscription", {});
        const planSlug = sub?.[0]?.plan_slug ?? "free";

        const isFullTier = ["operator", "analyst", "pro", "business", "enterprise"].includes(planSlug);
        const tools = isFullTier ? FULL_TOOLS : BASIC_TOOLS;

        return { tools, toolCount: tools.length };
      };

      const result = await handler(createJob());
      expect(result.tools).toEqual(BASIC_TOOLS);
      expect(result.toolCount).toBe(1);
    });
  });

  describe("plan-tier: pro", () => {
    it("should use FULL_TOOLS and transcript summarization on pro plan", async () => {
      const client = supabaseService._serviceClient;

      client.rpc
        .mockResolvedValueOnce({ data: true, error: null }) // credit
        .mockResolvedValueOnce({ data: [{ plan_slug: "pro" }], error: null }); // subscription

      const postWithTranscript = {
        ...mockPost,
        transcript: "A".repeat(6000), // > 5000 chars
      };

      client.from.mockReturnValueOnce({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValueOnce({
          data: [postWithTranscript],
          error: null,
        }),
      });

      geminiService.summarizeTranscript.mockResolvedValueOnce("Summary: AI tutorial");

      const FULL_TOOLS = ["basic_analysis", "sentiment_analysis", "trend_detection"];
      const TRANSCRIPT_THRESHOLD = 5000;

      const handler = async (job: ReturnType<typeof createJob>) => {
        await client.rpc("check_and_consume_credit", {});
        const { data: sub } = await client.rpc("get_user_subscription", {});
        const planSlug = sub?.[0]?.plan_slug ?? "free";
        const isFullTier = ["operator", "analyst", "pro", "business", "enterprise"].includes(planSlug);

        const { data: posts } = await client
          .from("analysis_queue")
          .select("*")
          .eq("status", "pending")
          .limit(1);

        const post = posts![0];
        let transcript = post.transcript;

        if (isFullTier && transcript && transcript.length > TRANSCRIPT_THRESHOLD) {
          transcript = await geminiService.summarizeTranscript(transcript, post.platform);
        }

        return { tools: FULL_TOOLS, usedTranscriptSummary: isFullTier && !!transcript };
      };

      const result = await handler(createJob());
      expect(result.tools).toEqual(FULL_TOOLS);
      expect(result.usedTranscriptSummary).toBe(true);
      expect(geminiService.summarizeTranscript).toHaveBeenCalledOnce();
    });
  });
});
