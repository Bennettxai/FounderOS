import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { createLineSplitter, createStreamParser, parseStreamLine, type ChatEvent } from '../src/shared/stream-json';

describe('createLineSplitter', () => {
  test('returns complete lines and holds the partial tail', () => {
    const s = createLineSplitter();
    expect(s.push('{"a":1}\n{"b"')).toEqual(['{"a":1}']);
    expect(s.push(':2}\n')).toEqual(['{"b":2}']);
    expect(s.flush()).toEqual([]);
  });

  test('handles CRLF and several lines in one chunk', () => {
    const s = createLineSplitter();
    expect(s.push('one\r\ntwo\nthree')).toEqual(['one', 'two']);
    expect(s.flush()).toEqual(['three']);
  });

  test('flush drops a blank tail', () => {
    const s = createLineSplitter();
    s.push('x\n');
    expect(s.flush()).toEqual([]);
  });
});

const line = (o: unknown) => JSON.stringify(o);

describe('parseStreamLine (claude -p --output-format stream-json --verbose)', () => {
  test('init carries the session id', () => {
    expect(
      parseStreamLine(
        line({ type: 'system', subtype: 'init', session_id: 'abc', model: 'claude-x', cwd: '/repo', tools: ['Read'] }),
      ),
    ).toEqual([{ kind: 'init', sessionId: 'abc', model: 'claude-x', cwd: '/repo' }]);
  });

  test('an assistant message yields its text and tool calls, in order', () => {
    const events = parseStreamLine(
      line({
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: 'hmm' },
            { type: 'text', text: 'Reading it now.' },
            { type: 'tool_use', name: 'Read', input: { file_path: '/repo/lib/nav.ts' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'git status\nmore' } },
          ],
        },
      }),
    );
    expect(events).toEqual([
      { kind: 'text', text: 'Reading it now.', messageId: null },
      { kind: 'tool', name: 'Read', detail: '/repo/lib/nav.ts' },
      { kind: 'tool', name: 'Bash', detail: 'git status' },
    ]);
  });

  test('a failed tool result is surfaced (a denied permission, for example)', () => {
    const events = parseStreamLine(
      line({
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', is_error: true, content: 'Claude requested permissions to use Bash, but you have not granted it yet.' },
            { type: 'tool_result', is_error: false, content: 'fine' },
          ],
        },
      }),
    );
    expect(events).toEqual([
      { kind: 'tool-error', text: 'Claude requested permissions to use Bash, but you have not granted it yet.' },
    ]);
  });

  test('tool result content may be a list of text blocks', () => {
    const events = parseStreamLine(
      line({
        type: 'user',
        message: { content: [{ type: 'tool_result', is_error: true, content: [{ type: 'text', text: 'boom' }] }] },
      }),
    );
    expect(events).toEqual([{ kind: 'tool-error', text: 'boom' }]);
  });

  test('the result line closes the turn with cost, time and any denials', () => {
    expect(
      parseStreamLine(
        line({
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: 'Done.',
          session_id: 'abc',
          total_cost_usd: 0.0123,
          duration_ms: 4567,
          num_turns: 2,
          permission_denials: [{ tool_name: 'Bash' }, { tool_name: 'Edit' }],
        }),
      ),
    ).toEqual([
      {
        kind: 'result',
        ok: true,
        text: 'Done.',
        sessionId: 'abc',
        costUsd: 0.0123,
        durationMs: 4567,
        turns: 2,
        denied: ['Bash', 'Edit'],
      },
    ]);
  });

  test('an error result is not ok', () => {
    const [e] = parseStreamLine(line({ type: 'result', subtype: 'error_max_turns', is_error: true }));
    expect(e).toMatchObject({ kind: 'result', ok: false, text: null, costUsd: null, denied: [] });
  });

  test('a non-JSON line is passed through as a notice', () => {
    expect(parseStreamLine('Warning: something')).toEqual([{ kind: 'notice', text: 'Warning: something' }]);
  });

  test('blank lines, unknown types and non-objects yield nothing', () => {
    expect(parseStreamLine('   ')).toEqual([]);
    expect(parseStreamLine(line({ type: 'stream_event', event: {} }))).toEqual([]);
    expect(parseStreamLine('42')).toEqual([]);
    expect(parseStreamLine('null')).toEqual([]);
  });

  test('long tool details are cut short', () => {
    const [e] = parseStreamLine(
      line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'x'.repeat(500) } }] } }),
    );
    expect(e?.kind).toBe('tool');
    if (e?.kind === 'tool') expect(e.detail!.length).toBeLessThanOrEqual(161);
  });
});

