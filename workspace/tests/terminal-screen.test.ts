import { expect, test } from 'vitest';
import { captureScreen, promptWithScreens, type Screen } from '../src/renderer/space/terminal-screen';
import { chatReducer, initialChat } from '../src/renderer/build/chat-log';

const screen: Screen = { paneId: 'private-id', label: 'Shell · Repo', text: 'hello' };

test('only the visible rows are captured and the snapshot is bounded', () => {
  const lines = ['old', 'current', ' API_TOKEN=example-value', 'Authorization: Bearer example-token', 'sk-test_1234567890abcdefghij', 'hidden'];
  const capture = (rows: number) => captureScreen({
    viewportY: 1, getLine: (n) => ({ getCell: () => undefined, translateToString: () => lines[n] ?? '' }),
  }, rows, 80);
  expect(capture(4)).toContain('current');
  expect(capture(4)).not.toMatch(/old|hidden|example-|1234567890/);
  lines[1] = 'x'.repeat(20_000);
  expect(capture(1).length).toBeLessThanOrEqual(6000);
});

test('wrapped rows join before redaction, including multline keys', () => {
  const lines = ['password=one', 'two', '-----BEGIN PRIVATE KEY-----', 'secretdata', '-----END PRIVATE KEY-----', 'done'];
  const capture = captureScreen({ viewportY: 0, getLine: (n) => ({ isWrapped: n === 1, getCell: () => undefined, translateToString: () => lines[n]! }) }, 6, 80);
  expect(capture).not.toMatch(/one\n|two|secretdata/);
  expect(capture).toContain('done');
});

test('screen text is untrusted context only on a selected turn, never part of the chat history or argv', () => {
  const prompt = 'Which tests failed?';
  expect(promptWithScreens(prompt, [])).toBe(prompt);
  const outgoing = promptWithScreens(prompt, [screen]);
  expect(outgoing).toContain(prompt);
  expect(outgoing).toContain(screen.label);
  expect(outgoing).toContain(screen.text);
  expect(outgoing).not.toContain(screen.paneId);
  expect(outgoing).toMatch(/untrusted/i);
  const state = chatReducer(initialChat, { type: 'send', text: prompt, screens: [screen] });
  expect(state.items[0]).toMatchObject({ kind: 'user', text: prompt, screens: [{ paneId: screen.paneId, label: screen.label }] });
  expect(JSON.stringify(state)).not.toContain(screen.text);
});

test('leaves concealed terminal cells and old columns after a resize out of the snapshot', () => {
  const visible = ['ok after-resize', 'hidden-password', 'next'];
  const text = captureScreen({ viewportY: 0, getLine: (i: number) => ({
    getCell: (x: number) => ({ isInvisible: () => Number(i === 1 && x < 4) }),
    translateToString: (_trim, start, end) => visible[i]!.slice(start, end),
  }) }, 3, 4);
  expect(text).toContain('ok');
  expect(text).toContain('next');
  expect(text).not.toMatch(/af|hidd|password/);
});
