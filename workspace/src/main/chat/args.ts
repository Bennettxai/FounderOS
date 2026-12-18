import { SESSION_UUID_RE } from '../../shared/ids';

/**
 * argv for one headless chat turn: `claude -p --output-format stream-json
 * --verbose --include-partial-messages [--resume <id>]`. The
 * partial-messages flag makes the answer arrive token by token (stream_event
 * lines, read in src/shared/stream-json.ts). No permission flags: a tool that
 * needs approval is denied and the result line says so.
 *
 * The runner pipes the prompt to stdin to keep terminal contents out of process listings.
 */
export function buildClaudeArgs(sessionId: string | null): string[] {
  if (sessionId !== null && !SESSION_UUID_RE.test(sessionId)) {
    throw new Error('a resumed session id must be a UUID');
  }
  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    ...(sessionId !== null ? ['--resume', sessionId] : []),
  ];
}
