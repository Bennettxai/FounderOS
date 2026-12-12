import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ErrorLine } from '@/components/ui/error-line';
import { Small } from '@/components/ui/typography';
import { SetupLink } from '@/modules/connections/public';
import { OE_SLUG, brainKeys, stateQuery, type BrainState } from './api';

/**
 * The OE state model on every Brain view (M07 §3.5): live, live with keyword
 * search, snapshot (with its age), down (with the real error and Retry) and
 * not set up (with the Set up link). Wording here is the only wording.
 */
export function useBrainState() {
  return useQuery(stateQuery);
}

/** "3 min", "2 h": a snapshot's age. Null when the age is unknown. */
export function ageWords(ageS: number | null | undefined): string | null {
  if (ageS === null || ageS === undefined) return null;
  if (ageS < 60) return 'under a minute';
  if (ageS < 3600) return `${Math.round(ageS / 60)} min`;
  return `${Math.round(ageS / 3600)} h`;
}

/** The state badge (§3.5 Badge column), plus Keyword search when the embedder is down. */
export function BrainStateBadge({ state }: { state: BrainState | undefined }) {
  if (!state) return null;
  const age = ageWords(state.age_s);
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5" data-testid="brain-state" data-state={state.state} data-depends={OE_SLUG}>
      {state.state === 'live' ? (
        <Badge tone="ok" live>
          Live
        </Badge>
      ) : state.state === 'snapshot' ? (
        <Badge tone="warn" variant="outline">
          Snapshot{age ? `, ${age} old` : ''}
        </Badge>
      ) : state.state === 'down' ? (
        <Badge tone="err">Down</Badge>
      ) : (
        <Badge variant="outline">Not set up</Badge>
      )}
      {state.state === 'live' && state.keyword_only ? (
        <Badge variant="outline" data-testid="brain-keyword-only">
          Keyword search
        </Badge>
      ) : null}
    </span>
  );
}

/**
 * The view-level notice for a state that limits the view: not set up (Set up
 * link), down (the real error, Retry), snapshot (what is disabled, and from
 * when). Live renders nothing.
 */
export function BrainStateNotice({ state, what = 'The brain' }: { state: BrainState | undefined; what?: string }) {
  const qc = useQueryClient();
  if (!state || state.state === 'live') return null;
  if (state.state === 'none') {
    return (
      <div className="flex flex-wrap items-center gap-2" data-testid="brain-notice" data-state="none" data-depends={OE_SLUG}>
        <Badge variant="outline">Not set up</Badge>
        <Small>{what} needs OptimalEngine.</Small>
        <SetupLink slug={OE_SLUG} hint="The brain is OptimalEngine, read through FounderOS." />
      </div>
    );
  }
  const retry = (
    <Button size="sm" variant="ghost" onClick={() => void qc.invalidateQueries({ queryKey: brainKeys.all }).then(() => qc.invalidateQueries({ queryKey: ['graph'] }))}>
      <RotateCw /> Retry
    </Button>
  );
  if (state.state === 'snapshot') {
    const age = ageWords(state.age_s);
    return (
      <div data-testid="brain-notice" data-state="snapshot" data-depends={OE_SLUG}>
        <ErrorLine align="start" action={retry}>
          The brain is unreachable; showing a snapshot from {age ? `${age} ago` : 'earlier'}.{state.error ? ` ${state.error}` : ''}
        </ErrorLine>
      </div>
    );
  }
  return (
    <div data-testid="brain-notice" data-state="down" data-depends={OE_SLUG}>
      <ErrorLine align="start" action={retry}>
        The brain is down: {state.error || 'OptimalEngine did not answer.'}
      </ErrorLine>
    </div>
  );
}
