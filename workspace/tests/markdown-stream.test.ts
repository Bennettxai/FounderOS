import { describe, expect, test } from 'vitest';
import { settleStreamingMarkdown as settle } from '../src/renderer/build/markdown-stream';

const FINAL =
  '## Result\n\nThere is no Glob tool in this session, so I ran one `find` for `*.md` and it matched **one** file.\n\n- `notes.md` is the only match\n- Only the top level was searched\n\n```js\nconst matches = ["notes.md"];\n```';

describe('settleStreamingMarkdown: Markdown that is still being written', () => {
  test('finished Markdown is left alone', () => {
    expect(settle(FINAL)).toBe(FINAL);
    expect(settle('Plain words.')).toBe('Plain words.');
    expect(settle('')).toBe('');
    expect(settle('A **bold** word, `code`, ~~gone~~, *slanted* and a [link](https://example.com).')).toBe(
      'A **bold** word, `code`, ~~gone~~, *slanted* and a [link](https://example.com).',
    );
  });

  describe('code fences', () => {
    test('an open fence is left for the renderer, which shows it as a code block', () => {
      expect(settle('Here:\n\n```js\nconst a = **1')).toBe('Here:\n\n```js\nconst a = **1');
      expect(settle('```')).toBe('```');
      expect(settle('~~~py\nprint(1)')).toBe('~~~py\nprint(1)');
    });

    test('a closing fence that is half written does not show as code', () => {
      expect(settle('```js\nconst a = 1;\n``')).toBe('```js\nconst a = 1;');
      expect(settle('```js\nconst a = 1;\n`')).toBe('```js\nconst a = 1;');
    });

    test('an opening fence that is half written is held back', () => {
      expect(settle('Only the top level was searched\n\n``')).toBe('Only the top level was searched\n');
      expect(settle('Text\n`')).toBe('Text');
    });

    test('text after a closed fence is ordinary Markdown again', () => {
      expect(settle('```\nx\n```\n\nNow **bo')).toBe('```\nx\n```\n\nNow **bo**');
      expect(settle('````md\n```\ninner\n```\nstill **code')).toBe('````md\n```\ninner\n```\nstill **code');
    });
  });

  describe('a last line that is only a marker so far', () => {
    test.each([
      ['matched **one** file.\n\n-', 'matched **one** file.\n'],
      ['Intro\n\n1.', 'Intro\n'],
      ['Intro\n\n1', 'Intro\n'],
      ['Intro\n\n#', 'Intro\n'],
      ['Intro\n\n## ', 'Intro\n'],
      ['Intro\n\n>', 'Intro\n'],
      ['Intro\n\n> -', 'Intro\n'],
      ['- one\n  -', '- one'],
      ['Intro\n\n---', 'Intro\n'],
    ])('%j is held back', (input, expected) => {
      expect(settle(input)).toBe(expected);
    });

    test('a dash under a paragraph never turns it into a heading', () => {
      expect(settle('A plain sentence.\n-')).toBe('A plain sentence.');
      expect(settle('A plain sentence.\n=')).toBe('A plain sentence.');
    });

    test('the line shows as soon as it has words', () => {
      expect(settle('Intro\n\n- one')).toBe('Intro\n\n- one');
      expect(settle('Intro\n\n## R')).toBe('Intro\n\n## R');
      expect(settle('Intro\n\n1. a')).toBe('Intro\n\n1. a');
    });
  });

  describe('inline marks', () => {
    test('unfinished bold is closed, so it reads bold while it grows', () => {
      expect(settle('it matched **on')).toBe('it matched **on**');
      expect(settle('it matched **one*')).toBe('it matched **one**');
      expect(settle('**Note:** more **wor')).toBe('**Note:** more **wor**');
    });

    test('an opener with nothing after it yet is held back', () => {
      expect(settle('it matched **')).toBe('it matched ');
      expect(settle('it matched *')).toBe('it matched ');
      expect(settle('I ran one `')).toBe('I ran one ');
    });

    test('unfinished inline code is closed, and marks inside it are not counted', () => {
      expect(settle('I ran one `fin')).toBe('I ran one `fin`');
      expect(settle('pattern `**/*.m')).toBe('pattern `**/*.m`');
      expect(settle('``a ` b')).toBe('``a ` b``');
    });

    test('a closer goes before trailing spaces, where it still closes', () => {
      expect(settle('some **bold ')).toBe('some **bold** ');
    });

    test('strikethrough and emphasis', () => {
      expect(settle('was ~~wron')).toBe('was ~~wron~~');
      expect(settle('an *importan')).toBe('an *importan*');
      expect(settle('an _importan')).toBe('an _importan_');
      expect(settle('**bold and *both')).toBe('**bold and *both***');
    });

    test('stars and underscores that are not marks are left alone', () => {
      expect(settle('2*3 and 4 * 5')).toBe('2*3 and 4 * 5');
      expect(settle('2 ** 3 is 8')).toBe('2 ** 3 is 8');
      expect(settle('snake_case_name')).toBe('snake_case_name');
      expect(settle('* a bullet')).toBe('* a bullet');
      expect(settle('escaped \\*star')).toBe('escaped \\*star');
    });

    test('a half-written link or image shows its text, not its address', () => {
      expect(settle('see [the docs](https://exam')).toBe('see the docs');
      expect(settle('see [the docs](')).toBe('see the docs');
      expect(settle('a ![chart](https://x.test/c.p')).toBe('a chart');
      expect(settle('see [the docs](https://example.com) and')).toBe('see [the docs](https://example.com) and');
    });

    test('only the line being written is touched', () => {
      expect(settle('first **line\nsecond **li')).toBe('first **line\nsecond **li**');
    });
  });

  describe('tables', () => {
    test('a header row waits for its delimiter row instead of flashing as pipes', () => {
      expect(settle('Sizes:\n\n| Name | Si')).toBe('Sizes:\n');
      expect(settle('Sizes:\n\n| Name | Size |')).toBe('Sizes:\n');
      expect(settle('Sizes:\n\n| Name | Size |\n')).toBe('Sizes:\n');
      expect(settle('Sizes:\n\n| Name | Size |\n|')).toBe('Sizes:\n');
      expect(settle('Sizes:\n\n| Name | Size |\n| --- |')).toBe('Sizes:\n');
    });

    test('the table appears with its delimiter row and then grows row by row', () => {
      const head = 'Sizes:\n\n| Name | Size |\n| --- | --- |';
      expect(settle(head)).toBe(head);
      expect(settle(`${head}\n`)).toBe(`${head}\n`);
      expect(settle(`${head}\n| a.md | 1`)).toBe(`${head}\n| a.md | 1`);
      expect(settle(`${head}\n| a.md | 12 |\n| b.md |`)).toBe(`${head}\n| a.md | 12 |\n| b.md |`);
    });

    test('two lines of pipes that are not a table are shown as written', () => {
      expect(settle('| a |\n| b')).toBe('| a |\n| b');
    });
  });

  test('every prefix of a real answer settles without throwing and without a bare fence marker at the end', () => {
    for (let n = 0; n <= FINAL.length; n++) {
      const out = settle(FINAL.slice(0, n));
      expect(out.length).toBeLessThanOrEqual(n + 6);
      expect(/(^|\n)`{1,2}$/.test(out)).toBe(false);
    }
  });
});
