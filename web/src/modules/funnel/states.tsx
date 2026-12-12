import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { RotateCw } from 'lucide-react';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { SampleBadge } from '@/components/ui/sample-badge';
import { Skeleton } from '@/components/ui/skeleton';
import { TableCell, TableRow } from '@/components/ui/table';
import { Muted } from '@/components/ui/typography';
import { SetupLink } from '@/modules/connections/public';
import { FunnelError, funnelKeys, type CardMeta, type SourceFailure } from './api';

/**
 * The Funnel's honest states (§3.9). Not configured always shows the Set up
 * links and "Preview with sample data"; errors show the provider's own
 * message with Retry; a rate limit says when it retries; sample data is
 * always badged. Wording here is the only wording.
 */

/** "Preview with sample data": the same view with ?sample=1. */
export function PreviewButton() {
  const navigate = useNavigate();
  return (
    <Button size="sm" variant="ghost" data-testid="funnel-preview" onClick={() => void navigate({ to: '.', search: ((s: Record<string, unknown>) => ({ ...s, sample: 1 })) as never })}>
      Preview with sample data
    </Button>
  );
}

export function NotConfigured({ slugs, title, description, testId = 'funnel-not-configured' }: { slugs: readonly string[]; title: string; description: string; testId?: string }) {
  return (
    <Empty kind="unconfigured" data-testid={testId} data-depends={slugs.join(' ')}>
      <EmptyHeader>
        <EmptyTitle>Not set up</EmptyTitle>
        <EmptyDescription>
          {title} {description}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <div className="flex flex-wrap items-center justify-center gap-2">
          {slugs.map((s) => (
            <SetupLink key={s} slug={s} label={slugs.length > 1 ? `Set up ${s === 'gohighlevel' ? 'GoHighLevel' : s === 'attio' ? 'Attio' : 'Trakyo'}` : 'Set up'} />
          ))}
          <PreviewButton />
        </div>
      </EmptyContent>
    </Empty>
  );
}

/** Retry: refetch every funnel read. */
export function RetryButton() {
  const qc = useQueryClient();
  return (
    <Button size="sm" variant="ghost" onClick={() => void qc.invalidateQueries({ queryKey: funnelKeys.all })}>
      <RotateCw /> Retry
    </Button>
  );
}

/** A 429: "Attio is rate limiting. Retrying in {s} s.", counting down, then a retry. */
export function RateLimited({ error, onRetry }: { error: FunnelError; onRetry: () => void }) {
  const [left, setLeft] = React.useState(error.retryAfter ?? 30);
  React.useEffect(() => {
    if (left <= 0) {
      onRetry();
      return;
    }
    const t = setTimeout(() => setLeft((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [left, onRetry]);
  const name = error.message.split(' is rate limiting')[0] || 'The source';
  return (
    <Alert tone="warn" live data-testid="funnel-rate-limited">
      <AlertTitle>Rate limited</AlertTitle>
      <AlertDescription>{`${name} is rate limiting. Retrying in ${Math.max(0, left)} s.`}</AlertDescription>
    </Alert>
  );
}

/** Every keyed source failed: the provider's message and Retry (403 names the scope). */
export function FailedState({ error }: { error: unknown }) {
  const message = error instanceof Error ? error.message : 'The funnel could not be read.';
  return (
    <ErrorLine align="center" live action={<RetryButton />} data-testid="funnel-error">
      {message}
    </ErrorLine>
  );
}

/** One source failing while another is live: name it and its real error. */
export function PartialBanner({ partial }: { partial: readonly SourceFailure[] | undefined }) {
  if (!partial || partial.length === 0) return null;
  return (
    <Alert tone="warn" data-testid="funnel-partial">
      <AlertTitle>Some sources didn't answer</AlertTitle>
      <AlertDescription>
        {partial.map((p) => (
          <span key={p.slug} className="block">
            {p.message}
          </span>
        ))}
      </AlertDescription>
      <AlertAction>
        <RetryButton />
      </AlertAction>
    </Alert>
  );
}

/** The sample banner: read-only, badged, with the way out. */
export function SampleBanner() {
  const navigate = useNavigate();
  return (
    <Alert data-testid="funnel-sample-banner">
      <AlertTitle className="flex items-center gap-2">
        <SampleBadge /> Sample data
      </AlertTitle>
      <AlertDescription>Invented data shaped like Attio, GoHighLevel and Trakyo. Nothing here is real, and nothing can be changed.</AlertDescription>
      <AlertAction>
        <Button size="sm" variant="ghost" onClick={() => void navigate({ to: '.', search: ((s: Record<string, unknown>) => ({ ...s, sample: undefined })) as never })}>
          Leave preview
        </Button>
      </AlertAction>
    </Alert>
  );
}

/** Skeletons at the loaded sizes. */
export function LoadingBlock({ rows = 3, height = 120 }: { rows?: number; height?: number }) {
  return (
    <div className="flex flex-col gap-3" data-testid="funnel-loading" aria-busy="true">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} shape="card" height={height} />
      ))}
    </div>
  );
}

