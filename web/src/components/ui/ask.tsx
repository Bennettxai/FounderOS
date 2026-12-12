'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { ArrowUp, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { ErrorLine } from '@/components/ui/error-line';
import { useReducedMotion } from '@/hooks/use-reduced-motion';

export type AskProps = {
  value: string;
  onValueChange: (value: string) => void;
  onSubmit?: (value: string) => void;
  /** `filter` clears on Escape and hides Send. */
  mode?: 'ask' | 'filter';
  /** Accessible name for the input. */
  label: string;
  placeholder?: string;
  /** Cycle typed suggestions while empty and unfocused (static under reduced motion). */
  typedPlaceholders?: string[];
  busy?: boolean;
  error?: string | null;
  disabled?: boolean;
  disabledReason?: string;
  minChars?: number;
  /** Above the input: attachment chips. */
  attachments?: React.ReactNode;
  /** Left of Send: attach, model, tools (in `hero`, the trailing tools: mic, voice). */
  actions?: React.ReactNode;
  /** `hero` only: the start of the tool row under the field (the + button). */
  leading?: React.ReactNode;
  /**
   * `hero` (L-W09-1): the empty-chat composer. Up to 760 px wide, a 76 px field at 15 px text, a tool row under it
   * (`leading` on the left, `actions` and Send on the right) and a soft under-glow that stays on.
   */
  size?: 'md' | 'hero';
  /** Under the face: suggestion chips. */
  suggestions?: React.ReactNode;
  sendLabel?: string;
  maxRows?: number;
  autoFocus?: boolean;
  className?: string;
};

function useTypedPlaceholder(list: string[] | undefined, active: boolean): string | undefined {
  const reduced = useReducedMotion();
  const [text, setText] = React.useState(list?.[0] ?? '');
  React.useEffect(() => {
    if (!list?.length || !active || reduced) {
      setText(list?.[0] ?? '');
      return;
    }
    let i = 0;
    let c = 0;
    let deleting = false;
    let t: number;
    const tick = () => {
      const word = list[i % list.length];
      if (!deleting) {
        c++;
        setText(word.slice(0, c));
        if (c >= word.length) {
          deleting = true;
          t = window.setTimeout(tick, 2000);
          return;
        }
        t = window.setTimeout(tick, 60 + Math.random() * 50);
      } else {
        c = Math.max(0, c - 2);
        setText(word.slice(0, c));
        if (c === 0) {
          deleting = false;
          i++;
          t = window.setTimeout(tick, 300);
          return;
        }
        t = window.setTimeout(tick, 30);
      }
    };
    t = window.setTimeout(tick, 400);
    return () => window.clearTimeout(t);
  }, [list, active, reduced]);
  return list?.length ? text : undefined;
}

/**
 * Ask (SPEC §14.1.7): the prompt box. A glass face that glows while focused;
 * Enter sends, Shift+Enter adds a line, ⌘Enter always sends.
 */
function Ask({
  value,
  onValueChange,
  onSubmit,
  mode = 'ask',
  label,
  placeholder,
  typedPlaceholders,
  busy,
  error,
  disabled,
  disabledReason,
  minChars = 1,
  attachments,
  actions,
  leading,
  size = 'md',
  suggestions,
  sendLabel = 'Send',
  maxRows = 8,
  autoFocus,
  className,
}: AskProps) {
  const ref = React.useRef<HTMLTextAreaElement | null>(null);
  const [focused, setFocused] = React.useState(false);
  const typed = useTypedPlaceholder(typedPlaceholders, !focused && !value);
  const tooShort = value.trim().length < minChars;
  const canSend = !disabled && !busy && !tooShort;

  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, maxRows * (size === 'hero' ? 22 : 20) + 16)}px`;
  }, [value, maxRows, size]);
  const hero = size === 'hero';

  const submit = () => {
    if (canSend) onSubmit?.(value);
  };

  const field = (
    <textarea
      ref={ref}
      data-slot="ask-input"
      aria-label={label}
      rows={1}
      value={value}
      disabled={disabled}
      title={disabled && disabledReason ? disabledReason : undefined}
      autoFocus={autoFocus}
      placeholder={typed ?? placeholder}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onChange={(e) => onValueChange(e.target.value)}
      onKeyDown={(e) => {
        // Enter that confirms an IME candidate (Japanese, Chinese, Korean) is not a send
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !e.shiftKey) && mode === 'ask') {
          e.preventDefault();
          submit();
        } else if (e.key === 'Escape' && mode === 'filter' && value) {
          e.preventDefault();
          onValueChange('');
        }
      }}
      // glass-lint-allow focus: the face glows while focused (focus-within)
      className={cn(
        'max-h-60 flex-1 resize-none border-0 bg-transparent py-2 font-[inherit] text-g-ink outline-none placeholder:text-g-dim disabled:cursor-not-allowed',
        hero ? 'min-h-[76px] w-full text-[15px] leading-[22px]' : 'min-h-9 text-[14px] leading-5',
      )}
    />
  );
  const send =
    mode === 'ask' ? (
      <Button
        variant="primary"
        size="icon"
        ring
        busy={busy}
        aria-label={sendLabel}
        disabled={!canSend && !busy}
        disabledReason={disabled ? disabledReason : tooShort ? (minChars > 1 ? `Type at least ${minChars} characters` : 'Type a message first') : undefined}
        onClick={submit}
      >
        <ArrowUp />
      </Button>
    ) : value ? (
      <Button variant="ghost" size="icon-sm" aria-label="Clear" onClick={() => onValueChange('')}>
        <X />
      </Button>
    ) : null;

  return (
    <div data-slot="ask" data-size={size} className={cn('flex w-full flex-col gap-2', hero && 'mx-auto max-w-[760px]', className)}>
      <div
        data-glass="page"
        className={cn(
          'glass-face glass-transition flex flex-col gap-1.5 rounded-nested p-2 ps-3.5',
          // the hero's soft under-glow stays on, from the accent's glow token; focus adds the usual ring of light
          hero && 'rounded-card p-3 ps-4 [--gl-face-extra:0_22px_48px_-22px_var(--gl-glow)] focus-within:[--gl-face-extra:0_22px_48px_-22px_var(--gl-glow),0_0_22px_-6px_var(--gl-glow)]',
          'focus-within:[--gl-face-extra:0_0_22px_-6px_var(--gl-glow)] has-[textarea:disabled]:opacity-100',
          error && '[--gl-tint:var(--g-err)] [--gl-rim-a:30%]',
        )}
      >
        {attachments ? <div className="flex flex-wrap gap-1.5 pt-1">{attachments}</div> : null}
        {hero ? (
          <>
            {field}
            <div data-slot="ask-tools" className="flex items-center gap-1">
              <div className="flex min-w-0 flex-1 items-center gap-1">{leading}</div>
              {actions}
              {send}
            </div>
          </>
        ) : (
          <div className="flex items-end gap-2">
            {field}
            <div className="flex flex-none items-center gap-1 pb-0.5">
              {leading}
              {actions}
              {send}
            </div>
          </div>
        )}
      </div>
      {error ? <ErrorLine live>{error}</ErrorLine> : null}
      {suggestions}
    </div>
  );
}

export { Ask };
