import { describe, expect, it } from 'vitest';
import { AVATAR_STATES, STILL_POSE, deriveState, statusDot } from './state';

/** W05-03: the §3.2 table, from M05's derived status and the thread's stream. */
describe('avatar state', () => {
  it.each([
    [{ status: 'idle' }, 'idle'],
    [{ status: 'idle', streaming: true }, 'talking'],
    [{ status: 'running', streaming: true }, 'talking'],
    [{ status: 'running', toolRunning: true }, 'working'],
    [{ status: 'running', streaming: true, toolRunning: true }, 'working'],
    [{ status: 'running' }, 'working'],
    [{ status: 'running', pendingApproval: true }, 'waiting'],
    [{ status: 'idle', streaming: true, pendingApproval: true }, 'waiting'],
    [{ status: 'paused' }, 'asleep'],
    [{ status: 'error' }, 'error'],
    [{ status: 'error', streaming: true }, 'talking'],
    [{ status: 'needs_setup' }, 'needs_setup'],
    [{ status: 'needs_setup', streaming: true }, 'needs_setup'],
    [{ status: 'archived' }, 'archived'],
    [{ status: 'archived', toolRunning: true }, 'archived'],
    [{}, 'idle'],
  ] as const)('%o is %s', (input, want) => {
    expect(deriveState(input)).toBe(want);
  });

  it('gives every state its own still pose', () => {
    expect(new Set(AVATAR_STATES.map((s) => STILL_POSE[s])).size).toBe(AVATAR_STATES.length);
  });

  it('maps states to the kit status dot', () => {
    expect(statusDot('talking')).toEqual({ tone: 'accent', live: true });
    expect(statusDot('error').tone).toBe('err');
    expect(statusDot('waiting').tone).toBe('warn');
    expect(statusDot('idle').tone).toBe('ok');
    expect(statusDot('archived').tone).toBe('idle');
  });
});
