/**
 * An assistant message as Markdown (react-markdown + GFM): headings, bold and
 * italic, inline code, fenced code blocks in a box with a COPY button, lists,
 * blockquotes, tables, rules, links.
 *
 * What it will not do, whatever the text says:
 * - raw HTML is shown as the text it is (no rehype-raw; nothing is injected);
 * - a link is a link only for http, https and mailto (isSafeExternalUrl), and
 *   a click hands it to `onOpenLink` (the default browser) instead of
 *   navigating the window; any other target renders as its plain text;
 * - an image is never loaded: a web address becomes a link showing the alt
 *   text, anything else just the alt text.
 *
 * While the text is still streaming, half-written Markdown is settled first
 * (markdown-stream.ts) and a caret can be drawn after the last character.
 * Takes its side effects as props, so it renders in plain Node tests.
 */
import { memo, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { isSafeExternalUrl } from '../../shared/urls';
import { settleStreamingMarkdown } from './markdown-stream';

export type MarkdownProps = {
  text: string;
  /** The text is still being written: settle half-finished marks. */
  streaming?: boolean;
  /** Draw the caret after the last character. */
  caret?: boolean;
  /** Open a web or mail link outside the app. Only ever called with a safe URL. */
  onOpenLink(url: string): void;
  /** Put a code block on the clipboard. */
  onCopy(text: string): void | Promise<void>;
};

/** The part of a hast node this file reads or writes. */
export type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

// ---------------------------------------------------------------- links, images

export function MarkdownLink({
  href,
  children,
  onOpenLink,
}: {
  href: string | undefined;
  children?: ReactNode;
  onOpenLink(url: string): void;
}): ReactElement {
  if (!href || !isSafeExternalUrl(href)) return <>{children}</>;
  return (
    <a
      href={href}
      title={href}
      onClick={(e) => {
        e.preventDefault();
        onOpenLink(href);
      }}
    >
      {children}
    </a>
  );
}

function isWebUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** Never an <img>: the page loads nothing from an address a message names. */
export function MarkdownImage({
  src,
  alt,
  onOpenLink,
}: {
  src: string | undefined;
  alt?: string | undefined;
  onOpenLink(url: string): void;
}): ReactElement {
  const label = alt?.trim() ?? '';
  if (src && isWebUrl(src)) {
    return (
      <MarkdownLink href={src} onOpenLink={onOpenLink}>
        {label || src}
      </MarkdownLink>
    );
  }
  return <>{label}</>;
}

// ---------------------------------------------------------------- code blocks

function textOf(node: HastNode): string {
  if (node.type === 'text') return node.value ?? '';
  return (node.children ?? []).map(textOf).join('');
}

/** The language and the exact text of a fenced code block, from its <pre> node. */
export function codeBlockInfo(pre: HastNode | undefined): { lang: string | null; text: string } {
  const code = pre?.children?.find((c) => c.type === 'element' && c.tagName === 'code');
  if (!code) return { lang: null, text: '' };
  const classes = code.properties?.className;
  const names = Array.isArray(classes) ? classes.map(String) : typeof classes === 'string' ? classes.split(/\s+/) : [];
  const lang = names.find((c) => c.startsWith('language-'))?.slice('language-'.length) || null;
  return { lang, text: textOf(code).replace(/\n$/, '') };
}

function CopyButton({ text, onCopy }: { text: string; onCopy(text: string): void | Promise<void> }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  function copy() {
    const settle = (next: 'copied' | 'failed') => {
      setState(next);
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(() => setState('idle'), 1600);
    };
    Promise.resolve()
      .then(() => onCopy(text))
      .then(
        () => settle('copied'),
        () => settle('failed'),
      );
  }

  return (
    <button type="button" className="md-copy" data-state={state} onClick={copy}>
      {state === 'copied' ? 'Copied' : state === 'failed' ? 'Failed' : 'Copy'}
    </button>
  );
}

function CodeBlock({
  node,
  children,
  onCopy,
}: {
  node: HastNode | undefined;
  children?: ReactNode;
  onCopy(text: string): void | Promise<void>;
}) {
  const { lang, text } = codeBlockInfo(node);
  return (
    <div className="md-code">
      <div className="md-code-bar">
        <span className="md-code-lang">{lang ?? 'code'}</span>
        <CopyButton text={text} onCopy={onCopy} />
      </div>
      <pre>{children}</pre>
    </div>
  );
}

// ---------------------------------------------------------------- the caret

// Elements the text continues inside of; anything else (strong, a, inline
// code...) is part of a line, and the caret goes after it.
const CONTAINERS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'table', 'thead', 'tbody', 'tr', 'td', 'th']);

const isBlank = (n: HastNode) => n.type === 'text' && (n.value ?? '').trim() === '';

/** Puts the caret after the last character of the tree: inside the last paragraph, list item, cell or code block. */
function placeCaret(parent: HastNode): void {
  const kids = (parent.children ??= []);
  let i = kids.length - 1;
  while (i >= 0 && isBlank(kids[i]!)) i -= 1;
  const last = kids[i];
  if (last?.type === 'element' && last.tagName) {
    if (CONTAINERS.has(last.tagName) || (parent.tagName === 'pre' && last.tagName === 'code')) {
      placeCaret(last);
      return;
    }
  }
  // A code block's text ends with a newline; the caret belongs on the last line, not below it.
  if (parent.tagName === 'code' && last?.type === 'text') last.value = (last.value ?? '').replace(/\n$/, '');
  kids.splice(i + 1, 0, {
    type: 'element',
    tagName: 'span',
    properties: { className: ['caret'], ariaHidden: 'true' },
    children: [],
  });
}

/** A rehype plugin: see placeCaret. */
function rehypeCaret() {
  return (tree: HastNode) => placeCaret(tree);
}

// ---------------------------------------------------------------- component

const REMARK_PLUGINS = [remarkGfm];
const CARET_PLUGINS = [rehypeCaret];

export const Markdown = memo(function Markdown({ text, streaming = false, caret = false, onOpenLink, onCopy }: MarkdownProps) {
  // Stable across renders, so a code block (and its COPY state) is not remounted by every token.
  const components = useMemo<Components>(
    () => ({
      a: ({ href, children }) => (
        <MarkdownLink href={href} onOpenLink={onOpenLink}>
          {children}
        </MarkdownLink>
      ),
      img: ({ src, alt }) => <MarkdownImage src={typeof src === 'string' ? src : undefined} alt={alt} onOpenLink={onOpenLink} />,
      pre: ({ node, children }) => (
        <CodeBlock node={node} onCopy={onCopy}>
          {children}
        </CodeBlock>
      ),
      table: ({ children }) => (
        <div className="md-table">
          <table>{children}</table>
        </div>
      ),
    }),
    [onOpenLink, onCopy],
  );

  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={caret ? CARET_PLUGINS : undefined} components={components}>
        {streaming ? settleStreamingMarkdown(text) : text}
      </ReactMarkdown>
    </div>
  );
});
