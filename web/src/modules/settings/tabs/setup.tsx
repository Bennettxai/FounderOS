import * as React from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronDown } from 'lucide-react';
import { SettingsCard } from '@/components/settings';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ErrorLine } from '@/components/ui/error-line';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Muted } from '@/components/ui/typography';
import { keys, markStep, setupQuery, type SetupStep } from '../api';
import { atLeast, day, reasonFor } from '../model';
import { SetupLink, TabError, TabLoading, useViewerRole } from '../shared';

const STATUS: Record<SetupStep['status'], { label: string; tone: 'ok' | 'accent' | 'neutral' }> = {
  verified: { label: 'Checked', tone: 'ok' },
  marked: { label: 'Marked', tone: 'accent' },
  open: { label: 'Open', tone: 'neutral' },
};

/** Topics whose events can flip an auto step; their invalidation refreshes the checklist. */
const LIVE_TOPICS = ['connections', 'agents', 'compute', 'usage', 'activity'] as const;

/**
 * The workspace event stream invalidates queries by topic, and only queries
 * that exist. The checklist is a `settings` query, so it keeps one tiny probe
 * per topic its auto steps depend on (no network) and refreshes when one is
 * invalidated: a key going Live flips its step without a reload.
 */
function useFollowLiveTopics() {
  const qc = useQueryClient();
  useQueries({ queries: LIVE_TOPICS.map((t) => ({ queryKey: [t, 'settings-setup-probe'], queryFn: () => Date.now(), staleTime: Infinity })) });
  React.useEffect(
    () =>
      qc.getQueryCache().subscribe((e) => {
        if (e.type === 'updated' && e.action.type === 'invalidate' && (LIVE_TOPICS as readonly string[]).includes(String(e.query.queryKey[0]))) {
          void qc.invalidateQueries({ queryKey: keys.setup });
        }
      }),
    [qc],
  );
}

export function SetupTab() {
  const qc = useQueryClient();
  const q = useQuery(setupQuery);
  const { role } = useViewerRole();
  const [error, setError] = React.useState<string | null>(null);
  useFollowLiveTopics();
  if (q.isPending) return <TabLoading title="Bring-up checklist" rows={8} />;
  if (q.error || !q.data) return <TabError title="Bring-up checklist" error={q.error} onRetry={() => void q.refetch()} />;
  const s = q.data;
  const t = s.totals;
  const canMark = atLeast(role, 'admin');
  return (
    <>
      <SettingsCard
        title="Bring-up checklist"
        description={
          <span className="inline-flex flex-wrap items-center gap-2" data-testid="setup-totals">
            {t.verified + t.marked} of {t.total} steps. {t.verified} checked by FounderOS, {t.marked} marked by you.
            {s.completed_at ? <Badge tone="ok">Complete {day(s.completed_at)}</Badge> : null}
          </span>
        }
      >
        {s.regressed ? (
          <Alert tone="warn">
            <AlertTitle>A required step is open again</AlertTitle>
            <AlertDescription>Bring-up finished on {day(s.completed_at)}, and that stays recorded. Fix the open step below.</AlertDescription>
          </Alert>
        ) : null}
        {s.phases.map((p) => (
          <Collapsible key={p.n} defaultOpen>
            <CollapsibleTrigger render={<Button size="sm" variant="ghost" className="justify-start" />}>
              <ChevronDown />
              {p.n}. {p.title}
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ItemGroup divided>
                {p.steps.map((st) => (
                  <Item key={st.id} size="sm" data-step={st.id} data-status={st.status}>
                    <ItemContent>
                      <ItemTitle>
                        {st.title}
                        {st.required ? null : <Badge variant="outline">Optional</Badge>}
                      </ItemTitle>
                      <ItemDescription>{st.detail}</ItemDescription>
                      {st.why ? <Muted>{st.why}</Muted> : null}
                      {st.check && st.status === 'open' ? <Muted>{st.check}</Muted> : null}
                    </ItemContent>
                    <ItemActions>
                      {st.setup_slug && st.status === 'open' ? <SetupLink slug={st.setup_slug} /> : null}
                      {st.href && st.status === 'open' && !st.setup_slug ? (
                        <Button size="sm" variant="ghost" render={<Link to={st.href} />}>
                          Open
                        </Button>
                      ) : null}
                      {st.kind === 'manual' ? (
                        <Checkbox
                          checked={st.status === 'marked'}
                          aria-label={`Mark ${st.title}`}
                          disabled={!canMark}
                          disabledReason={canMark ? undefined : reasonFor('admin', 'mark steps')}
                          onCheckedChange={async (on) => {
                            setError(null);
                            try {
                              await markStep(st.id, Boolean(on));
                              await qc.invalidateQueries({ queryKey: keys.setup });
                            } catch (err) {
                              setError(err instanceof Error ? err.message : String(err));
                            }
                          }}
                        />
                      ) : null}
                      <Badge tone={STATUS[st.status].tone}>{STATUS[st.status].label}</Badge>
                    </ItemActions>
                  </Item>
                ))}
              </ItemGroup>
            </CollapsibleContent>
          </Collapsible>
        ))}
        {error ? <ErrorLine live>{error}</ErrorLine> : null}
      </SettingsCard>
      <SettingsCard title="Onboarding" description="The first-run walk-through: workspace, profile, departments, keys and team.">
        <div>
          <Button size="sm" variant="outline" disabled={role !== 'owner'} disabledReason={role === 'owner' ? undefined : reasonFor('owner', 'run onboarding')} render={<Link to="/welcome" search={{ again: true }} />}>
            Run onboarding again
          </Button>
        </div>
      </SettingsCard>
    </>
  );
}
