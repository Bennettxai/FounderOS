'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Button as BaseButton } from '@base-ui/react/button';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/**
 * Button: convex glass (SPEC §12.1). `primary` is the one solid ink face per
 * view; `danger` is the err-solid face; `ghost` and `link` carry no face.
 */
const buttonVariants = cva(
  [
    'group/button relative inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap',
    'rounded-pill border-0 font-[inherit] leading-[1.2] no-underline select-none cursor-pointer',
    'outline-none focus-visible:glass-focus glass-transition glass-press',
    'disabled:cursor-default disabled:opacity-45 data-[disabled]:cursor-default data-[disabled]:opacity-45',
    'data-[busy]:cursor-progress data-[busy]:opacity-100',
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  ],
  {
    variants: {
      variant: {
        default: 'glass-convex bg-g-card-2 text-g-ink not-disabled:hover:glass-hl not-disabled:hover:-translate-y-px',
        primary: 'glass-ink not-disabled:hover:glass-hl not-disabled:hover:-translate-y-px',
        secondary: 'glass-convex bg-g-card text-g-ink not-disabled:hover:glass-hl not-disabled:hover:-translate-y-px',
        outline:
          'bg-transparent text-g-ink shadow-[inset_0_0_0_1px_var(--g-line)] not-disabled:hover:glass-convex not-disabled:hover:bg-g-card-2 not-disabled:hover:glass-hl',
        ghost: 'bg-transparent text-g-ink not-disabled:hover:bg-[var(--gl-row-hover-bg)]',
        danger: 'glass-danger not-disabled:hover:glass-hl not-disabled:hover:-translate-y-px',
        destructive: 'glass-danger not-disabled:hover:glass-hl not-disabled:hover:-translate-y-px',
        link: 'h-auto bg-transparent px-0 py-0 text-g-accent-ink underline-offset-[3px] not-disabled:hover:underline',
      },
      size: {
        sm: 'px-3 py-[5px] text-cap',
        compact: 'h-7 px-3 text-xs',
        md: 'px-4 py-2 text-[12.5px]',
        lg: 'h-10 px-5 text-body',
        'icon-sm': 'size-7 p-0',
        icon: 'size-[34px] p-0',
        'icon-lg': 'size-10 p-0',
      },
    },
    compoundVariants: [{ variant: 'link', className: 'px-0 py-0 h-auto' }],
    defaultVariants: { variant: 'default', size: 'md' },
  },
);

type BaseProps = Omit<React.ComponentProps<typeof BaseButton>, 'className'>;

export type ButtonProps = BaseProps &
  VariantProps<typeof buttonVariants> & {
    className?: string;
    /** Shows the orbit spinner, keeps the width, blocks clicks. */
    busy?: boolean;
    /** Why the button is disabled. Becomes the title and the accessible description. */
    disabledReason?: string;
    /** Draw the glass press ring where the pointer lands. */
    ring?: boolean;
  };

function useDevIconLabelWarning(size: ButtonProps['size'], named: boolean) {
  React.useEffect(() => {
    if (process.env.NODE_ENV === 'production') return;
    if (size && String(size).startsWith('icon') && !named) {
      console.warn('[FounderOS Glass] An icon-only Button needs an aria-label.');
    }
  }, [size, named]);
}

function Button({
  className,
  variant,
  size,
  busy = false,
  disabled,
  disabledReason,
  ring = false,
  children,
  render,
  nativeButton,
  onPointerDown,
  title,
  'aria-describedby': describedBy,
  ...props
}: ButtonProps) {
  const reasonId = React.useId();
  const [rings, setRings] = React.useState<{ id: number; x: number; y: number }[]>([]);
  useDevIconLabelWarning(size, Boolean(props['aria-label'] || props['aria-labelledby'] || title));

  const isDisabled = Boolean(disabled) || busy;
  const showReason = Boolean(disabled && disabledReason);
  const renderIsButton = !render || (React.isValidElement(render) && render.type === 'button');

  return (
    <>
    <BaseButton
      data-slot="button"
      data-variant={variant ?? 'default'}
      data-size={size ?? 'md'}
      data-busy={busy ? '' : undefined}
      aria-busy={busy || undefined}
      aria-describedby={showReason ? reasonId : describedBy}
      title={showReason ? disabledReason : title}
      disabled={isDisabled}
      focusableWhenDisabled={showReason || busy}
      render={render}
      nativeButton={nativeButton ?? renderIsButton}
      className={cn(buttonVariants({ variant, size }), className)}
      onPointerDown={(e) => {
        onPointerDown?.(e);
        if (!ring || isDisabled) return;
        const r = e.currentTarget.getBoundingClientRect();
        setRings((prev) => [...prev, { id: e.timeStamp, x: e.clientX - r.left, y: e.clientY - r.top }]);
      }}
      {...props}
    >
      <span data-slot="button-label" className="inline-flex items-center gap-1.5 group-data-[busy]/button:invisible">
        {children}
      </span>
      {busy ? (
        <span
          data-slot="button-spinner"
          aria-hidden
          className="absolute left-1/2 top-1/2 -ml-[5.5px] -mt-[5.5px] size-[11px] rounded-full border-2 border-[rgba(var(--g-accent-rgb),0.28)] border-t-g-accent glass-orbit [animation-duration:700ms] [filter:drop-shadow(0_0_4px_var(--gl-glow))]"
        />
      ) : null}
      {rings.length ? (
        <span aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
          {rings.map((p) => (
            <span
              key={p.id}
              data-slot="button-ring"
              className="absolute size-7 -ml-3.5 -mt-3.5 rounded-full bg-[rgba(var(--g-accent-rgb),0.4)] [animation:gl-ring_var(--dur-press)_var(--ease-enter)_forwards]"
              style={{ left: p.x, top: p.y }}
              onAnimationEnd={() => setRings((prev) => prev.filter((q) => q.id !== p.id))}
            />
          ))}
        </span>
      ) : null}
    </BaseButton>
    {showReason ? (
      // outside the button so it describes it without joining its name
      <span id={reasonId} hidden>
        {disabledReason}
      </span>
    ) : null}
    </>
  );
}

export { Button, buttonVariants };
