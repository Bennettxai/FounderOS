import { describe, expect, test } from 'vitest';
import { hasOutputLine, parseSmokeDir, stripAnsi, summarizeSmoke, type SmokeStep } from '../src/main/smoke-util';

describe('parseSmokeDir', () => {
  test('reads --smoke=<dir>, relative to the working directory', () => {
    expect(parseSmokeDir(['/x/Electron', '.', '--smoke=smoke-out'], '/repo/desktop')).toBe('/repo/desktop/smoke-out');
    expect(parseSmokeDir(['/x/Electron', '--smoke=/tmp/s'], '/repo/desktop')).toBe('/tmp/s');
  });

  test('a bare --smoke uses smoke-out', () => {
    expect(parseSmokeDir(['/x/Electron', '.', '--smoke'], '/repo/desktop')).toBe('/repo/desktop/smoke-out');
  });

  test('no flag, no smoke', () => {
    expect(parseSmokeDir(['/x/Electron', '.'], '/repo/desktop')).toBeNull();
    expect(parseSmokeDir(['/x/Electron', '--smoke='], '/repo/desktop')).toBeNull();
  });
});

describe('terminal output checks', () => {
  test('stripAnsi removes colours, cursor moves, OSC titles and bracketed paste', () => {
    expect(stripAnsi('\x1b[1;32mok\x1b[0m \x1b]0;title\x07done \x1b[?2004h\x1b[2K')).toBe('ok done ');
  });

  test('hasOutputLine finds the echoed output, not the typed command', () => {
    const typedOnly = '\x1b[?2004h➜  ~ echo smoke-ok\x1b[?2004l\r\r\n';
    expect(hasOutputLine(typedOnly, 'smoke-ok')).toBe(false);
    expect(hasOutputLine(`${typedOnly}smoke-ok\r\n➜  ~ `, 'smoke-ok')).toBe(true);
  });
});

describe('summarizeSmoke', () => {
  const step = (name: SmokeStep['name'], ok: boolean): SmokeStep => ({
    name,
    ok,
    ms: 10,
    detail: '',
    png: ok ? `/s/${name}.png` : null,
    error: ok ? null : 'boom',
  });
  const meta = { startedAt: 1000, finishedAt: 4000, baseUrl: 'https://mini.test', versions: { electron: '45' } };

  test('ok only when all three tabs passed', () => {
    const s = summarizeSmoke([step('build', true), step('terminal', true), step('apps', true)], meta);
    expect(s.ok).toBe(true);
    expect(s.durationMs).toBe(3000);
    expect(s.startedAt).toBe(new Date(1000).toISOString());
  });

  test('one failure fails the run', () => {
    expect(summarizeSmoke([step('build', true), step('terminal', false), step('apps', true)], meta).ok).toBe(false);
  });

  test('a missing step fails the run', () => {
    expect(summarizeSmoke([step('build', true), step('terminal', true)], meta).ok).toBe(false);
  });
});
