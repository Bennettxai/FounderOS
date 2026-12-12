// B-49 (spec/v3/workstreams/B-brain.md §6.9): <CreatureSvg> renders all 8 K7
// states, each with its own eyes and ring, the body from the family token,
// and nothing that moves.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { CreatureSvg } from './creature-svg';
import { AGENT_STATES, type AgentState } from './rig';

const render = (state: AgentState, family = 'dept-2' as const) => renderToStaticMarkup(createElement(CreatureSvg, { creature: { hue_family: family, seed: 5, swatch: null }, state, size: 64 }));

describe('<CreatureSvg> (B-49)', () => {
  it.each(AGENT_STATES)('renders %s', (s) => {
    const html = render(s);
    expect(html).toContain(`data-state="${s}"`);
    expect(html).toContain('<circle cx="0" cy="0" r="1"');
    expect(html).toContain('var(--in-dept-2)');
    expect(html).toMatch(/<rect [^>]*rx=/);
    expect(html).not.toMatch(/<animate|transition|@keyframes/);
  });

  it('gives the 8 states 8 different drawings', () => {
    const strip = (h: string) => h.replace(/crs\d+/g, 'id').replace(/data-state="[a-z_]+"/, '');
    expect(new Set(AGENT_STATES.map((s) => strip(render(s)))).size).toBe(8);
  });

  it('opens the eyes only for needs_you, and rings by state', () => {
    for (const s of AGENT_STATES) {
      const html = render(s);
      const dots = (html.match(/<circle cx="-?0\.\d+"/g) ?? []).length;
      expect(dots > 0).toBe(s === 'needs_you');
    }
    expect(render('error')).toContain('var(--in-alert)');
    expect(render('needs_you')).toContain('var(--in-signal)');
    expect(render('disabled')).toContain('stroke-dasharray:4 4');
    expect(render('working')).toMatch(/stroke:var\(--in-ink-100\);stroke-width:2/);
  });

  it('the body is the same in every state (only eyes and ring change)', () => {
    const body = (h: string) => /<radialGradient[\s\S]*?<\/radialGradient>/.exec(h)![0].replace(/crs\d+/, 'id');
    expect(new Set(AGENT_STATES.map((s) => body(render(s)))).size).toBe(1);
  });

  it('the Conductor is pearl', () => {
    expect(render('idle', 'conductor' as never)).toContain('oklch(from var(--in-ink-100) 0.930 0.015 h)');
  });
});
