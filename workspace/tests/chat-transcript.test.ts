import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { ChatTranscript } from '../src/renderer/build/ChatTranscript';
import { chatReducer, initialChat, runIndicator, type ChatAction, type ChatState } from '../src/renderer/build/chat-log';
import type { ChatEvent } from '../src/shared/stream-json';

const ev = (event: ChatEvent): ChatAction => ({ type: 'event', runId: 'run-1', event });
const delta = (text: string, messageId = 'msg_a', index = 0) => ev({ kind: 'text-delta', messageId, index, text });
const state = (actions: ChatAction[], user = 'hello'): ChatState =>
  [{ type: 'send', text: user } as ChatAction, { type: 'started', runId: 'run-1' } as ChatAction, ...actions].reduce(chatReducer, initialChat);

const html = (s: ChatState) =>
  renderToStaticMarkup(
    createElement(ChatTranscript, {
      items: s.items,
      indicator: runIndicator(s),
      onOpenLink: () => undefined,
      onCopy: () => undefined,
    }),
  );
const carets = (out: string) => out.match(/class="caret"/g)?.length ?? 0;

describe('ChatTranscript', () => {
  test('what the user typed stays plain text', () => {
    const out = html(state([], '**not bold** <b>x</b> [link](https://example.com)\n- not a list'));
    expect(out).toContain('**not bold** &lt;b&gt;x&lt;/b&gt; [link](https://example.com)\n- not a list');
    expect(out).not.toMatch(/<(strong|a|li|b)[\s>]/);
  });

  test("Claude's text is Markdown", () => {
    const out = html(
      state([
        ev({ kind: 'text', text: '**bold**\n\n- item\n\n```js\nx\n```', messageId: 'msg_a' }),
        ev({ kind: 'exit', code: 0, signal: null, cancelled: false }),
      ]),
    );
    expect(out).toContain('<strong>bold</strong>');
    expect(out).toContain('<li>item</li>');
    expect(out).toContain('<pre><code class="language-js">x\n</code></pre>');
  });

  test('before any text or tool line it says Claude is working', () => {
    const out = html(state([]));
    expect(out).toContain('Claude is working…');
    expect(carets(out)).toBe(0);
  });

  test('once text streams, a caret at the end of the text replaces that line', () => {
    const out = html(state([delta('Loo'), delta('king **in')]));
    expect(out).not.toContain('Claude is working');
    expect(out).toContain('<p>Looking <strong>in</strong><span class="caret" aria-hidden="true"></span></p>');
    expect(carets(out)).toBe(1);
    expect(out).toContain('data-streaming="true"');
  });

  test('after a tool line the caret waits on a line of its own', () => {
    const out = html(state([delta('Looking.'), ev({ kind: 'text', text: 'Looking.', messageId: 'msg_a' }), ev({ kind: 'tool', name: 'Bash', detail: 'ls' })]));
    expect(out).toContain('<div class="chat-caret-line"><span class="caret" aria-hidden="true"></span></div>');
    expect(carets(out)).toBe(1);
    expect(out).not.toContain('data-streaming');
  });

  test('only the newest text carries the caret', () => {
    const out = html(
      state([
        ev({ kind: 'text', text: 'First.', messageId: 'msg_a' }),
        ev({ kind: 'tool', name: 'Read', detail: 'a.ts' }),
        delta('Second', 'msg_b'),
      ]),
    );
    expect(carets(out)).toBe(1);
    expect(out).toContain('<p>First.</p>');
    expect(out).toContain('<p>Second<span class="caret" aria-hidden="true"></span></p>');
  });

  test('a finished run shows neither', () => {
    const out = html(state([delta('Done.'), ev({ kind: 'exit', code: 0, signal: null, cancelled: false })]));
    expect(out).not.toContain('Claude is working');
    expect(carets(out)).toBe(0);
    expect(out).toContain('<p>Done.</p>');
  });

  test('tool lines, refusals and the result line read as before', () => {
    const out = html(
      state([
        ev({ kind: 'tool', name: 'Bash', detail: 'git status' }),
        ev({ kind: 'tool-error', text: 'not allowed' }),
        ev({ kind: 'result', ok: true, text: 'ok', sessionId: null, costUsd: 0.01, durationMs: 1200, turns: 1, denied: ['Bash'] }),
        ev({ kind: 'exit', code: 0, signal: null, cancelled: false }),
      ]),
    );
    expect(out).toContain('<b>Bash</b> git status');
    expect(out).toContain('✕ not allowed');
    expect(out).toContain('Done · 1 turn · 1.2 s · $0.0100');
    expect(out).toContain('Refused, needs your approval: Bash.');
  });
});
