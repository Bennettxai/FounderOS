import { describe, expect, test } from 'vitest';
import { buildClaudeArgs } from '../src/main/chat/args';

describe('buildClaudeArgs: the headless chat run', () => {
  test('a new chat is a plain print run with streamed JSON, token by token', () => {
    expect(buildClaudeArgs(null)).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
    ]);
  });

  test('a follow-up resumes the same session', () => {
    const id = '0b7c4a52-5a8e-4f63-9d3e-2f1b6c9a7d10';
    expect(buildClaudeArgs(id)).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--resume',
      id,
    ]);
  });

  test('refuses a session id that is not a UUID', () => {
    expect(() => buildClaudeArgs('--print')).toThrow();
  });

  test('never adds permission or tool flags', () => {
    const args = buildClaudeArgs(null);
    expect(args.filter((a) => a.startsWith('-'))).toEqual([
      '-p',
      '--output-format',
      '--verbose',
      '--include-partial-messages',
    ]);
  });
});
