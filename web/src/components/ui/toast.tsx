'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Toast as BaseToast } from '@base-ui/react/toast';
import { AlertTriangle, CheckCircle2, Info, Sparkles, X, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Toast (SPEC §12.20): solid layer faces that drop from the top, stack under
 * each other (older ones tuck in with lowered light), expand on hover, and
 * melt out. `toast()` works anywhere, inside or outside React.
 */
export type ToastTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'err';
export type ToastOptions = {
  title?: React.ReactNode;
  description?: React.ReactNode;
  tone?: ToastTone;
  /** ms; 0 keeps it until dismissed. Defaults: 5000, err 8000, with an action 0. */
  duration?: number;
  action?: { label: string; onClick: () => void };
  id?: string;
};

const manager = BaseToast.createToastManager();

let seq = 0;

function add(o: ToastOptions | string): string {
  const opts: ToastOptions = typeof o === 'string' ? { title: o } : o;
  const tone = opts.tone ?? 'neutral';
  const timeout = opts.duration ?? (opts.action ? 0 : tone === 'err' ? 8000 : 5000);
  // known up front so acting on the toast can close it (Base UI's Action doesn't)
  const id = opts.id ?? `glass-toast-${++seq}`;
  const action = opts.action;
  return manager.add({
    id,
    title: opts.title,
    description: opts.description,
    type: tone,
    timeout,
    priority: tone === 'err' ? 'high' : 'low',
    actionProps: action
      ? {
          children: action.label,
          onClick: () => {
            action.onClick();
            manager.close(id);
          },
        }
      : undefined,
  });
}

type ToastFn = ((o: ToastOptions | string) => string) & {
  success: (title: React.ReactNode, o?: Omit<ToastOptions, 'tone' | 'title'>) => string;
  error: (title: React.ReactNode, o?: Omit<ToastOptions, 'tone' | 'title'>) => string;
  warning: (title: React.ReactNode, o?: Omit<ToastOptions, 'tone' | 'title'>) => string;
  dismiss: (id?: string) => void;
  promise: <T>(p: Promise<T>, o: { loading: React.ReactNode; success: React.ReactNode | ((v: T) => React.ReactNode); error: React.ReactNode | ((e: unknown) => React.ReactNode) }) => Promise<T>;
};

export const toast: ToastFn = Object.assign(add, {
  success: (title: React.ReactNode, o: Omit<ToastOptions, 'tone' | 'title'> = {}) => add({ ...o, title, tone: 'ok' }),
  error: (title: React.ReactNode, o: Omit<ToastOptions, 'tone' | 'title'> = {}) => add({ ...o, title, tone: 'err' }),
  warning: (title: React.ReactNode, o: Omit<ToastOptions, 'tone' | 'title'> = {}) => add({ ...o, title, tone: 'warn' }),
  dismiss: (id?: string) => manager.close(id),
  promise: <T,>(p: Promise<T>, o: { loading: React.ReactNode; success: React.ReactNode | ((v: T) => React.ReactNode); error: React.ReactNode | ((e: unknown) => React.ReactNode) }) =>
    manager.promise(p, {
      loading: { title: o.loading, type: 'accent' },
      success: (v: T) => ({ title: typeof o.success === 'function' ? (o.success as (v: T) => React.ReactNode)(v) : o.success, type: 'ok' }),
      // a failed promise reads like toast.error: 8 s and announced assertively
      error: (e: unknown) => ({ title: typeof o.error === 'function' ? (o.error as (e: unknown) => React.ReactNode)(e) : o.error, type: 'err', timeout: 8000, priority: 'high' }),
    }),
});

/** Read and manage toasts from React (Base UI's manager). */
export const useToast = BaseToast.useToastManager;

const ICON: Record<ToastTone, React.ElementType> = { neutral: Info, accent: Sparkles, ok: CheckCircle2, warn: AlertTriangle, err: XCircle };
const ICON_TONE: Record<ToastTone, string> = { neutral: 'text-g-muted', accent: 'text-g-accent', ok: 'text-g-ok', warn: 'text-g-warn', err: 'text-g-err' };
const RIM: Record<ToastTone, string> = {
  neutral: '',
  accent: 'shadow-[inset_0_0_0_1px_rgba(var(--g-accent-rgb),0.35),0_0_0_1px_var(--gl-groove),var(--gl-face-drop)_var(--gl-drop),0_0_16px_-6px_var(--gl-glow)]',
  ok: 'shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--g-ok)_35%,transparent),0_0_0_1px_var(--gl-groove),var(--gl-face-drop)_var(--gl-drop)]',
  warn: 'shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--g-warn)_35%,transparent),0_0_0_1px_var(--gl-groove),var(--gl-face-drop)_var(--gl-drop)]',
  err: 'shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--g-err)_35%,transparent),0_0_0_1px_var(--gl-groove),var(--gl-face-drop)_var(--gl-drop)]',
};

type Position = NonNullable<ToasterProps['position']>;

function ToastList({ position }: { position: Position }) {
  const { toasts } = BaseToast.useToastManager();
  const bottom = position.startsWith('bottom');
  return toasts.map((t) => {
    const tone = (['neutral', 'accent', 'ok', 'warn', 'err'].includes(t.type ?? '') ? t.type : 'neutral') as ToastTone;
    const Icon = ICON[tone];
    return (
      <BaseToast.Root
        key={t.id}
        toast={t}
        swipeDirection={[position.endsWith('right') ? 'right' : 'left', bottom ? 'down' : 'up']}
        data-slot="toast"
        data-glass="layer"
        className={cn(
          'glass-layer-2 glass-toast-enter absolute end-0 top-0 w-[356px] max-w-[calc(100vw-32px)] select-none rounded-nested px-4 py-3 text-body text-g-ink',
          '[z-index:calc(100-var(--toast-index))] [scale:calc(1-var(--toast-index)*0.04)] data-[expanded]:[scale:1]',
          // top: older toasts tuck in below and the stack expands downward; bottom: the mirror image
          bottom
            ? '[translate:0_calc(var(--toast-index)*-10px_+_var(--toast-swipe-movement-y,0px))] data-[expanded]:[translate:var(--toast-swipe-movement-x,0px)_calc(var(--toast-offset-y)*-1_-_var(--toast-index)*8px_+_var(--toast-swipe-movement-y,0px))] data-[starting-style]:[translate:0_40px]!'
            : '[translate:0_calc(var(--toast-index)*10px_+_var(--toast-swipe-movement-y,0px))] data-[expanded]:[translate:var(--toast-swipe-movement-x,0px)_calc(var(--toast-offset-y)_+_var(--toast-index)*8px_+_var(--toast-swipe-movement-y,0px))]',
          // collapsed, every toast takes the frontmost height so the older ones peek out evenly behind it
          'h-[var(--toast-frontmost-height,auto)] overflow-hidden data-[expanded]:h-[var(--toast-height)] [transition-property:translate,scale,height,opacity]',
          'data-[limited]:opacity-0 data-[swiping]:transition-none after:absolute after:inset-x-0 after:h-2',
          bottom ? 'after:bottom-full' : 'after:top-full',
          RIM[tone],
        )}
      >
        <BaseToast.Content className="flex items-start gap-3 pe-6">
          <Icon aria-hidden className={cn('mt-0.5 size-4 flex-none', ICON_TONE[tone])} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <BaseToast.Title className="text-[13px] font-medium leading-snug text-g-ink" />
            <BaseToast.Description className="text-cap leading-snug text-g-muted" />
            {t.actionProps ? (
              <BaseToast.Action className="mt-1.5 inline-flex w-fit items-center rounded-pill bg-g-card-2 bg-[image:var(--gl-convex)] px-3 py-1 text-cap text-g-ink shadow-[var(--g-shadow-sm)] outline-none hover:shadow-[var(--g-shadow-sm),0_0_0_1px_rgba(var(--g-accent-rgb),0.18)] focus-visible:glass-focus" />
            ) : null}
          </div>
          <BaseToast.Close
            aria-label="Dismiss"
            className="absolute end-2.5 top-2.5 inline-flex size-6 items-center justify-center rounded-pill text-g-muted outline-none hover:text-g-ink focus-visible:glass-focus"
          >
            <X className="size-3.5" />
          </BaseToast.Close>
        </BaseToast.Content>
      </BaseToast.Root>
    );
  });
}

export type ToasterProps = {
  position?: 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';
  limit?: number;
  className?: string;
  /** Render into this element instead of <body> (e.g. a framed preview). */
  container?: HTMLElement | null;
};

/** Render once at the root. */
function Toaster({ position = 'top-right', limit = 3, className, container }: ToasterProps) {
  return (
    <BaseToast.Provider toastManager={manager} limit={limit}>
      <BaseToast.Portal container={container ?? undefined}>
        <BaseToast.Viewport
          data-slot="toaster"
          className={cn(
            'fixed z-[80] w-[356px] max-w-[calc(100vw-32px)] rounded-nested outline-none focus-visible:glass-focus',
            position.startsWith('top') ? 'top-4' : 'bottom-4 [&>[data-slot=toast]]:top-auto [&>[data-slot=toast]]:bottom-0',
            position.endsWith('right') ? 'end-4' : 'start-4',
            className,
          )}
        >
          <ToastList position={position} />
        </BaseToast.Viewport>
      </BaseToast.Portal>
    </BaseToast.Provider>
  );
}

export { Toaster };
