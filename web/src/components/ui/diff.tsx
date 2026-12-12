'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Check, Copy } from 'lucide-react';
import { cn } from '@/lib/utils';
import { diffLines, foldUnchanged, type DiffLine, type DiffRow } from '@/lib/text-diff';
import { Button } from '@/components/ui/button';

export type DiffProps = {
  /** Two texts to compare (script versions, a config). */
  before?: string;
  after?: string;
  /** Or the lines themselves: removed, then added (GladOS GDiff). */
  removed?: readonly string[];
  added?: readonly string[];
  /** The file or version the diff is for, shown as the caption: "hook.md", "v3 → v4". */
  file?: string;
  /** Unchanged lines kept round each change; longer runs fold (default 3). */
  context?: number;
  /** Line numbers in a gutter (default on with before and after). */
  lineNumbers?: boolean;
  /** What Copy puts on the clipboard; default the new text. */
  copyText?: string;
  /** A max height in px; the body scrolls (and is focusable) past it. */
  maxHeight?: number;
  className?: string;
};

const ROW = {
  same: 'text-g-muted',
  del: 'bg-[color-mix(in_srgb,var(--g-err)_14%,transparent)] text-[var(--g-diff-del-fg)]',
  add: 'bg-[color-mix(in_srgb,var(--g-ok)_14%,transparent)] text-[var(--g-diff-add-fg)]',
} as const;
const MARK = { same: ' ', del: '-', add: '+' } as const;
// on the white ground a stronger tint fails contrast with the diff inks, so changed words are underlined there instead
const LIGHT_WORD = '[:root[data-ground=white]_&]:bg-transparent [:root[data-ground=white]_&]:underline [:root[data-ground=white]_&]:decoration-[1.5px] [:root[data-ground=white]_&]:underline-offset-[3px]';
const WORD = { del: `rounded-[3px] bg-[color-mix(in_srgb,var(--g-err)_30%,transparent)] ${LIGHT_WORD}`, add: `rounded-[3px] bg-[color-mix(in_srgb,var(--g-ok)_30%,transparent)] ${LIGHT_WORD}` } as const;

function Line({ line, numbers }: { line: DiffLine; numbers: boolean }) {
  const Tag = line.kind === 'del' ? 'del' : line.kind === 'add' ? 'ins' : 'span';
  return (
    <div data-kind={line.kind} className={cn('flex gap-2.5 px-3', ROW[line.kind])}>
      {numbers ? (
        <span aria-hidden className={`w-14 shrink-0 select-none text-end tabular-nums ${line.kind === 'same' ? 'text-g-muted' : ''}`}>
          {`${line.a ?? ''}`.padStart(3)} {`${line.b ?? ''}`.padStart(3)}
        </span>
      ) : null}
      <span aria-hidden className="w-2.5 shrink-0 select-none">
        {MARK[line.kind]}
      </span>
      <Tag className="min-w-0 flex-1 whitespace-pre-wrap break-words no-underline">
        {line.kind !== 'same' ? <span className="sr-only">{line.kind === 'del' ? 'Removed: ' : 'Added: '}</span> : null}
        {line.tokens
          ? line.tokens.map((t, i) =>
              t.kind === 'same' ? (
                <React.Fragment key={i}>{t.text}</React.Fragment>
              ) : (
                <mark key={i} className={cn('text-inherit', WORD[t.kind])}>
                  {t.text}
                </mark>
              ),
            )
          : line.text || ' '}
      </Tag>
    </div>
  );
}

/**
 * Diff (SPEC §14.2.22, GladOS GDiff): removed and added lines on a well in
 * Geist Mono, with word marks inside a changed line, the file as a caption and
 * a Copy button that copies the new text. Long unchanged runs fold. Copy says
 * when the clipboard refuses.
 */
export function Diff({ before, after, removed, added, file, context = 3, lineNumbers, copyText, maxHeight, className }: DiffProps) {
  const [copied, setCopied] = React.useState<'ok' | 'fail' | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  React.useEffect(() => () => clearTimeout(timer.current), []);
  const texts = before !== undefined || after !== undefined;
  const lines: DiffLine[] = React.useMemo(
    () => (texts ? diffLines(before ?? '', after ?? '') : [...(removed ?? []).map((text) => ({ kind: 'del' as const, text })), ...(added ?? []).map((text) => ({ kind: 'add' as const, text }))]),
    [texts, before, after, removed, added],
  );
  const rows: DiffRow[] = texts ? foldUnchanged(lines, context) : lines;
  const changes = lines.filter((l) => l.kind !== 'same').length;
  const text = copyText ?? (texts ? (after ?? '') : (added ?? []).join('\n'));
  const numbers = lineNumbers ?? texts;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('ok');
    } catch {
      setCopied('fail');
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(null), 1600);
  };
  const scroll = maxHeight != null;

  return (
    <figure data-slot="diff" className={cn('m-0 flex min-w-0 flex-col gap-2', className)}>
      <figcaption className="flex items-center justify-between gap-2">
        {file ? <span className="truncate font-mono text-cap text-g-muted">{file}</span> : <span className="text-cap text-g-muted">{changes ? `${changes} changed line${changes === 1 ? '' : 's'}` : ''}</span>}
        <Button size="compact" variant="ghost" onClick={copy} disabled={!text} disabledReason="Nothing to copy" aria-live="polite">
          {copied === 'ok' ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied === 'ok' ? 'Copied' : copied === 'fail' ? 'Copy blocked' : 'Copy'}
        </Button>
      </figcaption>
      {!changes ? (
        <p className="glass-well m-0 rounded-well px-3 py-3 text-cap text-g-muted">No changes.</p>
      ) : (
        <div
          tabIndex={scroll ? 0 : undefined}
          role={scroll ? 'region' : undefined}
          aria-label={scroll ? `${file ?? 'Diff'}, scrollable` : undefined}
          className={cn('glass-well rounded-well py-2 font-mono text-[12.5px] leading-[1.6]', scroll && 'overflow-y-auto outline-none focus-visible:glass-focus')}
          style={scroll ? { maxHeight } : undefined}
        >
          {rows.map((r, i) =>
            r.kind === 'fold' ? (
              <div key={`f${i}`} className="px-3 py-0.5 text-faint text-g-muted">
                {`⋯ ${r.count} unchanged line${r.count === 1 ? '' : 's'}`}
              </div>
            ) : (
              <Line key={i} line={r} numbers={numbers} />
            ),
          )}
        </div>
      )}
    </figure>
  );
}
