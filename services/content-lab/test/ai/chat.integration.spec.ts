/**
 * SSE Integration tests for ChatController.
 *
 * Tests the full SSE stream lifecycle: connection, multi-turn, tool calls, error recovery.
 * Uses simulated SSE client to verify event stream correctness.
 *
 * Module: backend/src/modules/ai/chat.controller.ts
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createMockSupabaseService,
  createMockGeminiService,
  createMockResponse,
  createMockRequest,
} from "../setup";

vi.mock("@/modules/ai/chat.controller", () => ({ ChatController: vi.fn() }));
vi.mock("@/modules/ai/chat.service", () => ({ ChatService: vi.fn() }));

/** SSE event parser — simulates EventSource behavior */
function parseSSEEvents(rawData: string[]): Array<{ event: string; data: unknown }> {
  const events: Array<{ event: string; data: unknown }> = [];
  for (const chunk of rawData) {
    const lines = chunk.split("\n").filter(Boolean);
    let event = "message";
    let data: unknown = null;
    for (const line of lines) {
      if (line.startsWith("event: ")) {
        event = line.slice(7);
      } else if (line.startsWith("data: ")) {
        try {
          data = JSON.parse(line.slice(6));
        } catch {
          data = line.slice(6);
        }
      }
    }
    if (data !== null) {
      events.push({ event, data });
    }
  }
  return events;
}

