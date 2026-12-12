/**
 * Chat SSE controller — POST /api/v1/chat/stream
 *
 * Ported from supabase/functions/chat-agent/index.ts.
 *
 * Spec:
 * - JWT auth required (AuthGuard)
 * - Body: { workspace_id, messages }
 * - SSE events: delta, tool_call, tool_result, error, done
 * - Max 5 tool-calling rounds
 */
import {
  Controller,
  Post,
  Body,
  Req,
  Res,
  UseGuards,
  BadRequestException,
  ForbiddenException,
  Logger,
  HttpCode,
  HttpStatus,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { FastifyRequest, FastifyReply } from "fastify";
import { AuthGuard } from "../auth/auth.guard";
import { CurrentUser, CurrentJwt } from "../auth/auth.decorator";
import { SupabaseService } from "../supabase/supabase.service";
import { GeminiService } from "./gemini.service";
import {
  ChatService,
  ChatMessage,
  CHAT_TOOLS,
  buildSystemPrompt,
} from "./chat.service";
import { ConfigService } from "@nestjs/config";

const MAX_TOOL_ROUNDS = 5;
const MAX_MESSAGES = 50;
const MAX_MESSAGE_LENGTH = 8000;

interface SseWriter {
  write: (event: string, data: unknown) => void;
}

function makeSseWriter(reply: FastifyReply): SseWriter {
  return {
    write(event: string, data: unknown): void {
      const line = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
      void reply.raw.write(line);
    },
  };
}

@Controller("chat")
@UseGuards(AuthGuard)
export class ChatController {
  private readonly logger = new Logger(ChatController.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly gemini: GeminiService,
    private readonly chatService: ChatService,
    private readonly config: ConfigService,
  ) {}

  @Post("stream")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async stream(
    @Body() body: { workspace_id?: string; messages?: unknown },
    @CurrentUser() user: { id: string },
    @CurrentJwt() jwt: string,
    @Req() _req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const workspaceId = body.workspace_id;
    if (!workspaceId || typeof workspaceId !== "string") {
      throw new BadRequestException("workspace_id is required");
    }

    if (!body.messages || !Array.isArray(body.messages)) {
      throw new BadRequestException("messages must be a valid JSON array");
    }

    const messages = body.messages as ChatMessage[];

    if (messages.length > MAX_MESSAGES) {
      throw new BadRequestException(`Too many messages (max ${MAX_MESSAGES})`);
    }
    for (const msg of messages) {
      if (
        typeof msg.content === "string" &&
        msg.content.length > MAX_MESSAGE_LENGTH
      ) {
        throw new BadRequestException(
          `Message too long (max ${MAX_MESSAGE_LENGTH} chars)`,
        );
      }
    }

    // Verify workspace membership
    const client = this.supabase.getServiceRoleClient();
    const { data: membership, error: memberError } = await client
      .from("workspace_members")
      .select("role")
      .eq("workspace_id", workspaceId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (memberError || !membership) {
      throw new ForbiddenException("Not a member of this workspace");
    }

    // Set SSE headers
    void reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const sse = makeSseWriter(reply);

    try {
      const apiKey = await this.gemini.resolveApiKey(workspaceId);
      const stats = await this.chatService.getWorkspaceStats(workspaceId);
      const systemPrompt = buildSystemPrompt(stats);

      const userAuthHeader = `Bearer ${jwt}`;

      // Build initial message array for Gemini
      const apiMessages: ChatMessage[] = [
        { role: "system", content: systemPrompt },
        ...messages.map((m) => ({ role: m.role, content: m.content })),
      ];

      let currentMessages = apiMessages;
      let toolRound = 0;

      while (toolRound <= MAX_TOOL_ROUNDS) {
        const result = await this.gemini.generateWithTools(
          currentMessages.slice(1), // skip system — passed as systemMsg
          CHAT_TOOLS as Parameters<typeof this.gemini.generateWithTools>[1],
          systemPrompt,
          undefined,
          { max_tokens: 2000 },
          apiKey,
        );

        // Stream text content in chunks
        if (result.content) {
          let chunk = "";
          for (const word of result.content.split(/(\s+)/)) {
            chunk += word;
            if (chunk.length >= 6) {
              sse.write("delta", { content: chunk });
              chunk = "";
            }
          }
          if (chunk) sse.write("delta", { content: chunk });
        }

        // Handle tool calls
        if (result.tool_calls?.length) {
          const toolResults: ChatMessage[] = [];

          for (const toolCall of result.tool_calls) {
            const toolName = toolCall.function.name;
            let toolArgs: Record<string, unknown> = {};
            try {
              toolArgs = JSON.parse(
                toolCall.function.arguments || "{}",
              ) as Record<string, unknown>;
            } catch {
              toolArgs = {};
            }

            sse.write("tool_call", {
              id: toolCall.id,
              name: toolName,
              arguments: toolArgs,
            });

            try {
              const toolResult = await this.chatService.executeTool(
                toolName,
                toolArgs,
                workspaceId,
                userAuthHeader,
              );

              sse.write("tool_result", {
                id: toolCall.id,
                name: toolName,
                result: toolResult,
              });

              toolResults.push({
                role: "tool",
                content: JSON.stringify(toolResult),
                tool_call_id: toolCall.id,
              });
            } catch (toolErr) {
              const errorResult = {
                error:
                  toolErr instanceof Error
                    ? toolErr.message
                    : "Tool execution failed",
              };
              sse.write("tool_result", {
                id: toolCall.id,
                name: toolName,
                result: errorResult,
              });
              toolResults.push({
                role: "tool",
                content: JSON.stringify(errorResult),
                tool_call_id: toolCall.id,
              });
            }
          }

          // Append assistant + tool results for next round
          currentMessages = [
            ...currentMessages,
            {
              role: "assistant",
              content: result.content || null,
              tool_calls: result.tool_calls,
            },
            ...toolResults,
          ];

          toolRound++;
          continue;
        }

        // No tool calls — conversation is complete
        break;
      }

      if (toolRound > MAX_TOOL_ROUNDS) {
        sse.write("error", {
          message: "Too many tool call rounds. Please simplify your request.",
        });
      }

      sse.write("done", {});
    } catch (err) {
      this.logger.error("Chat stream error:", err);

      const httpErr = err as Error & { status?: number };
      if (httpErr.status === 429) {
        sse.write("error", {
          message: "Rate limit exceeded. Please wait a moment and try again.",
        });
      } else if (httpErr.status === 402) {
        sse.write("error", {
          message: "AI credits exhausted. Please add credits to continue.",
        });
      } else {
        sse.write("error", {
          message: err instanceof Error ? err.message : "Internal error",
        });
      }
    } finally {
      reply.raw.end();
    }
  }
}
