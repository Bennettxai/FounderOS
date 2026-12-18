import { describe, expect, test } from 'vitest';
import { chatFollowProblems, chatSmokeProblems, type ChatFollowReport, type ChatSmokeReport } from '../src/main/smoke-chat';

const good: ChatSmokeReport = {
  sawWorking: true,
  sawCaret: true,
  lengths: [0, 2, 28, 33, 50, 120, 229],
  running: false,
  caretLeft: false,
  userText: 'Look for *.md files',
  messages: 2,
  toolLines: 1,
  listItems: 2,
  codeBlocks: 1,
  copyButtons: 1,
  headings: 1,
  rawMarks: false,
  rawWhileStreaming: null,
  errors: [],
  result: 'Done · 2 turns · 6.9 s · $0.6695',
  answer: 'Result There is no Glob tool…',
};

describe('chatSmokeProblems: what the smoke run requires of the chat', () => {
  test('a streamed, Markdown-rendered answer has no problems', () => {
    expect(chatSmokeProblems(good)).toEqual([]);
  });

  test('an answer that arrived in one piece did not stream', () => {
    expect(chatSmokeProblems({ ...good, lengths: [0, 229] }).join(' ')).toMatch(/stream/);
    expect(chatSmokeProblems({ ...good, sawCaret: false }).join(' ')).toMatch(/caret/);
    expect(chatSmokeProblems({ ...good, sawWorking: false }).join(' ')).toMatch(/working/);
  });

  test('the Markdown must be rendered: a list item and a code block in the DOM, no raw marks', () => {
    expect(chatSmokeProblems({ ...good, listItems: 0 }).join(' ')).toMatch(/list item/);
    expect(chatSmokeProblems({ ...good, codeBlocks: 0 }).join(' ')).toMatch(/code block/);
    expect(chatSmokeProblems({ ...good, copyButtons: 0 }).join(' ')).toMatch(/COPY/);
    expect(chatSmokeProblems({ ...good, rawMarks: true }).join(' ')).toMatch(/raw/);
  });

  test('raw marks must not show at any moment while the answer streams either', () => {
    const problems = chatSmokeProblems({ ...good, rawWhileStreaming: 'it matched **on' });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/while streaming.*\*\*on/);
  });

  test('the run must have finished cleanly', () => {
    expect(chatSmokeProblems({ ...good, running: true }).join(' ')).toMatch(/still running/);
    expect(chatSmokeProblems({ ...good, caretLeft: true }).join(' ')).toMatch(/caret/);
    expect(chatSmokeProblems({ ...good, result: null }).join(' ')).toMatch(/result/);
    expect(chatSmokeProblems({ ...good, errors: ['Could not start claude: ENOENT'] }).join(' ')).toMatch(/ENOENT/);
    expect(chatSmokeProblems({ ...good, userText: null }).join(' ')).toMatch(/message/);
    expect(chatSmokeProblems({ ...good, toolLines: 0 }).join(' ')).toMatch(/tool/);
  });

  test('every problem is reported, not just the first', () => {
    expect(chatSmokeProblems({ ...good, listItems: 0, codeBlocks: 0, sawCaret: false })).toHaveLength(3);
  });
});

describe('chatFollowProblems: the log follows new text only while the reader is at the bottom', () => {
  const held: ChatFollowReport = {
    followedAtBottom: true,
    latestShown: true,
    grewBy: 180,
    topAfterRun: 0,
    atEndAfterLatest: true,
    latestGone: true,
    collapsed: [],
  };

  test('followed at the bottom, held still when scrolled up, LATEST went back: no problems', () => {
    expect(chatFollowProblems(held)).toEqual([]);
  });

  test('a log that does not follow at the bottom', () => {
    expect(chatFollowProblems({ ...held, followedAtBottom: false }).join(' ')).toMatch(/did not follow/);
  });

  test('a log that moves under a reader who scrolled up', () => {
    expect(chatFollowProblems({ ...held, topAfterRun: 240 }).join(' ')).toMatch(/moved/);
    expect(chatFollowProblems({ ...held, latestShown: false }).join(' ')).toMatch(/LATEST/);
  });

  test('a check in which no text arrived after scrolling up proves nothing', () => {
    expect(chatFollowProblems({ ...held, grewBy: 0 }).join(' ')).toMatch(/no text arrived/);
  });

  test('a line squashed flat once the log is taller than its box', () => {
    const problems = chatFollowProblems({ ...held, collapsed: ['msg-tool: -> Bash find .'] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/no height.*msg-tool/);
  });

  test('LATEST must return to the end and then go away', () => {
    expect(chatFollowProblems({ ...held, atEndAfterLatest: false }).join(' ')).toMatch(/did not return/);
    expect(chatFollowProblems({ ...held, latestGone: false }).join(' ')).toMatch(/stayed/);
  });
});
