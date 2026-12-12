import { describe, expect, it } from 'vitest';
import { scriptedAnswer } from './scripted-pane';

// T-48: the page answers exactly as Go's terminal.Scripted.Run does.
describe('scriptedAnswer', () => {
  const s = {
    prompt: 'pinecrest@studio ~ % ',
    lines: [
      {
        line: 'git status',
        output: 'On branch main\nnothing to commit, working tree clean',
      },
    ],
    unknown: 'zsh: command not found: {command}',
  };
  it('answers a transcript line, spaces folded like strings.Fields', () => {
    expect(scriptedAnswer(s, '  git   status ')).toBe('On branch main\nnothing to commit, working tree clean');
  });
  it('names an unknown command and runs nothing', () => {
    expect(scriptedAnswer(s, 'rm -rf ~')).toBe('zsh: command not found: rm');
  });
  it('an empty line answers nothing', () => {
    expect(scriptedAnswer(s, '   ')).toBe('');
  });
});