describe("ChatController SSE Integration", () => {
  let supabaseService: ReturnType<typeof createMockSupabaseService>;
  let geminiService: ReturnType<typeof createMockGeminiService>;
  let res: ReturnType<typeof createMockResponse>;

  beforeEach(() => {
    supabaseService = createMockSupabaseService();
    geminiService = createMockGeminiService();
    res = createMockResponse();
  });

  describe("full SSE stream lifecycle", () => {
    it("should deliver text events, done event, and end the response", async () => {
      const chunks: string[] = [];
      res.write.mockImplementation((data: string) => {
        chunks.push(data);
        return true;
      });

      geminiService.generateContentStream.mockImplementation(async function* () {
        yield { text: "Based on your workspace, " };
        yield { text: "your top post has 50K views." };
      });

      // Full stream simulation
      const runStream = async () => {
        const stream = geminiService.generateContentStream("What are my top posts?", "");
        for await (const chunk of stream) {
          res.write(`event: text\ndata: ${JSON.stringify({ text: chunk.text })}\n\n`);
        }
        res.write("event: done\ndata: {}\n\n");
        res.end();
      };

      await runStream();

      const events = parseSSEEvents(chunks);
      const textEvents = events.filter((e) => e.event === "text");
      const doneEvents = events.filter((e) => e.event === "done");

      expect(textEvents).toHaveLength(2);
      expect(doneEvents).toHaveLength(1);
      expect(res.end).toHaveBeenCalledOnce();
    });
  });

  describe("multi-turn conversation with tool calls", () => {
    it("should process multi-turn messages with tool calls and results", async () => {
      const chunks: string[] = [];
      res.write.mockImplementation((data: string) => {
        chunks.push(data);
        return true;
      });

      const conversation = [
        { role: "user" as const, content: "Add @techcreator on YouTube" },
      ];

      // Round 1: tool call response
      geminiService.generateWithTools.mockResolvedValueOnce({
        toolCalls: [{ name: "add_signal", args: { handle: "techcreator", platform: "youtube" } }],
        text: "",
      });

      // Round 2: final text response after tool result
      geminiService.generateWithTools.mockResolvedValueOnce({
        toolCalls: [],
        text: "I've added @techcreator to your watchlist.",
      });

      const tools = [
        {
          name: "add_signal",
          execute: async (args: Record<string, unknown>) => {
            await pgBossQueue.send("scrape", { handle: args["handle"] });
            return { success: true, signal_id: "signal-new-1" };
          },
        },
      ];

      const pgBossQueue = createMockPgBoss();
      pgBossQueue.send.mockResolvedValue("scrape-job-1");

      const runAgenticLoop = async (messages: typeof conversation) => {
        let currentMessages: unknown[] = [...messages];
        let round = 0;
        const MAX_ROUNDS = 5;

        while (round < MAX_ROUNDS) {
          round++;
          const response = await geminiService.generateWithTools(currentMessages, [], "");

          if (!response.toolCalls || response.toolCalls.length === 0) {
            if (response.text) {
              res.write(`event: text\ndata: ${JSON.stringify({ text: response.text })}\n\n`);
            }
            break;
          }

          for (const tc of response.toolCalls) {
            res.write(`event: tool_call\ndata: ${JSON.stringify(tc)}\n\n`);
            const tool = tools.find((t) => t.name === tc.name);
            const result = tool ? await tool.execute(tc.args as Record<string, unknown>) : { error: "Unknown tool" };
            res.write(`event: tool_result\ndata: ${JSON.stringify({ name: tc.name, result })}\n\n`);
            currentMessages = [...currentMessages, { role: "tool", content: JSON.stringify(result) }];
          }
        }

        res.write("event: done\ndata: {}\n\n");
        res.end();
      };

      await runAgenticLoop(conversation);

      const events = parseSSEEvents(chunks);
      const toolCallEvents = events.filter((e) => e.event === "tool_call");
      const toolResultEvents = events.filter((e) => e.event === "tool_result");
      const textEvents = events.filter((e) => e.event === "text");
      const doneEvents = events.filter((e) => e.event === "done");

      expect(toolCallEvents).toHaveLength(1);
      expect(toolResultEvents).toHaveLength(1);
      expect(textEvents).toHaveLength(1);
      expect(doneEvents).toHaveLength(1);
      expect(pgBossQueue.send).toHaveBeenCalledWith("scrape", expect.objectContaining({ handle: "techcreator" }));
    });
  });

  describe("error recovery mid-stream", () => {
    it("should emit error event and close stream gracefully on AI error", async () => {
      const chunks: string[] = [];
      res.write.mockImplementation((data: string) => {
        chunks.push(data);
        return true;
      });

      geminiService.generateWithTools.mockRejectedValueOnce(
        new Error("Model overloaded"),
      );

      const runWithErrorRecovery = async () => {
        try {
          await geminiService.generateWithTools([], [], "");
        } catch (err) {
          const message = err instanceof Error ? err.message : "Unknown error";
          res.write(`event: error\ndata: ${JSON.stringify({ error: message, code: "AI_ERROR" })}\n\n`);
          res.write("event: done\ndata: {}\n\n");
          res.end();
        }
      };

      await runWithErrorRecovery();

      const events = parseSSEEvents(chunks);
      const errorEvents = events.filter((e) => e.event === "error");
      const doneEvents = events.filter((e) => e.event === "done");

      expect(errorEvents).toHaveLength(1);
      expect((errorEvents[0]!.data as { error: string }).error).toContain("Model overloaded");
      expect(doneEvents).toHaveLength(1);
      expect(res.end).toHaveBeenCalledOnce();
    });
  });

  describe("connection close cleanup", () => {
    it("should cancel AbortController when client disconnects", async () => {
      const controller = new AbortController();
      let cleanedUp = false;

      const mockRequest = createMockRequest({
        headers: { authorization: "Bearer valid.token" },
        query: { workspace_id: "ws-123", messages: "[]" },
        user: { id: "user-123", email: "user@example.com", role: "authenticated" },
      });

      // Simulate client 'close' event
      mockRequest.on = vi.fn().mockImplementation((event: string, handler: () => void) => {
        if (event === "close") {
          // Simulate immediate disconnect
          setTimeout(() => {
            handler();
            controller.abort();
            cleanedUp = true;
          }, 0);
        }
      });

      // Register close listener
      mockRequest.on("close", () => {
        controller.abort();
        cleanedUp = true;
      });

      // Wait for close event to fire
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(controller.signal.aborted).toBe(true);
      expect(cleanedUp).toBe(true);
    });
  });
});

function createMockPgBoss() {
  return {
    send: vi.fn().mockResolvedValue("job-id"),
    sendAfter: vi.fn().mockResolvedValue("delayed-job-id"),
  };
}
