import { describe, expect, it } from 'vitest';
import type { ChatItem } from '../src/renderer/build/chat-log';
import { lastExchange } from '../src/renderer/space/dock-exchange';

const assistant = (id: number, text: string, streaming = false): ChatItem => ({ kind: 'assistant', id, text, streaming, blocks: [] });

describe('the last exchange shown above the bar', () => {
  it('is empty before anything was said', () => {
    expect(lastExchange([])).toEqual({ user: null, answer: null, working: null, failed: null });
  });

  it('shows the newest message and the answer that followed it', () => {
    const items: ChatItem[] = [
      { kind: 'user', id: 1, text: 'first' },
      assistant(2, 'old answer'),
      { kind: 'user', id: 3, text: 'second' },
      assistant(4, 'new answer'),
    ];
    expect(lastExchange(items)).toMatchObject({ user: 'second', answer: 'new answer' });
  });

  it('never shows an older answer under a message that has none yet', () => {
    const items: ChatItem[] = [{ kind: 'user', id: 1, text: 'first' }, assistant(2, 'old answer'), { kind: 'user', id: 3, text: 'second' }];
    expect(lastExchange(items)).toMatchObject({ user: 'second', answer: null });
  });

  it('joins the text around tool calls and names the tool still running', () => {
    const items: ChatItem[] = [
      { kind: 'user', id: 1, text: 'look' },
      assistant(2, 'Looking.'),
      { kind: 'tool', id: 3, name: 'Glob', detail: '*.md' },
    ];
    expect(lastExchange(items)).toMatchObject({ answer: 'Looking.', working: 'Glob *.md' });
    expect(lastExchange([...items, assistant(4, 'Found two.')])).toMatchObject({ answer: 'Looking.\n\nFound two.', working: null });
  });

  it('reports a run that failed', () => {
    const items: ChatItem[] = [
      { kind: 'user', id: 1, text: 'go' },
      { kind: 'notice', id: 2, tone: 'err', text: 'claude exited with code 1' },
    ];
    expect(lastExchange(items).failed).toBe('claude exited with code 1');
    const done: ChatItem[] = [{ kind: 'user', id: 1, text: 'go' }, { kind: 'result', id: 2, ok: false, summary: 'stopped', denied: [] }];
    expect(lastExchange(done).failed).toBe('stopped');
  });
});

it('shows selected screen links separately from Claude commands and forgets both on a new message', () => {
  const screens = [{ paneId: 'one', label: 'Shell · Repo' }];
  const items: ChatItem[] = [
    { kind: 'user', id: 1, text: 'check', screens },
    { kind: 'tool', id: 2, name: 'Bash', detail: 'git status' },
    assistant(3, 'Ready'),
  ];
  expect(lastExchange(items)).toMatchObject({ screens, commands: ['git status'], working: null });
  expect(lastExchange([...items, { kind: 'user', id: 4, text: 'more' }]).screens).toBeUndefined();
  expect(lastExchange([...items, { kind: 'user', id: 4, text: 'more' }]).commands).toBeUndefined();
});
