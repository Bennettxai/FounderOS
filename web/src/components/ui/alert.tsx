import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { AlertTriangle, CheckCircle2, Info, XCircle, Sparkles } from 'lucide-react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/** A glass face whose light takes the tone; never a tinted fill (SPEC §13.7). */
const alertVariants = cva('glass-face relative grid w-full grid-cols-[auto_1fr] items-start gap-x-3 gap-y-1 rounded-nested px-4 py-3.5 text-body text-g-ink', {
  variants: {
    tone: {
      neutral: '',
      accent: '[--gl-tint:var(--g-accent)] [--gl-rim-a:26%] [--gl-low-a:40%] [--gl-pool-a:12%]',
      ok: '[--gl-tint:var(--g-ok)] [--gl-rim-a:26%] [--gl-low-a:40%] [--gl-pool-a:12%]',
      warn: '[--gl-tint:var(--g-warn)] [--gl-rim-a:26%] [--gl-low-a:40%] [--gl-pool-a:12%]',
      err: '[--gl-tint:var(--g-err)] [--gl-rim-a:26%] [--gl-low-a:40%] [--gl-pool-a:12%]',
    },
  },
  defaultVariants: { tone: 'neutral' },
});

const ICON = { neutral: Info, accent: Sparkles, ok: CheckCircle2, warn: AlertTriangle, err: XCircle } as const;
const ICON_TONE = { neutral: 'text-g-muted', accent: 'text-g-accent', ok: 'text-g-ok', warn: 'text-g-warn', err: 'text-g-err' } as const;

export type AlertProps = React.ComponentProps<'div'> &
  VariantProps<typeof alertVariants> & {
    /** Replace the tone's icon; `false` for none. */
    icon?: React.ReactNode | false;
    /** Announce it: role="alert" for warn and err, role="status" otherwise. */
    live?: boolean;
  };

function Alert({ className, tone, icon, live, children, ...props }: AlertProps) {
  const t = tone ?? 'neutral';
  const Icon = ICON[t];
  const role = live ? (t === 'warn' || t === 'err' ? 'alert' : 'status') : undefined;
  return (
    <div data-slot="alert" data-glass="page" data-tone={t} role={role} className={cn(alertVariants({ tone }), icon === false && 'grid-cols-1 [&>[data-slot=alert-action]]:col-start-1 [&>[data-slot=alert-description]]:col-start-1', className)} {...props}>
      {icon === false ? null : (
        <span aria-hidden className={cn('row-span-2 mt-0.5 [&_svg]:size-4', ICON_TONE[t])}>
          {icon ?? <Icon />}
        </span>
      )}
      {children}
    </div>
  );
}

function AlertTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="alert-title" className={cn('font-medium leading-snug', className)} {...props} />;
}

function AlertDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="alert-description" className={cn('col-start-2 text-cap leading-relaxed text-g-muted', className)} {...props} />;
}

function AlertAction({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="alert-action" className={cn('col-start-2 mt-2 flex gap-2', className)} {...props} />;
}

export { Alert, AlertTitle, AlertDescription, AlertAction, alertVariants };
