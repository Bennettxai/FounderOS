import * as React from 'react';
import { RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CountUp } from '@/components/ui/count-up';
import { ErrorLine } from '@/components/ui/error-line';
import { Orb } from '@/components/ui/orb';
import { SetupLink } from '@/modules/connections/public';
import { OE_SLUG, type BrainState } from '../api';
import { ageWords } from '../state';

/**
 * The core orb's face (W06-26): the kit's `Orb` (L-W06-1, kit v1.1.0), a round thick-glass face with real
 * frost, because it floats over the WebGL constellation (CR14 names it one of /brain's frosted layers). Its
 * size is the overlay's `--orb-d` (set once per scene; the orb element itself scales by transform); the open
 * core thins the frost from 3 px to 1 px, and the kit transitions both. The nucleus is the engine's, drawn
 * underneath, so the kit's nucleus slot stays empty; the caption is FounderOS's own, inside the orb.
 * While the brain is live the face breathes three times and rests (the kit's finite breath).
 */
export function OrbFace({ open, breathe }: { open: boolean; breathe: boolean }) {
  return (
    <Orb
      className="brain-orb-face"
      size="var(--orb-d, 140px)"
      breathe={breathe}
      faceProps={{ className: open ? '[--gl-frost:1px]' : '[--gl-frost:3px]' }}
      data-orb-face=""
      data-breathe={breathe ? '' : undefined}
      aria-hidden
    />
  );
}

/** The count line's figure: tweened by CountUp on first arrival and on every ingest tick. */
function Files({ n }: { n: number }) {
  // First arrival counts up from 0: mount at 0, then the real figure (CountUp keeps a figure that was on screen at mount).
  const [shown, setShown] = React.useState(0);
  React.useEffect(() => {
    const id = requestAnimationFrame(() => setShown(n));
    return () => cancelAnimationFrame(id);
  }, [n]);
  return <CountUp value={shown.toLocaleString('en-US')} duration={900} data-testid="brain-orb-files" data-value={n} />;
}

export type OrbProps = {
  workspace: string;
  state: BrainState | undefined;
  /** Files in the brain (meta.core.pages_total), null when not reported; plus the pulses' ticks since. */
  files: number | null;
  /** The graph call itself failed. */
  graphError: string | null;
  mode: 'rest' | 'focus' | 'core';
  onRetry: () => void;
  orbRef: React.Ref<HTMLDivElement>;
};

/**
 * The core orb (W06-26): the orb's place over the engine's constellation, and
 * under it the caption: the workspace name and the count line, or the OE
 * state in M07 §3.5's words (down: the real error and Retry; none: Not set up
 * and Set up). The overlay places it and sizes it; React never does.
 */
export function CoreOrb({ workspace, state, files, graphError, mode, onRetry, orbRef }: OrbProps) {
  const s = state?.state;
  return (
    <div ref={orbRef} className="brain-orb" data-kg-part="orb" data-testid="brain-orb" data-state={s ?? 'loading'} data-mode={mode}>
      <OrbFace open={mode === 'core'} breathe={s === 'live'} />
      <div className="brain-orb-caption" data-testid="brain-orb-caption" data-depends={OE_SLUG}>
        <div className="brain-orb-name">{workspace}</div>
        {graphError ? (
          <ErrorLine
            live
            action={
              <Button size="sm" variant="ghost" onClick={onRetry}>
                <RotateCw /> Retry
              </Button>
            }
          >
            {graphError}
          </ErrorLine>
        ) : !state ? null : s === 'none' ? (
          <div className="mt-1 flex flex-col items-center gap-1.5" data-testid="brain-orb-state">
            <span className="brain-orb-count">Not set up</span>
            <SetupLink slug={OE_SLUG} hint="The brain is OptimalEngine, read through FounderOS." />
          </div>
        ) : s === 'down' ? (
          <div className="mt-1 flex flex-col items-center gap-1" data-testid="brain-orb-state">
            <span className="brain-orb-count">Brain is down</span>
            <ErrorLine
              live
              action={
                <Button size="sm" variant="ghost" onClick={onRetry}>
                  <RotateCw /> Retry
                </Button>
              }
            >
              {state.error || 'OptimalEngine did not answer.'}
            </ErrorLine>
          </div>
        ) : (
          <div className="brain-orb-count" data-testid="brain-orb-state">
            {files === null ? <span>Files not reported</span> : <Files n={files} />}
            {files === null ? null : files === 1 ? ' file' : ' files'}
            {' · '}
            {s === 'snapshot' ? `snapshot, ${ageWords(state.age_s) ?? 'earlier'} old` : state.keyword_only ? 'keyword search' : 'live'}
          </div>
        )}
      </div>
    </div>
  );
}
