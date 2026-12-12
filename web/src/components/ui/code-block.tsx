'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Check, Copy, WrapText, X } from 'lucide-react';
import { cn } from '@/lib/utils';

export type CodeBlockProps = {
  code: string;
  language?: string;
  filename?: string;
  lineNumbers?: boolean;
  wrap?: boolean;
  /**
   * Bring your own highlighter: return highlighted nodes for the code. With
   * `lineNumbers` it is called once per line, so each line keeps its number.
   */
  highlight?: (code: string, language?: string) => React.ReactNode;
  className?: string;
  maxHeight?: number;
};

/** Code on a well surface in Geist Mono, with copy and wrap (SPEC §14.4). No highlighter dependency. */
function CodeBlock({ code, language, filename, lineNumbers, wrap: wrapDefault = false, highlight, className, maxHeight = 360 }: CodeBlockProps) {
  // the copy result is shown only once the clipboard has answered
  const [copy, setCopy] = React.useState<'idle' | 'copied' | 'failed'>('idle');
  const [wrap, setWrap] = React.useState(wrapDefault);
  const reset = React.useRef<number | undefined>(undefined);
  React.useEffect(() => () => window.clearTimeout(reset.current), []);
  const show = (result: 'copied' | 'failed') => {
    setCopy(result);
    window.clearTimeout(reset.current);
    reset.current = window.setTimeout(() => setCopy('idle'), 1400);
  };
  const lines = code.replace(/\n$/, '').split('\n');
  const btn = 'inline-flex size-6 items-center justify-center rounded-pill text-g-muted outline-none hover:text-g-ink focus-visible:glass-focus [&_svg]:size-3.5';
  return (
    <div data-slot="code-block" className={cn('glass-well overflow-hidden rounded-well bg-[var(--gl-layer-well)]/40', className)}>
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 shadow-[inset_0_-1px_0_var(--g-line)]">
        <span className="truncate font-mono text-faint text-g-muted">{filename ?? language ?? 'code'}</span>
        <span className="flex items-center gap-0.5">
          <button type="button" aria-label={wrap ? 'Don’t wrap lines' : 'Wrap lines'} aria-pressed={wrap} onClick={() => setWrap((w) => !w)} className={cn(btn, wrap && 'text-g-ink')}>
            <WrapText />
          </button>
          <button
            type="button"
            aria-label={copy === 'copied' ? 'Copied' : copy === 'failed' ? 'Copy failed' : 'Copy code'}
            onClick={() => {
              if (!navigator.clipboard?.writeText) return show('failed');
              navigator.clipboard.writeText(code).then(
                () => show('copied'),
                () => show('failed'),
              );
            }}
            className={btn}
          >
            {copy === 'copied' ? <Check className="text-g-ok" /> : copy === 'failed' ? <X className="text-g-err" /> : <Copy />}
          </button>
          <span role="status" className="sr-only">
            {copy === 'copied' ? 'Copied' : copy === 'failed' ? 'Copy failed' : ''}
          </span>
        </span>
      </div>
      <pre className={cn('m-0 overflow-auto p-3 font-mono text-[12.5px] leading-[1.6] text-g-ink', wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre')} style={{ maxHeight }} tabIndex={0}>
        {lineNumbers ? (
          <code className="grid grid-cols-[auto_1fr] gap-x-4">
            {lines.map((l, i) => (
              <React.Fragment key={i}>
                <span aria-hidden className="select-none text-end text-g-dim">{i + 1}</span>
                <span>{l ? (highlight ? highlight(l, language) : l) : ' '}</span>
              </React.Fragment>
            ))}
          </code>
        ) : (
          <code>{highlight ? highlight(code, language) : code}</code>
        )}
      </pre>
    </div>
  );
}

export { CodeBlock };
