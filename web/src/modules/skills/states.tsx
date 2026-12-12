import * as React from 'react';
import { Badge } from '@/components/ui/badge';
import { Muted } from '@/components/ui/typography';
import { SetupLink } from '@/modules/connections/public';
import { OE_SLUG, type SkillOEState } from './api';

/** A skill's status ink (§3.1): live full, draft dimmed with a dashed ring, archived read only. */
export function SkillStatusBadge({ status }: { status: string }) {
  if (status === 'live') return <Badge tone="ok" dot data-testid="skill-status">Live</Badge>;
  if (status === 'archived') return <Badge variant="outline" data-testid="skill-status">Archived</Badge>;
  return <Badge tone="warn" variant="outline" data-testid="skill-status">Draft</Badge>;
}

const OE_TEXT: Record<SkillOEState, string> = { indexed: 'Indexed', pending: 'Indexing', failed: 'Index failed', not_configured: 'Not indexed' };

/**
 * The brain index state of one skill (§3.3 Brain). OE `none` never blocks
 * skills: the skill shows "Not indexed: brain not set up" with a Set up link.
 */
export function IndexState({ state, error, compact }: { state: SkillOEState | string; error?: string | null; compact?: boolean }) {
  const s = (state in OE_TEXT ? state : 'pending') as SkillOEState;
  if (s === 'not_configured') {
    return (
      <span className="inline-flex flex-wrap items-center gap-2" data-depends={OE_SLUG} data-testid="skill-index" data-state={s}>
        <Badge variant="outline">Not configured</Badge>
        <Muted>Not indexed: brain not set up</Muted>
        {compact ? null : <SetupLink slug={OE_SLUG} label="Set up the brain" />}
      </span>
    );
  }
  const tone = s === 'indexed' ? 'ok' : s === 'failed' ? 'err' : 'accent';
  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-testid="skill-index" data-state={s}>
      <Badge tone={tone} dot={s !== 'pending'} live={s === 'pending'}>
        {OE_TEXT[s]}
      </Badge>
      {s === 'failed' && error && !compact ? <Muted>{error}</Muted> : null}
    </span>
  );
}

/** A role-gated action's reason (the server enforces; the UI explains). */
export function roleReason(can: boolean, min: 'manager' | 'admin'): string | undefined {
  if (can) return undefined;
  return min === 'admin' ? 'Admins and owners do this' : 'Managers and up do this';
}

export function useNow(intervalMs = 60_000): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function when(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'Never' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
