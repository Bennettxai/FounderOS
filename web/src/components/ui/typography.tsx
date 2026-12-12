import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';

/** The type scale (SPEC §5.6, §13.6). Server-safe. */

type DisplayProps = React.ComponentProps<'h1'> & {
  size?: 'display' | 'title';
  as?: 'h1' | 'h2' | 'h3' | 'p' | 'div';
  /** Page Title rise: each letter rises into place (no fade). Needs a plain-text child. */
  animate?: boolean;
};

function Display({ className, size = 'display', as: Tag = 'h1', animate, children, ...props }: DisplayProps) {
  const text = typeof children === 'string' ? children : null;
  return (
    <Tag
      data-slot="display"
      data-size={size}
      className={cn(
        'm-0 line-clamp-2 font-light text-g-ink',
        size === 'display' ? 'text-display leading-[1.02] tracking-[-0.02em]' : 'text-title leading-[1.1] tracking-[-0.015em]',
        className,
      )}
      aria-label={animate && text ? text : undefined}
      {...props}
    >
      {animate && text
        ? [...text].map((ch, i) => (
            <span key={i} aria-hidden className="inline-block whitespace-pre [animation:gl-rise-sm_var(--dur-arrive)_var(--ease-enter)_backwards]" style={{ animationDelay: `${i * 40}ms` }}>
              {ch}
            </span>
          ))
        : children}
    </Tag>
  );
}

function PageTitle(props: Omit<DisplayProps, 'size'>) {
  return <Display size="title" {...props} />;
}

type SectionHeaderProps = Omit<React.ComponentProps<'div'>, 'title'> & {
  title: React.ReactNode;
  caption?: React.ReactNode;
  action?: React.ReactNode;
  size?: 22 | 26 | 30 | 'page';
  as?: 'h1' | 'h2' | 'h3';
};

function SectionHeader({ title, caption, action, size = 26, as: Tag = 'h2', className, ...props }: SectionHeaderProps) {
  const fs = size === 'page' ? 'text-title' : size === 22 ? 'text-[22px]' : size === 30 ? 'text-[30px]' : 'text-section';
  return (
    <div data-slot="section-header" className={cn('flex items-end justify-between gap-4', className)} {...props}>
      <div className="min-w-0">
        <Tag className={cn('m-0 font-light leading-[1.1] tracking-[-0.015em] text-g-ink', fs)}>{title}</Tag>
        {caption ? <p className={cn('m-0 text-g-muted', size === 'page' ? 'mt-2 text-body' : 'mt-1 text-[13px]')}>{caption}</p> : null}
      </div>
      {action ? <div className="flex-none">{action}</div> : null}
    </div>
  );
}

function Eyebrow({ className, ...props }: React.ComponentProps<'p'>) {
  return <p data-slot="eyebrow" className={cn('m-0 text-cap text-g-muted', className)} {...props} />;
}

const H1 = ({ className, ...p }: React.ComponentProps<'h1'>) => <h1 data-slot="h1" className={cn('m-0 text-title font-light leading-tight tracking-[-0.015em] text-g-ink', className)} {...p} />;
const H2 = ({ className, ...p }: React.ComponentProps<'h2'>) => <h2 data-slot="h2" className={cn('m-0 text-section font-light leading-tight text-g-ink', className)} {...p} />;
const H3 = ({ className, ...p }: React.ComponentProps<'h3'>) => <h3 data-slot="h3" className={cn('m-0 text-[19px] font-medium leading-snug text-g-ink', className)} {...p} />;
const H4 = ({ className, ...p }: React.ComponentProps<'h4'>) => <h4 data-slot="h4" className={cn('m-0 text-card-title font-medium leading-snug text-g-ink', className)} {...p} />;
const P = ({ className, ...p }: React.ComponentProps<'p'>) => <p data-slot="p" className={cn('m-0 text-body leading-relaxed text-g-ink', className)} {...p} />;
const Lead = ({ className, ...p }: React.ComponentProps<'p'>) => <p data-slot="lead" className={cn('m-0 text-[15px] leading-relaxed text-g-muted', className)} {...p} />;
const Muted = ({ className, ...p }: React.ComponentProps<'p'>) => <p data-slot="muted" className={cn('m-0 text-cap text-g-muted', className)} {...p} />;
const Small = ({ className, ...p }: React.ComponentProps<'small'>) => <small data-slot="small" className={cn('text-faint text-g-muted', className)} {...p} />;
const InlineCode = ({ className, ...p }: React.ComponentProps<'code'>) => (
  <code data-slot="inline-code" className={cn('rounded-[6px] bg-g-well px-1.5 py-0.5 font-mono text-[12px] text-g-ink', className)} {...p} />
);
const Blockquote = ({ className, ...p }: React.ComponentProps<'blockquote'>) => (
  <blockquote data-slot="blockquote" className={cn('m-0 border-s-2 border-g-line ps-4 text-body italic text-g-muted', className)} {...p} />
);
const List = ({ className, ...p }: React.ComponentProps<'ul'>) => <ul data-slot="list" className={cn('m-0 list-disc ps-5 text-body text-g-ink marker:text-g-dim [&>li+li]:mt-1', className)} {...p} />;

export { Display, PageTitle, SectionHeader, Eyebrow, H1, H2, H3, H4, P, Lead, Muted, Small, InlineCode, Blockquote, List };
