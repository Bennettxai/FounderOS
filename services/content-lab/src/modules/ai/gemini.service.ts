/**
 * Gemini service — wraps the Google Generative AI API.
 *
 * Key behaviours:
 * - All calls enforce a 60-second AbortSignal timeout.
 * - Workspace-specific API keys are resolved from workspace_secrets table
 *   (via the get_workspace_secret RPC), falling back to GEMINI_API_KEY env.
 * - Uses the OpenAI-compatible endpoint so we can reuse the same tool-calling
 *   schema format that the edge functions already define.
 */
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { SupabaseService } from "../supabase/supabase.service";

const GEMINI_BASE =
  "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const DEFAULT_MODEL = "gemini-2.0-flash";
const TIMEOUT_MS = 60_000;

export interface GeminiMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_call_id?: string;
  tool_calls?: GeminiToolCall[];
}

export interface GeminiToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface GeminiTool {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface GeminiToolChoice {
  type: "function";
  function: { name: string };
}

export interface GenerateOptions {
  model?: string;
  temperature?: number;
  max_tokens?: number;
}

export interface GenerateResult {
  content: string;
  tool_calls?: GeminiToolCall[];
  /** The model that answered (W9: written to content_analysis.analyzed_by). */
  model?: string;
  /** Token counts from the response, for the usage outbox (§6.8); null when not reported. */
  usage?: { tokens_in: number | null; tokens_out: number | null };
}

/** Raised when no Gemini key exists (W6): analysis reports not_configured instead of throwing at boot. */
export class GeminiNotConfiguredError extends Error {
  readonly status = 503;
  readonly code = "not_configured";
  constructor() {
    super("Gemini is not set up: GEMINI_API_KEY is empty in the Content Lab service env.");
  }
}

@Injectable()
export class GeminiService {
  private readonly logger = new Logger(GeminiService.name);
  private readonly defaultApiKey: string | undefined;
  private readonly model: string;
  private readonly fosMode: boolean;

  constructor(
    private readonly config: ConfigService,
    private readonly supabase: SupabaseService,
  ) {
    // W6: GEMINI_API_KEY is optional in the env schema, so a missing key no
    // longer throws here; calls raise GeminiNotConfiguredError instead.
    this.defaultApiKey = this.config.get<string>("GEMINI_API_KEY") || undefined;
    this.model = this.config.get<string>("GEMINI_MODEL") || DEFAULT_MODEL;
    this.fosMode = (this.config.get<string>("FOS_MODE") ?? "1") === "1";
  }

  /** Whether an install-level key exists (the health details capability). */
  configured(): boolean {
    return Boolean(this.defaultApiKey);
  }

  /** The model id analysis runs on (GEMINI_MODEL, default gemini-2.0-flash). */
  modelId(): string {
    return this.model;
  }

  private keyOrThrow(key?: string): string {
    const k = key ?? this.defaultApiKey;
    if (!k) throw new GeminiNotConfiguredError();
    return k;
  }

  /**
   * Resolve the API key to use for a given workspace.
   * Checks workspace_secrets first; falls back to the global env key.
   */
  async resolveApiKey(workspaceId?: string): Promise<string> {
    // FounderOS: Gemini keys are install level only (M03 §5.1, §11 Q1).
    if (!workspaceId || this.fosMode) return this.keyOrThrow();

    try {
      const client = this.supabase.getServiceRoleClient();
      const { data: wsKey } = await client.rpc("get_workspace_secret", {
        p_workspace_id: workspaceId,
        p_key_name: "ai_gateway_key",
      });
      if (wsKey) {
        this.logger.log(
          `Using workspace-specific API key for workspace ${workspaceId}`,
        );
        return wsKey as string;
      }
    } catch {
      this.logger.log(
        `No workspace secret found for ${workspaceId}, using env default`,
      );
    }

    return this.keyOrThrow();
  }

  /**
   * Single-turn text generation.
   */
  async generateContent(
    prompt: string,
    systemMsg: string,
    options: GenerateOptions = {},
    apiKey?: string,
  ): Promise<string> {
    const key = this.keyOrThrow(apiKey);
    const messages: GeminiMessage[] = [
      { role: "system", content: systemMsg },
      { role: "user", content: prompt },
    ];

    const response = await this.callApi(key, messages, options);
    return response.content ?? "";
  }

