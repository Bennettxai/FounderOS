/**
 * What a diff pane and a file pane share around their content: the centred
 * line that stands in for content (loading, binary, an error with Retry), the
 * strip that says the content is cut, the title in the pane's header, and the
 * boundary that turns a crash inside the viewer into a sentence.
 *
 * The placeholder follows Paradev's DiffPlaceholder and the title its
 * FilePaneTabTitle (apps/desktop/.../workspace/$workspaceId/hooks/
 * usePaneRegistry/, MIT, see THIRD_PARTY_NOTICES.md).
 */
import type { RendererContext } from '@superset/panes';
import { Button } from '@superset/ui/button';
import { cn } from '@superset/ui/utils';
import { Loader2 } from 'lucide-react';
import { Component, type ReactNode } from 'react';
import type { PaneData } from '../pane-data';
import { baseName } from './paths';

export function PanePlaceholder({ icon, message, detail, onRetry, state }: { icon?: ReactNode; message: string; detail?: string; onRetry?: () => void; state: string }) {
  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col items-center justify-center" data-pane-state={state}>
      <div className="flex min-w-0 max-w-full flex-col items-center gap-2.5 px-4 py-4 font-sans text-xs text-muted-foreground">
        <div className="flex min-w-0 max-w-full items-center gap-2 [&_svg]:size-4 [&_svg]:shrink-0">
          {icon}
          <span className="min-w-0 cursor-text select-text text-balance text-center">{message}</span>
        </div>
        {detail && <span className="max-w-md cursor-text select-text text-balance text-center text-muted-foreground/70">{detail}</span>}
        {onRetry && (
          <Button variant="outline" size="xs" onClick={onRetry}>
            Retry
          </Button>
        )}
      </div>
    </div>
  );
}

export function PaneLoading({ message }: { message: string }) {
  return <PanePlaceholder state="loading" icon={<Loader2 className="animate-spin" />} message={message} />;
}

/** One line above the content when what is shown is not the whole thing. */
export function PaneNotice({ children }: { children: ReactNode }) {
  return (
    <div className="shrink-0 border-b border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground" data-pane-notice="">
      {children}
    </div>
  );
}

/** The pane's title: the file name, in italics while the pane is a preview. */
export function PaneFileTitle({ context, icon }: { context: RendererContext<PaneData>; icon: ReactNode }) {
  const data = context.pane.data;
  const path = data.kind === 'terminal' ? '' : data.path;
  return (
    <div
      className={cn('flex min-w-0 items-center gap-1.5 text-xs transition-colors duration-150', context.isActive ? 'text-foreground' : 'text-muted-foreground')}
      title={path}
    >
      {icon}
      <span className={cn('min-w-0 truncate', !context.pane.pinned && 'italic')}>{baseName(path)}</span>
    </div>
  );
}

type BoundaryProps = { resetKey: string; fallback(error: Error): ReactNode; children: ReactNode };

/** Catches a throw from the viewer library and shows `fallback` until `resetKey` changes. */
export class SurfaceBoundary extends Component<BoundaryProps, { error: Error | null; key: string }> {
  override state: { error: Error | null; key: string } = { error: null, key: this.props.resetKey };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(props: BoundaryProps, state: { error: Error | null; key: string }) {
    return props.resetKey === state.key ? null : { error: null, key: props.resetKey };
  }

  override render() {
    return this.state.error ? this.props.fallback(this.state.error) : this.props.children;
  }
}
