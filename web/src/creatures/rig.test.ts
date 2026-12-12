// B-42 (spec/v3/workstreams/B-brain.md §6.4): K7 state to eyes and ring, the
// seeded blink schedule, the 160 ms morph, and K7's state_reason rule.
import { describe, expect, it } from 'vitest';
import { AGENT_STATES, blinkAmount, blinkAt, MOTION, RIG, stillPose, type AgentState } from './rig';
import { deriveCreatureState, fromAvatarState, normaliseState, stateWords } from './state';

const EXPECT: Record<AgentState, { k: number; open: number; fill: string; ink: string; blink: boolean }> = {
  idle: { k: 0.5, open: 0, fill: 'hollow', ink: 'ink24', blink: true },
  asleep: { k: -0.4, open: 0, fill: 'hollow', ink: 'ink24', blink: false },
  talking: { k: 0.5, open: 0, fill: 'hollow', ink: 'ink100', blink: false },
  working: { k: 0, open: 0, fill: 'arc', ink: 'ink100', blink: false },
  needs_you: { k: 0, open: 1, fill: 'notched', ink: 'signal', blink: false },
  error: { k: 0.8, open: 0, fill: 'solid', ink: 'alert', blink: false },
  done: { k: 0.8, open: 0, fill: 'solid', ink: 'ink100', blink: false },
  disabled: { k: 0, open: 0, fill: 'dashed', ink: 'ink24', blink: false },
};

describe('the rig (B-42)', () => {
  it('covers exactly K7 AgentState', () => {
    expect([...AGENT_STATES]).toEqual(['idle', 'asleep', 'talking', 'working', 'needs_you', 'error', 'done', 'disabled']);
    expect(Object.keys(RIG).sort()).toEqual([...AGENT_STATES].sort());
  });

  it.each(AGENT_STATES)('%s: the §6.4 eyes and ring', (s) => {
    const r = RIG[s];
    const e = EXPECT[s];
    expect(r.eyes.k).toBe(e.k);
    expect(r.eyes.open).toBe(e.open);
    expect(r.ring.fill).toBe(e.fill);
    expect(r.ring.ink).toBe(e.ink);
    expect(r.blink).toBe(e.blink);
    // Morphs take 160 ms; error's eyes snap in 120 ms, then hold (no shake, CR46).
    expect(r.morph).toBe(s === 'error' ? 120 : 160);
    expect(stillPose(s)).toEqual(r.eyes);
  });

  it('no state shares another state\'s eyes and ring pair', () => {
    const seen = new Map<string, AgentState>();
    for (const s of AGENT_STATES) {
      const r = RIG[s];
      const key = JSON.stringify([r.eyes, r.ring]);
      expect(seen.get(key), `${s} repeats ${seen.get(key)}`).toBeUndefined();
      seen.set(key, s);
    }
  });

  it('only needs_you has open eyes; idle never dozes or shows an arc', () => {
    for (const s of AGENT_STATES) expect(RIG[s].eyes.open > 0).toBe(s === 'needs_you');
    expect(RIG.idle.ring.fill).not.toBe('arc');
    expect(RIG.idle.eyes.k).toBeGreaterThan(0);
  });

  it('error is `> <`: a sharp chevron turned inward, still', () => {
    expect(RIG.error.eyes.sharp).toBe(1);
    expect(RIG.error.eyes.tilt).toBeCloseTo(Math.PI / 2, 6);
    expect(RIG.error.breathe).toBe(0);
  });

  it('blinks on a schedule fixed by the seed: 90 ms, every 3 to 7 s', () => {
    for (const seed of [1, 42, 0xdeadbe, 0xffffff]) {
      const a = Array.from({ length: 40 }, (_, n) => blinkAt(seed, n));
      expect(Array.from({ length: 40 }, (_, n) => blinkAt(seed, n))).toEqual(a);
      for (let i = 1; i < a.length; i++) {
        const gap = a[i] - a[i - 1];
        expect(gap).toBeGreaterThanOrEqual(3000);
        expect(gap).toBeLessThanOrEqual(7000);
      }
      const at = a[3];
      expect(blinkAmount(seed, at + MOTION.blinkMs / 2)).toBeCloseTo(1, 6);
      expect(blinkAmount(seed, at - 1)).toBe(0);
      expect(blinkAmount(seed, at + MOTION.blinkMs + 1)).toBe(0);
    }
    expect(blinkAt(1, 5)).not.toBe(blinkAt(2, 5));
  });
});

describe('K7 states and reasons (CR55, CR73)', () => {
  it('a reason goes only with disabled', () => {
    expect(normaliseState('disabled', 'paused')).toEqual({ state: 'disabled', reason: 'paused' });
    expect(normaliseState('idle', 'paused')).toEqual({ state: 'idle' });
    expect(normaliseState('disabled', 'nonsense')).toEqual({ state: 'disabled' });
    expect(stateWords({ state: 'disabled', reason: 'needs_setup' })).toBe('needs setup');
  });

  it('derives K7 from M05 status and the thread; paused is disabled, never asleep', () => {
    expect(deriveCreatureState({ status: 'paused' })).toEqual({ state: 'disabled', reason: 'paused' });
    expect(deriveCreatureState({ status: 'archived', streaming: true })).toEqual({ state: 'disabled', reason: 'archived' });
    expect(deriveCreatureState({ status: 'needs_setup' })).toEqual({ state: 'disabled', reason: 'needs_setup' });
    expect(deriveCreatureState({ status: 'idle', pendingApproval: true, toolRunning: true })).toEqual({ state: 'needs_you' });
    expect(deriveCreatureState({ status: 'idle', toolRunning: true, streaming: true })).toEqual({ state: 'working' });
    expect(deriveCreatureState({ status: 'idle', streaming: true })).toEqual({ state: 'talking' });
    expect(deriveCreatureState({ status: 'running' })).toEqual({ state: 'working' });
    expect(deriveCreatureState({ status: 'error' })).toEqual({ state: 'error' });
    expect(deriveCreatureState({})).toEqual({ state: 'idle' });
  });

  it('maps every 2.1 avatar state', () => {
    expect(fromAvatarState('waiting')).toEqual({ state: 'needs_you' });
    expect(fromAvatarState('asleep')).toEqual({ state: 'disabled', reason: 'paused' });
    expect(fromAvatarState('needs_setup')).toEqual({ state: 'disabled', reason: 'needs_setup' });
    expect(fromAvatarState('archived')).toEqual({ state: 'disabled', reason: 'archived' });
    for (const s of ['idle', 'talking', 'working', 'error'] as const) expect(fromAvatarState(s)).toEqual({ state: s });
  });
});
