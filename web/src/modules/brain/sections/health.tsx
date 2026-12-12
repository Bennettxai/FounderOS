import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Blob } from '@/components/ui/blob';
import { DotNumber } from '@/components/ui/dot-number';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Stat, type StatState } from '@/components/ui/stat';
import { Small } from '@/components/ui/typography';
import { setupHrefFor } from '@/modules/connections/public';
import { OE_SLUG, statsQuery, type BrainState } from '../api';
import { STAT_ROWS, countSource } from '../files-model';
import { agoWords } from '../ingest-log';
import { BrainStateBadge, ageWords } from '../state';

const KIND = { fake: 'Fake engine (FOS_FAKES)', dev: 'Local engine (dev stack)', bundled: 'Bundled with the app', external: 'External engine' } as const;

export const blobState = (s: BrainState | undefined) => (!s ? 'not_set_up' : s.state === 'live' ? (s.keyword_only ? 'warn' : 'live') : s.state === 'snapshot' ? 'warn' : s.state === 'down' ? 'error' : 'not_set_up');

/**
 * Engine health (W06-35): the state, which engine (kind and version),
 * keyword-only search, the probe's median latency and when it last ran,
 * and the counts. A failed read says "Not reported", never 0.
 */
export const HealthSection = React.memo(function HealthSection({ state }: { state: BrainState | undefined }) {
  const stats = useQuery({ ...statsQuery, enabled: !!state && state.state !== 'none', retry: false });
  const s: StatState = !state ? 'loading' : state.state === 'none' ? 'unconfigured' : stats.isError ? 'error' : stats.isPending ? 'loading' : 'ready';
  const setup = setupHrefFor(OE_SLUG);
  const engine = state?.engine ?? null;
  const probe = state?.probe ?? null;
  const signals = stats.data?.signals ?? null;
  const blob = blobState(state);
  return (
    <div className="grid min-h-[200px] gap-6 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]" data-testid="brain-health" data-depends={OE_SLUG}>
      <ItemGroup aria-label="Engine">
        <Item size="sm">
          <Blob state={blob} label={`OptimalEngine: ${state?.state ?? 'checking'}`} size={18} />
          <ItemContent>
            <ItemTitle>State</ItemTitle>
            <ItemDescription>
              <BrainStateBadge state={state} />
            </ItemDescription>
          </ItemContent>
        </Item>
        <Item size="sm" data-testid="brain-health-engine">
          <ItemContent>
            <ItemTitle>Engine</ItemTitle>
            <ItemDescription>{engine ? `${KIND[engine.kind]}${engine.version ? `, version ${engine.version}` : ', version not reported'}` : state?.state === 'none' ? 'Not set up' : 'Not reported'}</ItemDescription>
          </ItemContent>
        </Item>
        <Item size="sm" data-testid="brain-health-search">
          <ItemContent>
            <ItemTitle>Search</ItemTitle>
            <ItemDescription>{!state || state.state === 'none' ? 'Not set up' : state.keyword_only ? 'Keyword only: the embedder is down' : 'Keyword and meaning'}</ItemDescription>
          </ItemContent>
          {state?.keyword_only ? <Badge variant="outline">Keyword search</Badge> : null}
        </Item>
        <Item size="sm" data-testid="brain-health-probe">
          <ItemContent>
            <ItemTitle>Health checks</ItemTitle>
            <ItemDescription>
              {probe?.latency_ms_p50 != null ? `Median ${probe.latency_ms_p50} ms over the last 20` : 'Latency not reported'}
              {' · '}
              {probe?.last_at ? `last ${agoWords(probe.last_at)}` : 'no check yet'}
            </ItemDescription>
          </ItemContent>
        </Item>
        {state?.state === 'snapshot' ? (
          <Item size="sm">
            <ItemContent>
              <ItemTitle>Snapshot</ItemTitle>
              <ItemDescription>{ageWords(state.age_s) ?? 'Earlier'} old</ItemDescription>
            </ItemContent>
          </Item>
        ) : null}
        {state?.error ? <Small className="text-g-err">{state.error}</Small> : null}
      </ItemGroup>
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-1" data-testid="brain-health-signals">
          <DotNumber value={s === 'ready' ? signals : null} label="Signals" size={4} />
          <Small>{s === 'unconfigured' ? 'Signals: not set up' : s === 'error' ? 'Signals: could not load' : s === 'loading' ? 'Signals' : `Signals: ${countSource(signals)}`}</Small>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {STAT_ROWS.filter((r) => r.key !== 'signals').map((r) => {
            const v = stats.data ? stats.data[r.key] : null;
            return <Stat key={r.key} label={r.label} value={s === 'ready' ? (v ?? null) : null} source={s === 'ready' ? countSource(v) : 'from the brain'} state={s} setupHref={setup} data-testid={`brain-health-${r.key}`} />;
          })}
        </div>
      </div>
    </div>
  );
});
