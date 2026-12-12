/**
 * Avatar states (W05 §3.2) and their mapping from what M05 reports: the
 * agent's derived status and its thread's stream (streaming, a tool row
 * running, a tool row waiting on approval).
 */
export const AVATAR_STATES = ['idle', 'talking', 'working', 'waiting', 'asleep', 'error', 'needs_setup', 'archived'] as const;
export type AvatarState = (typeof AVATAR_STATES)[number];

/** M05's derived agent status (AgentSummary.status). */
export type DerivedStatus = 'running' | 'idle' | 'paused' | 'archived' | 'needs_setup' | 'error';

export type DeriveInput = {
  status?: DerivedStatus | null;
  /** The agent's thread is streaming its reply. */
  streaming?: boolean;
  /** A tool row of the agent's run is running. */
  toolRunning?: boolean;
  /** A tool row of the agent's run waits on approval. */
  pendingApproval?: boolean;
};

/**
 * The §3.2 table. Archived and Needs setup win (nothing runs); then what the
 * thread says, most specific first (a waiting approval, a running tool, the
 * reply streaming); then the derived status. A run with no tool and no
 * stream in view (a task or schedule) reads as working.
 */
export function deriveState(d: DeriveInput): AvatarState {
  if (d.status === 'archived') return 'archived';
  if (d.status === 'needs_setup') return 'needs_setup';
  if (d.pendingApproval) return 'waiting';
  if (d.toolRunning) return 'working';
  if (d.streaming) return 'talking';
  switch (d.status) {
    case 'running':
      return 'working';
    case 'paused':
      return 'asleep';
    case 'error':
      return 'error';
    default:
      return 'idle';
  }
}

/** The words for each state, in accessible names ("Ada, working") and the picker. */
export const STATE_LABEL: Record<AvatarState, string> = {
  idle: 'idle',
  talking: 'talking',
  working: 'working',
  waiting: 'waiting on approval',
  asleep: 'paused',
  error: 'last run failed',
  needs_setup: 'needs setup',
  archived: 'archived',
};

/** The still pose under reduced motion: each state has its own (§3.2), read by tests through data-pose. */
export const STILL_POSE: Record<AvatarState, string> = {
  idle: 'eyes-open',
  talking: 'mouth-open-speech',
  working: 'eyes-down-spark',
  waiting: 'hand-up',
  asleep: 'eyes-closed',
  error: 'worried-alert',
  needs_setup: 'dimmed-dotted',
  archived: 'desaturated',
};

/** The kit AvatarStatus dot for a state. */
export function statusDot(s: AvatarState): { tone: 'ok' | 'accent' | 'warn' | 'err' | 'idle'; live: boolean } {
  switch (s) {
    case 'talking':
    case 'working':
      return { tone: 'accent', live: true };
    case 'waiting':
    case 'needs_setup':
      return { tone: 'warn', live: false };
    case 'error':
      return { tone: 'err', live: false };
    case 'idle':
      return { tone: 'ok', live: false };
    default:
      return { tone: 'idle', live: false };
  }
}

/** States that keep animating past the idle loop cap (§3.2 Budget). */
export function alwaysAnimates(s: AvatarState): boolean {
  return s === 'talking' || s === 'working' || s === 'waiting';
}

/** States with an idle-class loop (breathe and blink), held beyond the cap. */
export function hasIdleLoop(s: AvatarState): boolean {
  return s === 'idle' || s === 'asleep';
}
