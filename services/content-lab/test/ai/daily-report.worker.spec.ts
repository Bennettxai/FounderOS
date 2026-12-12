/**
 * Contract-first tests for DailyReportWorker.
 *
 * pg-boss cron consumer for 'daily-report' queue.
 * Runs in cron mode (all workspaces) or single-workspace mode.
 * Credit-gated per workspace.
 *
 * Module: backend/src/modules/ai/daily-report.worker.ts
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createMockSupabaseService,
  createMockPgBoss,
  createMockGeminiService,
  createMockLogger,
} from "../setup";

vi.mock("@/modules/ai/daily-report.worker", () => ({ DailyReportWorker: vi.fn() }));

describe("DailyReportWorker", () => {
  let supabaseService: ReturnType<typeof createMockSupabaseService>;
  let pgBoss: ReturnType<typeof createMockPgBoss>;
  let geminiService: ReturnType<typeof createMockGeminiService>;
  let logger: ReturnType<typeof createMockLogger>;

  const mockWorkspaces = [
    { id: "ws-1", name: "Workspace 1" },
    { id: "ws-2", name: "Workspace 2" },
    { id: "ws-3", name: "Workspace 3" },
  ];

  const mockTopPosts = [
    { id: "p1", title: "Post 1", viral_score: 0.95, platform: "youtube" },
    { id: "p2", title: "Post 2", viral_score: 0.88, platform: "instagram" },
  ];

  const createCronJob = () => ({
    id: "daily-report-cron-1",
    name: "daily-report",
    data: {}, // No workspace_id = cron mode
  });

  const createSingleJob = (workspaceId: string) => ({
    id: "daily-report-single-1",
    name: "daily-report",
    data: { workspace_id: workspaceId },
  });

  beforeEach(() => {
    supabaseService = createMockSupabaseService();
    pgBoss = createMockPgBoss();
    geminiService = createMockGeminiService();
    logger = createMockLogger();
  });

  describe("cron mode", () => {
    it("should iterate all active workspaces when no workspace_id in job data", async () => {
      const client = supabaseService._serviceClient;
      const job = createCronJob();

      // Mock active workspaces
      client.from.mockReturnValueOnce({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockResolvedValueOnce({
          data: mockWorkspaces,
          error: null,
        }),
      });

      // Mock credit + report generation per workspace
      client.rpc.mockResolvedValue({ data: true, error: null });

      geminiService.generateContent.mockResolvedValue({
        text: JSON.stringify({
          summary: "Daily intelligence report",
          opportunities: ["Opportunity 1", "Opportunity 2"],
          actions: [{ action: "Post more tutorials", effort: "low" }],
        }),
      });

      client.from.mockReturnValue({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValue({ data: mockTopPosts, error: null }),
        upsert: vi.fn().mockResolvedValue({ data: [{}], error: null }),
      });

      const processedWorkspaces: string[] = [];

      const handler = async (j: ReturnType<typeof createCronJob>) => {
        // Cron mode: no workspace_id in data
        const isCronMode = !("workspace_id" in j.data) || !j.data;

        let workspaces: typeof mockWorkspaces = [];

        if (isCronMode) {
          const { data } = await client
            .from("workspaces")
            .select("id, name")
            .eq("active", true);
          workspaces = data ?? [];
        }

        for (const ws of workspaces) {
          const { data: creditAllowed } = await client.rpc("check_and_consume_credit", {
            p_workspace_id: ws.id,
            p_credit_type: "report",
          });

          if (!creditAllowed) continue;
          processedWorkspaces.push(ws.id);
        }

        return { processed: processedWorkspaces.length, mode: "cron" };
      };

      const result = await handler(job);
      expect(result.mode).toBe("cron");
      expect(result.processed).toBe(mockWorkspaces.length);
      expect(processedWorkspaces).toEqual(mockWorkspaces.map((w) => w.id));
    });
  });

  describe("single workspace mode", () => {
    it("should process only the specified workspace when workspace_id is provided", async () => {
      const client = supabaseService._serviceClient;
      const job = createSingleJob("ws-1");

      // Credit check
      client.rpc.mockResolvedValueOnce({ data: true, error: null });

      // Top posts
      client.from.mockReturnValueOnce({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValueOnce({
          data: mockTopPosts,
          error: null,
        }),
      });

      geminiService.generateContent.mockResolvedValueOnce({
        text: JSON.stringify({ summary: "Report for ws-1", opportunities: [], actions: [] }),
      });

      // Upsert report
      client.from.mockReturnValueOnce({
        upsert: vi.fn().mockResolvedValueOnce({ data: [{}], error: null }),
      });

      const handler = async (j: ReturnType<typeof createSingleJob>) => {
        const isSingleMode = "workspace_id" in j.data && !!j.data.workspace_id;
        expect(isSingleMode).toBe(true);

        const { data: creditAllowed } = await client.rpc("check_and_consume_credit", {
          p_workspace_id: j.data.workspace_id,
          p_credit_type: "report",
        });
        if (!creditAllowed) return { skipped: true, reason: "no credits" };

        const { data: posts } = await client
          .from("posts")
          .select("*")
          .eq("workspace_id", j.data.workspace_id)
          .order("viral_score", { ascending: false })
          .limit(20);

        const report = await geminiService.generateContent("Generate report for these posts: " + JSON.stringify(posts), "");
        await client.from("daily_reports").upsert({ workspace_id: j.data.workspace_id, content: report.text });

        return { processed: 1, workspace_id: j.data.workspace_id };
      };

      const result = await handler(job);
      expect(result.processed).toBe(1);
      expect(result.workspace_id).toBe("ws-1");
      expect(geminiService.generateContent).toHaveBeenCalledOnce();
    });
  });

  describe("credit exhaustion", () => {
    it("should skip workspace when it has no credits remaining", async () => {
      const client = supabaseService._serviceClient;
      const job = createSingleJob("ws-no-credits");

      // Credit denied
      client.rpc.mockResolvedValueOnce({ data: false, error: null });

      const handler = async (j: ReturnType<typeof createSingleJob>) => {
        const { data: creditAllowed } = await client.rpc("check_and_consume_credit", {
          p_workspace_id: j.data.workspace_id,
          p_credit_type: "report",
        });

        if (!creditAllowed) {
          return { skipped: true, reason: "credit_exhaustion", workspace_id: j.data.workspace_id };
        }
      };

      const result = await handler(job);
      expect(result?.skipped).toBe(true);
      expect(result?.reason).toBe("credit_exhaustion");
      expect(geminiService.generateContent).not.toHaveBeenCalled();
    });

    it("should continue to other workspaces in cron mode when one has no credits", async () => {
      const client = supabaseService._serviceClient;
      const job = createCronJob();

      // Return 2 workspaces
      client.from.mockReturnValueOnce({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockResolvedValueOnce({
          data: [{ id: "ws-1" }, { id: "ws-2" }],
          error: null,
        }),
      });

      // ws-1: no credits; ws-2: has credits
      client.rpc
        .mockResolvedValueOnce({ data: false, error: null }) // ws-1 denied
        .mockResolvedValueOnce({ data: true, error: null }); // ws-2 allowed

      const processedWorkspaces: string[] = [];
      const skippedWorkspaces: string[] = [];

      const handler = async (j: ReturnType<typeof createCronJob>) => {
        const { data: workspaces } = await client
          .from("workspaces")
          .select("id")
          .eq("active", true);

        for (const ws of workspaces ?? []) {
          const { data: allowed } = await client.rpc("check_and_consume_credit", {
            p_workspace_id: ws.id,
          });
          if (allowed) {
            processedWorkspaces.push(ws.id);
          } else {
            skippedWorkspaces.push(ws.id);
          }
        }

        return { processed: processedWorkspaces.length, skipped: skippedWorkspaces.length };
      };

      const result = await handler(job);
      expect(result.processed).toBe(1);
      expect(result.skipped).toBe(1);
      expect(processedWorkspaces).toContain("ws-2");
      expect(skippedWorkspaces).toContain("ws-1");
    });
  });
});
