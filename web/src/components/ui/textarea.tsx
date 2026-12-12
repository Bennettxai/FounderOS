'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Input as BaseInput } from '@base-ui/react/input';
import { cn } from '@/lib/utils';

export type TextareaProps = React.ComponentProps<'textarea'> & {
  invalid?: boolean;
  /** Grow with the content between minRows and maxRows. */
  autosize?: boolean;
  minRows?: number;
  maxRows?: number;
};

const LINE = 20; // px, at 13.5 px body

/** A multi-line sunk well (SPEC §12.5). Autosizes with field-sizing, or a measured fallback. */
function Textarea({ className, invalid, autosize, minRows = 3, maxRows = 12, style, onInput, ref: refProp, ...props }: TextareaProps) {
  const ref = React.useRef<HTMLTextAreaElement | null>(null);
  // keep our ref for the autosize fallback and still hand the node to the caller's ref
  const setRef = React.useCallback(
    (el: HTMLTextAreaElement | null) => {
      ref.current = el;
      if (typeof refProp === 'function') return refProp(el);
      if (refProp) refProp.current = el;
    },
    [refProp],
  );
  const fit = React.useCallback(() => {
    const el = ref.current;
    if (!el || !autosize || CSS.supports?.('field-sizing', 'content')) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, maxRows * LINE + 20)}px`;
  }, [autosize, maxRows]);
  React.useLayoutEffect(fit, [fit, props.value]);
  // Base UI's Input rendered as a textarea, so a surrounding Field wires the label and errors
  return (
    <BaseInput
      ref={setRef as unknown as React.Ref<HTMLInputElement>}
      render={<textarea rows={minRows} />}
      data-slot="textarea"
      aria-invalid={invalid || props['aria-invalid'] || undefined}
      onInput={(e) => {
        fit();
        onInput?.(e as unknown as Parameters<NonNullable<TextareaProps["onInput"]>>[0]);
      }}
      className={cn(
        'glass-sunk glass-transition block w-full min-w-0 resize-y rounded-well border-0 px-3 py-2.5 font-[inherit] text-body leading-5 text-g-ink outline-none',
        'placeholder:text-g-dim focus-visible:glass-sunk-focus disabled:cursor-not-allowed disabled:opacity-45 aria-[invalid=true]:glass-sunk-invalid',
        autosize && 'resize-none [field-sizing:content]',
        className,
      )}
      style={autosize ? { minHeight: minRows * LINE + 20, maxHeight: maxRows * LINE + 20, ...style } : style}
      {...(props as React.ComponentProps<typeof BaseInput>)}
    />
  );
}

export { Textarea };
