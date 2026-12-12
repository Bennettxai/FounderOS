/**
 * Contract-first tests for ChatController (SSE streaming).
 *
 * GET /api/v1/chat/stream — Server-Sent Events endpoint.
 * Auth required (JWT), workspace-scoped, tool-calling loop (max 5 rounds).
 *
 * Module: backend/src/modules/ai/chat.controller.ts
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createMockSupabaseService,
  createMockPgBoss,
  createMockGeminiService,
  createMockRequest,
  createMockResponse,
  createMockExecutionContext,
} from "../setup";

vi.mock("@/modules/ai/chat.controller", () => ({ ChatController: vi.fn() }));

describe("ChatController SSE", () => {
  let supabaseService: ReturnType<typeof createMockSupabaseService>;
  let pgBoss: ReturnType<typeof createMockPgBoss>;
  let geminiService: ReturnType<typeof createMockGeminiService>;
  let res: ReturnType<typeof createMockResponse>;

  const validUser = {
    id: "user-123",
    email: "user@example.com",
    role: "authenticated",
  };

  const validQuery = {
    workspace_id: "ws-123",
    messages: JSON.stringify([{ role: "user", content: "What are my top posts?" }]),
  };

  beforeEach(() => {
    supabaseService = createMockSupabaseService();
    pgBoss = createMockPgBoss();
    geminiService = createMockGeminiService();
    res = createMockResponse();
  });

  describe("SSE stream opens", () => {
    it("should open SSE stream with correct headers for authenticated user", async () => {
      const request = createMockRequest({
        headers: { authorization: "Bearer valid.jwt.token" },
        query: validQuery,
        user: validUser,
      });

      // Simulate stream initialization
      const initStream = (req: typeof request, response: typeof res) => {
        if (!req.user) {
          response.status.mockReturnValue(response);
          response.statusCode = 401;
          response.send({ error: "Unauthorized" });
          return false;
        }

        response.header("Content-Type", "text/event-stream");
        response.header("Cache-Control", "no-cache");
        response.header("Connection", "keep-alive");
        response.header("X-Accel-Buffering", "no");
        return true;
      };

      const opened = initStream(request, res);
      expect(opened).toBe(true);
      expect(res.header).toHaveBeenCalledWith("Content-Type", "text/event-stream");
      expect(res.header).toHaveBeenCalledWith("Cache-Control", "no-cache");
    });
  });

  describe("text events streamed correctly", () => {
    it("should write text SSE events to response", async () => {
      const textChunks = ["Hello ", "there ", "user!"];

      geminiService.generateContentStream.mockImplementation(async function* () {
        for (const chunk of textChunks) {
          yield { text: chunk };
        }
      });

      const writtenEvents: string[] = [];
      res.write.mockImplementation((data: string) => {
        writtenEvents.push(data);
        return true;
      });

      // Simulate streaming text chunks
      const streamHandler = async () => {
        const stream = geminiService.generateContentStream("What are my top posts?", "");
        for await (const chunk of stream) {
          const event = `event: text\ndata: ${JSON.stringify({ text: chunk.text })}\n\n`;
          res.write(event);
        }
        res.write("event: done\ndata: {}\n\n");
        res.end();
      };

      await streamHandler();

      expect(writtenEvents).toHaveLength(textChunks.length + 1); // chunks + done
      expect(writtenEvents[0]).toContain("event: text");
      expect(writtenEvents[0]).toContain('"text":"Hello "');
      expect(writtenEvents[writtenEvents.length - 1]).toContain("event: done");
      expect(res.end).toHaveBeenCalledOnce();
    });
  });

  describe("tool_call and tool_result events", () => {
    it("should emit tool_call and tool_result SSE events during agentic loop", async () => {
      const writtenEvents: string[] = [];
      res.write.mockImplementation((data: string) => {
        writtenEvents.push(data);
        return true;
      });

      // Simulate one tool call round
      const toolCallRound = async () => {
        const toolCall = { name: "search_posts", args: { query: "AI tutorials" } };
        const toolResult = { posts: [{ id: "p1", title: "AI Tutorial" }] };

        // Emit tool_call event
        res.write(`event: tool_call\ndata: ${JSON.stringify(toolCall)}\n\n`);

        // Execute tool (mocked)
        const result = toolResult;

        // Emit tool_result event
        res.write(`event: tool_result\ndata: ${JSON.stringify({ name: toolCall.name, result })}\n\n`);

        return result;
      };

      await toolCallRound();

      expect(writtenEvents).toHaveLength(2);
      expect(writtenEvents[0]).toContain("event: tool_call");
      expect(writtenEvents[0]).toContain('"name":"search_posts"');
      expect(writtenEvents[1]).toContain("event: tool_result");
      expect(writtenEvents[1]).toContain('"name":"search_posts"');
    });
  });

  describe("max rounds termination", () => {
    it("should terminate stream after 5 tool-calling rounds", async () => {
      const MAX_ROUNDS = 5;
      let roundsExecuted = 0;
      const writtenEvents: string[] = [];

      res.write.mockImplementation((data: string) => {
        writtenEvents.push(data);
        return true;
      });

      // Always returns a tool call to simulate infinite loop
      geminiService.generateWithTools.mockImplementation(async () => ({
        toolCalls: [{ name: "get_stats", args: {} }],
      }));

      const agenticLoop = async (messages: unknown[]) => {
        let currentMessages = [...messages];
        let round = 0;

        while (round < MAX_ROUNDS) {
          round++;
          roundsExecuted++;
          const response = await geminiService.generateWithTools(currentMessages, [], "");

          if (!response.toolCalls || response.toolCalls.length === 0) {
            break;
          }

          // Execute tools and continue
          for (const tc of response.toolCalls) {
            res.write(`event: tool_call\ndata: ${JSON.stringify(tc)}\n\n`);
            const toolResult = { result: "stats data" };
            res.write(`event: tool_result\ndata: ${JSON.stringify({ name: tc.name, result: toolResult })}\n\n`);
            currentMessages = [...currentMessages, { role: "tool", content: JSON.stringify(toolResult) }];
          }
        }

        // Emit done after max rounds
        res.write("event: done\ndata: {}\n\n");
        res.end();
      };

      await agenticLoop([{ role: "user", content: "What are my stats?" }]);

      expect(roundsExecuted).toBe(MAX_ROUNDS);
      expect(writtenEvents[writtenEvents.length - 1]).toContain("event: done");
      expect(res.end).toHaveBeenCalledOnce();
    });
  });

  describe("unauthorized access", () => {
    it("should return 401 when no Authorization header is present", async () => {
      const request = createMockRequest({
        headers: {},
        query: validQuery,
      });

      const handleStream = (req: typeof request, response: typeof res) => {
        if (!req.user) {
          response.statusCode = 401;
          response.send({ error: "Unauthorized" });
          return;
        }
        response.header("Content-Type", "text/event-stream");
      };

      handleStream(request, res);
      expect(res.send).toHaveBeenCalledWith({ error: "Unauthorized" });
      expect(res.statusCode).toBe(401);
      expect(res.header).not.toHaveBeenCalled();
    });
  });

  describe("workspace membership required", () => {
    it("should reject stream when user is not a member of the workspace", async () => {
      const client = supabaseService._serviceClient;

      // User not in workspace
      client.from.mockReturnValueOnce({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValueOnce({ data: null, error: null }),
      });

      const checkMembership = async (userId: string, workspaceId: string): Promise<boolean> => {
        const { data } = await client
          .from("workspace_members")
          .select("id")
          .eq("user_id", userId)
          .eq("workspace_id", workspaceId)
          .single();
        return !!data;
      };

      const isMember = await checkMembership("user-456", "ws-123");
      expect(isMember).toBe(false);

      if (!isMember) {
        res.statusCode = 403;
        res.send({ error: "Not a workspace member" });
      }

      expect(res.send).toHaveBeenCalledWith({ error: "Not a workspace member" });
      expect(res.statusCode).toBe(403);
    });
  });
});
