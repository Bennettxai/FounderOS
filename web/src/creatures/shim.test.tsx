// B-48 (spec/v3/workstreams/B-brain.md §6.9; SPEC CR83): <AgentAvatar> keeps
// its 2.1 API; with FOS_INSTRUMENT on it draws the agent's creature (never
// initials, never a 2.1 character), with it off the 2.1 character.
import { afterEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentAvatar } from '@/avatars';
import { Creature } from './creature';
import { INSTRUMENT_DEFAULT, instrumentOn, setInstrumentForTests } from './flag';

const agent = { id: '018f2a3b-4c5d-7e6f-8a9b-0c1d2e3f4a5b', name: 'Ledger' };

afterEach(() => setInstrumentForTests(null));

describe('the <AgentAvatar> shim (B-48)', () => {
  it('FOS_INSTRUMENT defaults off until the sheet is approved (CR83)', () => {
    expect(INSTRUMENT_DEFAULT).toBe(false);
    expect(instrumentOn()).toBe(false);
  });

  it('flag off: the 2.1 character, unchanged', () => {
    setInstrumentForTests(false);
    const html = renderToStaticMarkup(createElement(AgentAvatar, { agent, state: 'working' }));
    expect(html).toContain('class="fav');
    expect(html).not.toContain('data-creature');
  });

  it('flag on: a creature with the K7 state, the accessible name and data-agent-avatar', () => {
    setInstrumentForTests(true);
    const html = renderToStaticMarkup(createElement(AgentAvatar, { agent, state: 'waiting' }));
    expect(html).toContain('data-creature=""');
    expect(html).toContain('data-state="needs_you"');
    expect(html).toContain('aria-label="Ledger, needs you"');
    expect(html).toMatch(/data-agent-avatar="builtin"/);
    expect(html).toContain('data-creature-svg');
    expect(html).not.toContain('fav-svg');
    expect(html).not.toMatch(/>L</);
  });

  it('flag on: 2.1 paused is disabled with its reason, and derive works', () => {
    setInstrumentForTests(true);
    expect(renderToStaticMarkup(createElement(AgentAvatar, { agent, state: 'asleep' }))).toContain('data-state-reason="paused"');
    expect(renderToStaticMarkup(createElement(AgentAvatar, { agent, derive: { status: 'needs_setup' } }))).toContain('aria-label="Ledger, needs setup"');
  });

  it('uses the server creature when the agent carries one', () => {
    setInstrumentForTests(true);
    const html = renderToStaticMarkup(createElement(AgentAvatar, { agent: { ...agent, creature: { hue_family: 'dept-4', seed: 9, swatch: 2, source: 'chosen' } } }));
    expect(html).toContain('data-agent-avatar="dept-4"');
    expect(html).toContain('data-swatch="2"');
    expect(html).toContain('var(--in-dept-4)');
  });

  it('<Creature> sizes follow the kit frame: 24 to 64 px, and 128 for the picker', () => {
    for (const [size, cls] of [
      ['xs', 'size-6'],
      ['md', 'size-10'],
      ['xl', 'size-16'],
      ['preview', 'size-32'],
    ] as const) {
      expect(renderToStaticMarkup(createElement(Creature, { agent, size }))).toContain(cls);
    }
  });
});