  /**
   * Streaming text generation — yields content delta strings.
   * Uses the non-streaming endpoint chunked in memory for compatibility
   * (the edge function did the same word-chunking trick).
   */
  async *generateContentStream(
    prompt: string,
    systemMsg: string,
    options: GenerateOptions = {},
    apiKey?: string,
  ): AsyncGenerator<string> {
    const content = await this.generateContent(
      prompt,
      systemMsg,
      options,
      apiKey,
    );
    // Yield in ~6-char chunks to simulate streaming
    let chunk = "";
    for (const word of content.split(/(\s+)/)) {
      chunk += word;
      if (chunk.length >= 6) {
        yield chunk;
        chunk = "";
      }
    }
    if (chunk) yield chunk;
  }

  /**
   * Tool-calling mode — returns the full result including tool_calls.
   */
  async generateWithTools(
    messages: GeminiMessage[],
    tools: GeminiTool[],
    systemMsg: string,
    toolChoice?: GeminiToolChoice,
    options: GenerateOptions = {},
    apiKey?: string,
  ): Promise<GenerateResult> {
    const key = this.keyOrThrow(apiKey);
    const fullMessages: GeminiMessage[] = [
      { role: "system", content: systemMsg },
      ...messages,
    ];
    return this.callApi(key, fullMessages, options, tools, toolChoice);
  }

  /**
   * Summarize a long transcript before analysis to stay within token limits.
   * Falls back to truncation on error — identical behaviour to the edge function.
   */
  async summarizeTranscript(
    transcript: string,
    platform: string,
    apiKey?: string,
  ): Promise<string> {
    const key = this.keyOrThrow(apiKey);

    try {
      this.logger.log(
        `Summarizing long transcript (${transcript.length} chars)...`,
      );

      const body = JSON.stringify({
        model: this.model,
        messages: [
          {
            role: "system",
            content:
              "You are a content summarizer. Preserve key points, hooks, frameworks, calls-to-action, and any tools or products mentioned. Keep the summary detailed enough for content analysis.",
          },
          {
            role: "user",
            content: `Summarize this ${platform} video transcript into a detailed summary (800-1200 words). Preserve the structure, key arguments, hooks, and any specific claims or data points:\n\n${transcript.substring(0, 15000)}`,
          },
        ],
        temperature: 0.3,
        max_tokens: 2000,
      });

      const response = await fetch(GEMINI_BASE, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      if (!response.ok) {
        this.logger.error(
          `Transcript summarization failed: ${response.status}`,
        );
        return transcript.substring(0, 5000);
      }

      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const summary = data.choices?.[0]?.message?.content?.trim();
      return summary || transcript.substring(0, 5000);
    } catch (err) {
      this.logger.error("Transcript summarization error:", err);
      return transcript.substring(0, 5000);
    }
  }

  // ── Private helpers ────────────────────────────────────────────────

  private async callApi(
    apiKey: string,
    messages: GeminiMessage[],
    options: GenerateOptions,
    tools?: GeminiTool[],
    toolChoice?: GeminiToolChoice,
  ): Promise<GenerateResult> {
    const body: Record<string, unknown> = {
      model: options.model ?? this.model,
      messages,
      temperature: options.temperature,
      max_tokens: options.max_tokens,
    };
    if (tools) body.tools = tools;
    if (toolChoice) body.tool_choice = toolChoice;

    // Remove undefined keys
    Object.keys(body).forEach((k) => body[k] === undefined && delete body[k]);

    const response = await fetch(GEMINI_BASE, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "Unknown error");
      const err = new Error(
        `Gemini API error: ${response.status} — ${errorText}`,
      ) as Error & { status: number };
      err.status = response.status;
      throw err;
    }

    const data = (await response.json()) as {
      model?: string;
      choices?: Array<{
        message?: {
          content?: string;
          tool_calls?: GeminiToolCall[];
        };
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    const message = data.choices?.[0]?.message;
    return {
      content: message?.content ?? "",
      tool_calls: message?.tool_calls,
      model: data.model ?? (body.model as string),
      usage: {
        tokens_in: typeof data.usage?.prompt_tokens === "number" ? data.usage.prompt_tokens : null,
        tokens_out: typeof data.usage?.completion_tokens === "number" ? data.usage.completion_tokens : null,
      },
    };
  }
}
