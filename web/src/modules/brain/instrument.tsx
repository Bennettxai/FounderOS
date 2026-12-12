/**
 * The /brain page's Instrument stage (spec/v3/workstreams/B-brain.md §8,
 * B-64): the stage as the page's first region (W06-24's box, at least 560
 * px), with the ask pill and the OE chip in the band under it, and the 2.1
 * sections below unchanged. Levels deep-link as `?level=department&d=<id>`
 * and `?level=documents`. Behind FOS_INSTRUMENT (CR83): with it off the page
 * keeps 2.1's stage.
 */
import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Ask } from '@/components/ui/ask';
import { Blob } from '@/components/ui/blob';
import { ErrorLine } from '@/components/ui/error-line';
import { SetupLink } from '@/modules/connections/public';
import type { GraphPayload } from '@/graph/types';
import { prefsKey, prefsQuery, putPrefs, type InstrumentPrefs } from '@/instrument/api/prefs';
import { modelFromGraph, type FxSkill, type Model } from '@/instrument/model';
import { InstrumentStage, type OeStatus, type StageHandle } from '@/instrument/stage/stage';
import type { Level } from '@/instrument/stage/controller';
import { skillSlug } from '@/instrument/stage/card';
import { readInstrumentColours } from '@/instrument/tokens';
import { ReplayLayer } from '@/instrument/stage/replay';
import { brainKeys, OE_SLUG, type BrainState } from './api';
import { blobState } from './sections/health';
import { ageWords, BrainStateBadge } from './state';

/** The deep link's level and department, read once. */
function readDeepLink(): { level: Level; d: string | null } {
  const q = new URLSearchParams(location.search);
  const l = q.get('level');
  return { level: l === 'department' || l === 'documents' ? l : 'dial', d: q.get('d') };
}

export type InstrumentBrainProps = {
  payload: GraphPayload | undefined;
  core: GraphPayload | undefined;
  state: BrainState | undefined;
  graphError: string | null;
  onAsk: (q: string) => void;
  onRetry: () => void;
  /** Called once the entrance has settled (the page then loads the core and the sections). */
  onSettled: () => void;
};

