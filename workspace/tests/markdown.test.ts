import { createElement, type MouseEvent, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import { codeBlockInfo, Markdown, MarkdownImage, MarkdownLink, type MarkdownProps } from '../src/renderer/build/Markdown';

const html = (text: string, props: Partial<MarkdownProps> = {}) =>
  renderToStaticMarkup(createElement(Markdown, { text, onOpenLink: () => undefined, onCopy: () => undefined, ...props }));

const CARET = '<span class="caret" aria-hidden="true"></span>';

describe('Markdown: what an answer may contain', () => {
  test('headings, bold, italic, strikethrough and inline code', () => {
    const out = html('# One\n\n## Two\n\n### Three\n\nSome **bold**, *slanted*, ~~gone~~ and `code`.');
    expect(out).toContain('<h1>One</h1>');
    expect(out).toContain('<h2>Two</h2>');
    expect(out).toContain('<h3>Three</h3>');
    expect(out).toContain('<strong>bold</strong>');
    expect(out).toContain('<em>slanted</em>');
    expect(out).toContain('<del>gone</del>');
    expect(out).toContain('<code>code</code>');
  });

  test('a fenced code block is a box with its language, a COPY button and the code as text', () => {
    const out = html('```js\nconst a = "<b>" && 1;\n```');
    expect(out).toContain('class="md-code"');
    expect(out).toMatch(/<span class="md-code-lang">js<\/span>/);
    expect(out).toMatch(/<button type="button" class="md-copy"[^>]*>Copy<\/button>/);
    expect(out).toMatch(/<pre><code class="language-js">const a = &quot;&lt;b&gt;&quot; &amp;&amp; 1;\n<\/code><\/pre>/);
  });

  test('a code block without a language still gets its box', () => {
    const out = html('```\nplain\n```');
    expect(out).toMatch(/<span class="md-code-lang">code<\/span>/);
    expect(out).toContain('<pre><code>plain\n</code></pre>');
  });

  test('bullet and numbered lists, nested', () => {
    const out = html('- one\n  - inner\n    1. deep\n- two\n\n1. first\n2. second');
    expect(out).toMatch(/<ul>\s*<li>one\s*<ul>\s*<li>inner\s*<ol>\s*<li>deep<\/li>\s*<\/ol>\s*<\/li>\s*<\/ul>\s*<\/li>\s*<li>two<\/li>\s*<\/ul>/);
    expect(out).toMatch(/<ol>\s*<li>first<\/li>\s*<li>second<\/li>\s*<\/ol>/);
  });

  test('blockquotes, rules, tables and task lists', () => {
    const out = html('> quoted\n\n---\n\n| Name | Size |\n| --- | ---: |\n| a.md | 12 |\n\n- [x] done\n- [ ] todo');
    expect(out).toMatch(/<blockquote>\s*<p>quoted<\/p>\s*<\/blockquote>/);
    expect(out).toContain('<hr/>');
    expect(out).toContain('<div class="md-table"><table>');
    expect(out).toContain('<th>Name</th>');
    expect(out).toMatch(/<td style="text-align:right">12<\/td>/);
    expect(out).toMatch(/<input type="checkbox" disabled="" checked=""\/>/);
  });

  describe('links', () => {
    test('web and mail links are links', () => {
      const out = html('[site](https://example.com/a?b=1), [plain](http://example.com), [mail](mailto:a@example.com), https://auto.example.com');
      expect(out).toContain('<a href="https://example.com/a?b=1" title="https://example.com/a?b=1">site</a>');
      expect(out).toContain('<a href="http://example.com" title="http://example.com">plain</a>');
      expect(out).toContain('<a href="mailto:a@example.com" title="mailto:a@example.com">mail</a>');
      expect(out).toContain('<a href="https://auto.example.com" title="https://auto.example.com">https://auto.example.com</a>');
    });

    test.each([
      ['javascript:alert(1)'],
      ['file:///etc/passwd'],
      ['vbscript:x'],
      ['data:text/html,hi'],
      ['docs/desktop-app.md'],
      ['/etc/passwd'],
      ['#section'],
      ['//evil.example/x'],
      ['founderos://open'],
      ['irc://chat.example/room'],
    ])('anything else is plain text: %s', (href) => {
      const out = html(`before [label](<${href}>) after`);
      expect(out).not.toContain('<a');
      expect(out).not.toContain('href');
      expect(out).toContain('before label after');
    });

    test('a click opens the link in the browser, never in the window', () => {
      const onOpenLink = vi.fn();
      const el = MarkdownLink({ href: 'https://example.com/x', onOpenLink, children: 'x' }) as ReactElement<{
        href: string;
        onClick(e: Pick<MouseEvent, 'preventDefault'>): void;
      }>;
      expect(el.type).toBe('a');
      const preventDefault = vi.fn();
      el.props.onClick({ preventDefault });
      expect(preventDefault).toHaveBeenCalledOnce();
      expect(onOpenLink).toHaveBeenCalledExactlyOnceWith('https://example.com/x');
    });

    test('an unsafe link has no click handler at all', () => {
      const onOpenLink = vi.fn();
      const el = MarkdownLink({ href: 'javascript:alert(1)', onOpenLink, children: 'x' }) as ReactElement<Record<string, unknown>>;
      expect(el.type).not.toBe('a');
      expect(el.props.onClick).toBeUndefined();
      expect(MarkdownLink({ href: undefined, onOpenLink, children: 'x' })).not.toHaveProperty('type', 'a');
    });
  });

  describe('images', () => {
    test('a remote image is never loaded: it shows as a link with its alt text', () => {
      const out = html('![a chart](https://example.com/chart.png)');
      expect(out).not.toContain('<img');
      expect(out).toContain('<a href="https://example.com/chart.png" title="https://example.com/chart.png">a chart</a>');
    });

    test('with no alt text the link shows its address', () => {
      const out = html('![](https://example.com/chart.png)');
      expect(out).not.toContain('<img');
      expect(out).toContain('>https://example.com/chart.png</a>');
    });

    test('an image that is not a web address is only its alt text', () => {
      for (const src of ['data:image/png;base64,AAAA', 'file:///tmp/x.png', './local.png']) {
        const out = html(`![local picture](${src})`);
        expect(out).not.toContain('<img');
        expect(out).not.toContain('<a');
        expect(out).toContain('local picture');
      }
    });

    test('the image component never returns an img element', () => {
      for (const src of ['https://example.com/a.png', 'data:image/png;base64,AAAA', undefined]) {
        const el = MarkdownImage({ src, alt: 'x', onOpenLink: () => undefined });
        expect(el).not.toHaveProperty('type', 'img');
      }
    });
  });

  test('raw HTML is shown as text, never as elements', () => {
    const out = html('<script>alert(1)</script>\n\nHello <b>bold</b> <img src=x onerror=alert(1)>\n\n<iframe src="https://example.com"></iframe>');
    expect(out).not.toMatch(/<(script|img|iframe|b)[\s>]/);
    expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(out).toContain('&lt;b&gt;bold&lt;/b&gt;');
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  test('codeBlockInfo reads the language and the exact code out of the tree', () => {
    const pre = {
      type: 'element',
      tagName: 'pre',
      children: [
        {
          type: 'element',
          tagName: 'code',
          properties: { className: ['language-ts'] },
          children: [
            { type: 'text', value: 'const a = 1;\nconst b = 2;\n' },
            { type: 'element', tagName: 'span', properties: { className: ['caret'] }, children: [] },
          ],
        },
      ],
    };
    expect(codeBlockInfo(pre)).toEqual({ lang: 'ts', text: 'const a = 1;\nconst b = 2;' });
    expect(codeBlockInfo({ type: 'element', tagName: 'pre', children: [] })).toEqual({ lang: null, text: '' });
    expect(codeBlockInfo(undefined)).toEqual({ lang: null, text: '' });
  });
});

describe('Markdown: while the answer is still streaming', () => {
  test('an unclosed code fence is already a code block, with no backticks showing', () => {
    const out = html('Here:\n\n```js\nconst a = 1;\ncons', { streaming: true });
    expect(out).toContain('<pre><code class="language-js">const a = 1;\ncons\n</code></pre>');
    expect(out).not.toContain('`');
  });

  test('half-written marks do not show raw', () => {
    const out = html('It matched **on', { streaming: true });
    expect(out).toContain('<p>It matched <strong>on</strong></p>');
    expect(html('It matched **on')).toContain('**on');
  });

  test('a finished text is rendered as written', () => {
    expect(html('Ends with a dash\n\n-')).toMatch(/<ul>\s*<li><\/li>\s*<\/ul>/);
    expect(html('Ends with a dash\n\n-', { streaming: true })).not.toContain('<ul>');
  });

  describe('the caret', () => {
    test('sits right after the last word of a paragraph', () => {
      expect(html('Hello **wor', { streaming: true, caret: true })).toBe(
        `<div class="md"><p>Hello <strong>wor</strong>${CARET}</p></div>`,
      );
    });

    test('follows the text into the last list item, however deep', () => {
      const out = html('- one\n- two\n  - deep', { streaming: true, caret: true });
      expect(out).toContain(`<li>deep${CARET}</li>`);
      expect(out.match(/class="caret"/g)).toHaveLength(1);
    });

    test('sits on the last line of an open code block, not on a line of its own', () => {
      const out = html('```js\nconst a', { streaming: true, caret: true });
      expect(out).toContain(`<code class="language-js">const a${CARET}</code>`);
    });

    test('follows the text into headings, quotes and table cells', () => {
      expect(html('## Resu', { caret: true })).toContain(`<h2>Resu${CARET}</h2>`);
      expect(html('> quot', { caret: true })).toContain(`<p>quot${CARET}</p>`);
      expect(html('| a | b |\n| - | - |\n| 1 | 2', { streaming: true, caret: true })).toContain(`<td>2${CARET}</td>`);
    });

    test('stands alone when there is no text yet, and is absent when not asked for', () => {
      expect(html('', { streaming: true, caret: true })).toBe(`<div class="md">${CARET}</div>`);
      expect(html('**', { streaming: true, caret: true })).toBe(`<div class="md">${CARET}</div>`);
      expect(html('Hello')).not.toContain('caret');
    });

    test('a copied code block never includes it', () => {
      const out = html('```\nx', { streaming: true, caret: true });
      expect(out).toContain(`<code>x${CARET}</code>`);
    });
  });

  test('no prefix of an answer throws or leaves a fence showing', () => {
    const answers = [
      '## Result\n\nThere is no Glob tool in this session, so I ran one `find` for `*.md` and it matched **one** file.\n\n- `notes.md` is the only match\n- Only the top level was searched\n\n```js\nconst matches = ["notes.md"];\n```',
      '# T\n\n1. a\n   - b\n   - c\n2. [link](https://example.com) and ![img](https://example.com/i.png)\n\n> quote **bold**\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n---\n\n~~~py\nprint("x")\n~~~\n\n<details>raw</details>\n\n- [ ] task',
    ];
    for (const answer of answers) {
      for (let n = 0; n <= answer.length; n++) {
        const out = html(answer.slice(0, n), { streaming: true, caret: true });
        expect(out.match(/class="caret"/g), `caret count at ${n}`).toHaveLength(1);
        expect(out, `fence at ${n}`).not.toMatch(/```|~~~/);
        expect(out).not.toContain('<img');
      }
    }
  });
});