/** Which state a failed query is in: not configured, rate limited or failed. */
export function errorState(error: unknown): 'not_configured' | 'rate_limited' | 'error' {
  if (error instanceof FunnelError && error.status === 503) return 'not_configured';
  if (error instanceof FunnelError && error.status === 429) return 'rate_limited';
  return 'error';
}

const SOURCE_NAME: Record<string, string> = { attio: 'Attio', gohighlevel: 'GoHighLevel', trakyo: 'Trakyo' };

/** Set up links for a card's sources: "Set up" alone, or one per source by name. */
export function SetupLinks({ slugs }: { slugs: readonly string[] }) {
  return (
    <>
      {slugs.map((s) => (
        <SetupLink key={s} slug={s} label={slugs.length > 1 ? `Set up ${SOURCE_NAME[s] ?? s}` : 'Set up'} />
      ))}
    </>
  );
}

/**
 * W11-10: a card's own state, inside the card (master §3.3). Not configured
 * is the chip, one sentence and Set up to each source; an error is the
 * source's message with Retry; anything else renders nothing. `centred`
 * stands it in the middle of the card (Pipeline).
 */
export function CardStateNote({ meta, slugs, sentence, title, centred = false }: { meta: CardMeta; slugs: readonly string[]; sentence: string; title?: string; centred?: boolean }) {
  if (meta.state === 'not_configured') {
    return (
      <div data-testid="funnel-card-not-configured" className={centred ? 'flex flex-1 flex-col items-center justify-center gap-2 text-center' : 'flex flex-col items-start gap-2'}>
        <Badge variant="outline">Not configured</Badge>
        {title ? <span className="text-body text-g-ink">{title}</span> : null}
        <Muted>{sentence}</Muted>
        <div className={centred ? 'flex flex-wrap justify-center gap-2' : 'flex flex-wrap gap-2'}>
          <SetupLinks slugs={slugs} />
        </div>
      </div>
    );
  }
  if ((meta.state === 'error' || meta.state === 'partial') && meta.error) {
    return (
      <ErrorLine align="start" action={<RetryButton />} data-testid="funnel-card-error">
        {meta.error}
      </ErrorLine>
    );
  }
  return null;
}

/** W11-14: the in-table row a table keeps when its source isn't set up, or when it is simply empty. */
export function TableStateRow({ colSpan, meta, slugs, sentence, children }: { colSpan: number; meta?: CardMeta; slugs?: readonly string[]; sentence: string; children?: React.ReactNode }) {
  const nc = meta?.state === 'not_configured';
  return (
    <TableRow data-testid={nc ? 'funnel-table-not-configured' : 'funnel-table-empty'}>
      <TableCell colSpan={colSpan}>
        <div className="flex flex-wrap items-center gap-2 py-2">
          {nc ? <Badge variant="outline">Not configured</Badge> : null}
          <Muted>{sentence}</Muted>
          {nc && slugs ? <SetupLinks slugs={slugs} /> : null}
          {children}
        </div>
      </TableCell>
    </TableRow>
  );
}
