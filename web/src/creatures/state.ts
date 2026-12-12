/**
 * K7 agent states for creatures (spec/v3/CONTRACTS.md K7, B-brain.md §6.4,
 * SPEC CR55, CR73).
 *
 * `AgentState` is K7's eight states. `state_reason` goes only with
 * `disabled` (`needs_setup`, `paused`, `archived`), so a creature can say
 * Set up honestly. A paused agent is `disabled` with reason `paused`, never
 * `asleep` (CR73). The body never changes with state (CR46): the rig
 * (rig.ts) maps a state to eyes and a ring only.
 *
 * `deriveCreatureState` takes the same inputs 2.1's `deriveState` took
 * (M05's derived status and the thread's stream), so DOM surfaces that have
 * no K7 event yet still show a real state. `fromAvatarState` maps a 2.1
 * avatar state for the `<AgentAvatar>` shim (B-48).
 */
import { AGENT_STATES, type AgentState } from './rig';

export { AGENT_STATES, type AgentState };

export const STATE_REASONS = ['needs_setup', 'paused', 'archived'] as const;
export type StateReason = (typeof STATE_REASONS)[number];

/** A state as K7 carries it: `reason` only with `disabled`. */
export type CreatureState = { state: AgentState; reason?: StateReason | null };

export const isAgentState = (s: unknown): s is AgentState => typeof s === 'string' && (AGENT_STATES as readonly string[]).includes(s);
export const isStateReason = (s: unknown): s is StateReason => typeof s === 'string' && (STATE_REASONS as readonly string[]).includes(s);

/** K7's rule: a reason only on `disabled`; anything else drops it. */
export function normaliseState(state: AgentState, reason?: string | null): CreatureState {
  if (state === 'disabled' && isStateReason(reason)) return { state, reason };
  return { state };
}

/** The words for a state in accessible names ("Ledger, working"). */
export const STATE_WORDS: Record<AgentState, string> = {
  idle: 'idle',
  asleep: 'asleep',
  talking: 'talking',
  working: 'working',
  needs_you: 'needs you',
  error: 'last run failed',
  done: 'done',
  disabled: 'disabled',
};

/** The words for a disabled reason, shown in place of "disabled". */
export const REASON_WORDS: Record<StateReason, string> = {
  needs_setup: 'needs setup',
  paused: 'paused',
  archived: 'archived',
};

/** "working", or "needs setup" for a disabled agent with that reason. */
export function stateWords(s: CreatureState): string {
  return s.state === 'disabled' && s.reason ? REASON_WORDS[s.reason] : STATE_WORDS[s.state];
}

/** M05's derived status (AgentSummary.status). */
export type DerivedStatus = 'running' | 'idle' | 'paused' | 'archived' | 'needs_setup' | 'error';

export type DeriveInput = {
  status?: DerivedStatus | null;
  streaming?: boolean;
  toolRunning?: boolean;
  pendingApproval?: boolean;
};

/**
 * 2.1's §3.2 order, in K7 terms: archived, needs setup and paused win
 * (nothing runs), then the thread (a waiting approval, a running tool, the
 * reply streaming), then the status.
 */
export function deriveCreatureState(d: DeriveInput): CreatureState {
  if (d.status === 'archived') return { state: 'disabled', reason: 'archived' };
  if (d.status === 'needs_setup') return { state: 'disabled', reason: 'needs_setup' };
  if (d.status === 'paused') return { state: 'disabled', reason: 'paused' };
  if (d.pendingApproval) return { state: 'needs_you' };
  if (d.toolRunning) return { state: 'working' };
  if (d.streaming) return { state: 'talking' };
  if (d.status === 'running') return { state: 'working' };
  if (d.status === 'error') return { state: 'error' };
  return { state: 'idle' };
}

/** 2.1's avatar states (web/src/avatars/state.ts), for the shim. */
export type LegacyAvatarState = 'idle' | 'talking' | 'working' | 'waiting' | 'asleep' | 'error' | 'needs_setup' | 'archived';

/** A 2.1 avatar state in K7 terms. 2.1's `asleep` meant paused, so it is `disabled` with reason `paused` (CR73). */
export function fromAvatarState(s: LegacyAvatarState): CreatureState {
  switch (s) {
    case 'waiting':
      return { state: 'needs_you' };
    case 'asleep':
      return { state: 'disabled', reason: 'paused' };
    case 'needs_setup':
      return { state: 'disabled', reason: 'needs_setup' };
    case 'archived':
      return { state: 'disabled', reason: 'archived' };
    default:
      return { state: s };
  }
}