export function InstrumentBrain({ payload, core, state, graphError, onAsk, onRetry, onSettled }: InstrumentBrainProps) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const stage = React.useRef<StageHandle>(null);
  const prefs = useQuery(prefsQuery);
  const [link] = React.useState(readDeepLink);
  const [replay, setReplay] = React.useState(false);
  const [replayModel, setReplayModel] = React.useState<Model | null>(null);
  const [ask, setAsk] = React.useState('');
  // The person's own choice this visit, else their saved prefs (B-73).
  const [calmPick, setCalm] = React.useState<boolean | null>(null);
  const [showAllPick, setShowAll] = React.useState<boolean | null>(null);
  const calm = calmPick ?? prefs.data?.calm ?? false;
  const showAll = showAllPick ?? prefs.data?.show_all_docs ?? false;

  const savePrefs = React.useCallback(
    (patch: Partial<Omit<InstrumentPrefs, 'instrument'>>) => {
      qc.setQueryData(prefsKey, (p: InstrumentPrefs | undefined) => ({ ...(p ?? { calm: false, show_all_docs: false, last_level: null, instrument: 'on' }), ...patch }));
      void putPrefs(patch);
    },
    [qc],
  );

  const model: Model | null = React.useMemo(() => {
    if (!payload) return null;
    const colours = readInstrumentColours();
    return modelFromGraph({ brain: payload, core: core ?? null }, colours);
  }, [payload, core]);

  // The entrance settles by 1,200 ms (§7.9): then the core's pages and the sections load.
  React.useEffect(() => {
    if (!model) return;
    const t = setTimeout(onSettled, 1200);
    return () => clearTimeout(t);
  }, [model, onSettled]);

  const oe: OeStatus | undefined = React.useMemo(
    () => (state ? { state: state.state, ageNote: state.state === 'snapshot' ? `SNAPSHOT · ${(ageWords(state.age_s) ?? 'EARLIER').toUpperCase()} OLD` : undefined } : undefined),
    [state],
  );

  const onLevel = React.useCallback(
    (level: Level, deptId: string | null) => {
      const url = new URL(location.href);
      if (level === 'dial') {
        url.searchParams.delete('level');
        url.searchParams.delete('d');
      } else {
        url.searchParams.set('level', level);
        if (deptId) url.searchParams.set('d', deptId);
        else url.searchParams.delete('d');
      }
      history.replaceState(history.state, '', url);
      savePrefs({ last_level: level });
    },
    [savePrefs],
  );

  const onStart = React.useCallback((skill: FxSkill) => void navigate({ to: '/chat', search: { skill: skillSlug(skill.id) } as never }), [navigate]);
  const live = state?.state === 'live';

  return (
    <section className="brain-stage in-page-stage" data-layout="brain.graph" data-testid="kg-stage" aria-label="Brain" data-state={model ? undefined : 'loading'}>
      <InstrumentStage
        ref={stage}
        model={replayModel ?? model}
        mode="page"
        initialLevel={link.level}
        initialDeptId={link.d}
        calm={calm}
        onCalm={(v) => {
          setCalm(v);
          savePrefs({ calm: v });
        }}
        showAll={showAll}
        onShowAll={(v) => {
          setShowAll(v);
          savePrefs({ show_all_docs: v });
        }}
        onLevel={onLevel}
        onStart={onStart}
        skillHref={(s) => `/skills/${encodeURIComponent(skillSlug(s.id))}`}
        events={!!model && !replay}
        onRefetch={() => {
          void qc.invalidateQueries({ queryKey: brainKeys.graph('brain') });
          void qc.invalidateQueries({ queryKey: brainKeys.graph('brain_core') });
        }}
        oe={oe}
        onReplay={model ? () => setReplay(true) : undefined}
        className="in-page-canvas"
      >
        {replay && model ? <ReplayLayer stage={stage} model={model} calm={calm} onModel={setReplayModel} onClose={() => setReplay(false)} /> : null}
      </InstrumentStage>
      <div className="brain-oe flex items-center gap-2" data-testid="brain-oe-chip" data-depends={OE_SLUG}>
        <Blob state={blobState(state)} label={`OptimalEngine: ${state?.state ?? 'checking'}`} size={16} />
        {state ? <BrainStateBadge state={state} /> : null}
      </div>
      {graphError || state?.state === 'none' || state?.state === 'down' ? (
        <div className="in-page-state" data-testid="brain-orb-state">
          {graphError ? (
            <ErrorLine live>{graphError}</ErrorLine>
          ) : state?.state === 'none' ? (
            <>
              <span>Not set up</span>
              <SetupLink slug={OE_SLUG} hint="The brain is OptimalEngine, read through FounderOS." />
            </>
          ) : (
            <>
              <span>Brain is down</span>
              <ErrorLine live>{state?.error || 'OptimalEngine did not answer.'}</ErrorLine>
            </>
          )}
          <button type="button" className="in-plate" style={{ position: 'static' }} onClick={onRetry}>
            Retry
          </button>
        </div>
      ) : null}
      <div className="brain-ask" data-testid="brain-ask-pill" data-typed="true" data-typing="false">
        <Ask
          label="Ask from the brain"
          placeholder="Ask what the brain knows"
          value={ask}
          onValueChange={setAsk}
          onSubmit={(v) => {
            onAsk(v);
            setAsk('');
          }}
          disabled={!live}
          disabledReason={!state ? 'Checking the brain' : state.state === 'none' ? 'The brain is not set up' : state.state === 'down' ? 'The brain is down' : 'Ask needs a live brain'}
          sendLabel="Ask"
        />
      </div>
    </section>
  );
}