/**
 * With --include-partial-messages the CLI also prints `stream_event` lines.
 * The shapes below are what claude 2.1.345 really printed (see the capture in
 * tests/fixtures/chat-stream-partial.jsonl): each line wraps one Messages API
 * stream event and adds `parent_tool_use_id` and `api_message_id`.
 */
describe('partial messages (--include-partial-messages)', () => {
  const streamEvent = (event: unknown, over: Record<string, unknown> = {}) =>
    line({
      type: 'stream_event',
      event,
      session_id: 's1',
      parent_tool_use_id: null,
      uuid: 'u1',
      api_message_id: 'msg_a',
      ...over,
    });
  const delta = (d: unknown, index = 1) => ({ type: 'content_block_delta', index, delta: d });

  test('a text delta says which message and which block it belongs to', () => {
    expect(parseStreamLine(streamEvent(delta({ type: 'text_delta', text: 'll look for' })))).toEqual([
      { kind: 'text-delta', messageId: 'msg_a', index: 1, text: 'll look for' },
    ]);
  });

  test('thinking, signature and tool-input deltas are not text', () => {
    expect(parseStreamLine(streamEvent(delta({ type: 'thinking_delta', thinking: 'hmm', estimated_tokens: 50 }, 0)))).toEqual([]);
    expect(parseStreamLine(streamEvent(delta({ type: 'signature_delta', signature: 'abc' }, 0)))).toEqual([]);
    expect(parseStreamLine(streamEvent(delta({ type: 'input_json_delta', partial_json: '{"command": "ls' }, 2)))).toEqual([]);
  });

  test("a subagent's deltas are ignored", () => {
    expect(
      parseStreamLine(streamEvent(delta({ type: 'text_delta', text: 'inner' }), { parent_tool_use_id: 'toolu_1' })),
    ).toEqual([]);
  });

  test('an empty delta and the other stream events yield nothing', () => {
    expect(parseStreamLine(streamEvent(delta({ type: 'text_delta', text: '' })))).toEqual([]);
    for (const event of [
      { type: 'message_start', message: { id: 'msg_a', role: 'assistant', content: [] } },
      { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
      { type: 'content_block_stop', index: 1 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
      { type: 'message_stop' },
    ]) {
      expect(parseStreamLine(streamEvent(event))).toEqual([]);
    }
  });

  test('a complete text block carries the id of its message', () => {
    expect(
      parseStreamLine(
        line({ type: 'assistant', message: { id: 'msg_a', content: [{ type: 'text', text: 'Hello.' }] }, parent_tool_use_id: null }),
      ),
    ).toEqual([{ kind: 'text', text: 'Hello.', messageId: 'msg_a' }]);
  });

  test('without api_message_id, a delta belongs to the message that last started', () => {
    const parse = createStreamParser();
    const bare = (event: unknown, parent: string | null = null) =>
      line({ type: 'stream_event', event, session_id: 's1', parent_tool_use_id: parent, uuid: 'u1' });
    expect(parse(bare(delta({ type: 'text_delta', text: 'early' })))).toEqual([
      { kind: 'text-delta', messageId: null, index: 1, text: 'early' },
    ]);
    parse(bare({ type: 'message_start', message: { id: 'msg_b' } }));
    parse(bare({ type: 'message_start', message: { id: 'msg_sub' } }, 'toolu_1')); // a subagent's message
    expect(parse(bare(delta({ type: 'text_delta', text: 'later' }, 0)))).toEqual([
      { kind: 'text-delta', messageId: 'msg_b', index: 0, text: 'later' },
    ]);
  });

  describe('the recorded run', () => {
    const fixture = readFileSync(join(__dirname, 'fixtures', 'chat-stream-partial.jsonl'), 'utf8');
    const parse = createStreamParser();
    const events = fixture.split('\n').flatMap((l) => parse(l));

    test('reads as an init, a streamed sentence, a tool call, a streamed answer and a result', () => {
      const shape = events.map((e) => e.kind).join(' ').replace(/(text-delta ?)+/g, 'deltas ');
      expect(shape).toBe('init deltas text tool deltas text result');
    });

    test('the deltas of a block add up to exactly the complete text that follows them', () => {
      const finals = events.filter((e): e is Extract<ChatEvent, { kind: 'text' }> => e.kind === 'text');
      expect(finals).toHaveLength(2);
      for (const final of finals) {
        const streamed = events
          .filter((e): e is Extract<ChatEvent, { kind: 'text-delta' }> => e.kind === 'text-delta' && e.messageId === final.messageId)
          .map((e) => e.text)
          .join('');
        expect(streamed).toBe(final.text);
      }
      expect(finals[1]!.text).toContain('```js');
    });

    test('nothing in it is a stray non-JSON line', () => {
      expect(events.some((e) => e.kind === 'notice')).toBe(false);
    });
  });
});
