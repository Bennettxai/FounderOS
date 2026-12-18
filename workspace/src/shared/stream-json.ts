/**
 * Reads `claude -p --output-format stream-json --verbose
 * --include-partial-messages`: one JSON object per line (system init,
 * assistant and user messages, a closing result). Pure, so the main process
 * can split stdout and the tests can feed it lines.
 *
 * Partial messages, as claude 2.1.345 prints them (a scrubbed real run is in
 * tests/fixtures/chat-stream-partial.jsonl): every Messages API stream event
 * arrives wrapped as
 *
 *   {"type":"stream_event","event":{"type":"content_block_delta","index":1,
 *    "delta":{"type":"text_delta","text":"..."}},"parent_tool_use_id":null,
 *    "api_message_id":"msg_...","session_id":"...","uuid":"..."}
 *
 * around message_start (which carries message.id), content_block_start,
 * content_block_stop, message_delta and message_stop. Each content block still
 * gets its complete `assistant` line (one block per line, same message.id),
 * printed after the block's last delta and before its content_block_stop.
 * That line does not say which block index it is, so a complete text is tied
 * to its deltas by message id and order. A CLI that prints no stream_event
 * lines reads exactly as before.
 */

export type ChatEvent =
  | { kind: 'init'; sessionId: string; model: string | null; cwd: string | null }
  /** One complete text block of an assistant message. */
  | { kind: 'text'; text: string; messageId: string | null }
  /** A streamed piece of text block `index` of message `messageId`; its complete `text` follows. */
  | { kind: 'text-delta'; messageId: string | null; index: number; text: string }
  | { kind: 'tool'; name: string; detail: string | null }
  | { kind: 'tool-error'; text: string }
  | {
      kind: 'result';
      ok: boolean;
      text: string | null;
      sessionId: string | null;
      costUsd: number | null;
      durationMs: number | null;
      turns: number | null;
      denied: string[];
    }
  | { kind: 'notice'; text: string }
  | { kind: 'stderr'; text: string }
  | { kind: 'error'; message: string }
  | { kind: 'exit'; code: number | null; signal: string | null; cancelled: boolean };

/** Splits a byte stream into lines, holding a partial last line until it completes. */
export function createLineSplitter(): { push(chunk: string): string[]; flush(): string[] } {
  let tail = '';
  return {
    push(chunk) {
      tail += chunk;
      const parts = tail.split(/\r?\n/);
      tail = parts.pop() ?? '';
      return parts;
    },
    flush() {
      const rest = tail;
      tail = '';
      return rest.trim() ? [rest] : [];
    },
  };
}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function cut(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** A one-line summary of what a tool call touches. */
function toolDetail(name: string, input: unknown): string | null {
  if (!isObject(input)) return null;
  const pick = (k: string) => str(input[k]);
  let raw: string | null;
  switch (name) {
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
      raw = pick('file_path');
      break;
    case 'NotebookEdit':
      raw = pick('notebook_path');
      break;
    case 'Bash':
      raw = pick('command')?.split('\n')[0] ?? null;
      break;
    case 'Grep':
    case 'Glob':
      raw = pick('pattern');
      break;
    case 'WebFetch':
      raw = pick('url');
      break;
    case 'WebSearch':
      raw = pick('query');
      break;
    case 'Task':
    case 'Agent':
      raw = pick('description');
      break;
    default:
      raw = null;
  }
  return raw === null ? null : cut(raw, 160);
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (isObject(b) && b.type === 'text' ? (str(b.text) ?? '') : ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

const blocks = (msg: unknown): Json[] =>
  isObject(msg) && Array.isArray(msg.content) ? msg.content.filter(isObject) : [];

/** Reads one line on its own. A run uses createStreamParser, which remembers the message being streamed. */
export function parseStreamLine(line: string): ChatEvent[] {
  return createStreamParser()(line);
}

/** A parser for the lines of one run, in order. */
export function createStreamParser(): (line: string) => ChatEvent[] {
  // The top-level message being streamed, for a CLI whose stream_event lines
  // carry no api_message_id of their own.
  const stream: StreamState = { messageId: null };
  return (line) => parseLine(line, stream);
}

type StreamState = { messageId: string | null };

function parseStreamEvent(obj: Json, stream: StreamState): ChatEvent[] {
  // A subagent's messages are streamed too, tagged with the tool call that started it.
  if (obj.parent_tool_use_id !== null && obj.parent_tool_use_id !== undefined) return [];
  const event = obj.event;
  if (!isObject(event)) return [];
  if (event.type === 'message_start') {
    stream.messageId = isObject(event.message) ? str(event.message.id) : null;
    return [];
  }
  if (event.type !== 'content_block_delta' || !isObject(event.delta)) return [];
  // thinking_delta, signature_delta and input_json_delta are not shown.
  if (event.delta.type !== 'text_delta') return [];
  const text = str(event.delta.text);
  if (!text) return [];
  return [{ kind: 'text-delta', messageId: str(obj.api_message_id) ?? stream.messageId, index: num(event.index) ?? 0, text }];
}

function parseLine(line: string, stream: StreamState): ChatEvent[] {
  const trimmed = line.trim();
  if (!trimmed) return [];
  let obj: unknown;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    return [{ kind: 'notice', text: trimmed }];
  }
  if (!isObject(obj)) return [];

  switch (obj.type) {
    case 'stream_event':
      return parseStreamEvent(obj, stream);
    case 'system': {
      const sessionId = str(obj.session_id);
      if (obj.subtype !== 'init' || !sessionId) return [];
      return [{ kind: 'init', sessionId, model: str(obj.model), cwd: str(obj.cwd) }];
    }
    case 'assistant': {
      const out: ChatEvent[] = [];
      const messageId = isObject(obj.message) ? str(obj.message.id) : null;
      for (const b of blocks(obj.message)) {
        if (b.type === 'text') {
          const text = str(b.text);
          if (text) out.push({ kind: 'text', text, messageId });
        } else if (b.type === 'tool_use') {
          const name = str(b.name) ?? 'tool';
          out.push({ kind: 'tool', name, detail: toolDetail(name, b.input) });
        }
      }
      return out;
    }
    case 'user': {
      const out: ChatEvent[] = [];
      for (const b of blocks(obj.message)) {
        if (b.type !== 'tool_result' || b.is_error !== true) continue;
        const text = toolResultText(b.content).trim();
        out.push({ kind: 'tool-error', text: cut(text || 'tool call failed', 400) });
      }
      return out;
    }
    case 'result': {
      const denials = Array.isArray(obj.permission_denials) ? obj.permission_denials : [];
      return [
        {
          kind: 'result',
          ok: obj.subtype === 'success' && obj.is_error !== true,
          text: str(obj.result),
          sessionId: str(obj.session_id),
          costUsd: num(obj.total_cost_usd),
          durationMs: num(obj.duration_ms),
          turns: num(obj.num_turns),
          denied: denials.map((d) => (isObject(d) ? str(d.tool_name) : null)).filter((n): n is string => n !== null),
        },
      ];
    }
    default:
      return [];
  }
}
