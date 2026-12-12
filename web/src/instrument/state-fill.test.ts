// B-22 (spec/v3/workstreams/B-brain.md §4.3): state fills from real data, one case per cell.
import { describe, expect, it } from 'vitest';
import { agentStateOf, docStateOf, skillStateOf, sourceStateOf } from './model';
import { docShapeState } from './scene/field';
import { skillShapeState } from './scene/dial';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const H = 3_600_000;
const n = (status: string, data: Record<string, unknown> = {}) => ({ status, data });

describe('skill fills', () => {
  it('hollow: idle, no run in flight', () => expect(skillShapeState(skillStateOf(n('idle'), NOW))).toBe('hollow'));
  it('sweeping arc: a run in flight', () => expect(skillShapeState(skillStateOf(n('running'), NOW))).toBe('running'));
  it('solid: the last run finished ok within 24 h', () => expect(skillShapeState(skillStateOf(n('idle', { last_run_at: new Date(NOW - 3 * H).toISOString() }), NOW))).toBe('solid'));
  it('hollow again once that run is older than 24 h', () => expect(skillShapeState(skillStateOf(n('idle', { last_run_at: new Date(NOW - 30 * H).toISOString() }), NOW))).toBe('hollow'));
  it('not solid when the last run failed', () => expect(skillShapeState(skillStateOf(n('idle', { last_run_at: new Date(NOW - H).toISOString(), last_run_ok: false }), NOW))).toBe('hollow'));
  it('notched: a run waiting on approval', () => expect(skillShapeState(skillStateOf(n('needs_you'), NOW))).toBe('notched'));
  it('dashed: a draft', () => expect(skillShapeState(skillStateOf(n('idle', { draft: true }), NOW))).toBe('dashed'));
  it('dashed: disabled', () => expect(skillShapeState(skillStateOf(n('disabled'), NOW))).toBe('dashed'));
});

describe('document fills', () => {
  it('hollow: indexed', () => expect(docShapeState(docStateOf(n('live'), 30))).toBe('hollow'));
  it('sweeping arc: being ingested', () => expect(docShapeState(docStateOf(n('live', { state: 'ingesting' }), 0))).toBe('running'));
  it('solid: written in the last 7 days', () => expect(docShapeState(docStateOf(n('live'), 6.9))).toBe('solid'));
  it('notched: ingest failed with a real error', () => expect(docShapeState(docStateOf(n('failed'), 1))).toBe('notched'));
  it('dashed: excluded from the index', () => expect(docShapeState(docStateOf(n('live', { state: 'excluded' }), 1))).toBe('dashed'));
});

describe('source fills', () => {
  it('hollow: connected, not syncing', () => expect(sourceStateOf(n('connected'), NOW)).toBe('connected'));
  it('sweeping arc: syncing', () => expect(sourceStateOf(n('syncing'), NOW)).toBe('syncing'));
  it('solid: synced within 24 h', () => expect(sourceStateOf(n('connected', { synced_at: new Date(NOW - H).toISOString() }), NOW)).toBe('synced'));
  it('notched: needs reauth', () => expect(sourceStateOf(n('needs_reauth'), NOW)).toBe('needs_reauth'));
  it('dashed: not configured', () => expect(sourceStateOf(n('not_configured'), NOW)).toBe('not_configured'));
});

describe('K7 states from 2.1 statuses (CR55)', () => {
  it('needs_setup, paused and archived are disabled with their reason', () => {
    expect(agentStateOf('needs_setup')).toEqual({ state: 'disabled', reason: 'needs_setup' });
    expect(agentStateOf('paused')).toEqual({ state: 'disabled', reason: 'paused' });
    expect(agentStateOf('archived')).toEqual({ state: 'disabled', reason: 'archived' });
  });
  it('the live states map one to one, anything else is idle', () => {
    expect(agentStateOf('running').state).toBe('working');
    expect(agentStateOf('waiting_approval').state).toBe('needs_you');
    expect(agentStateOf('failed').state).toBe('error');
    expect(agentStateOf('something new').state).toBe('idle');
  });
});
