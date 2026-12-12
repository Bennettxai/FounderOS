import * as React from 'react';
import type { CreatureRef } from './defaults';
import type { AgentState } from './rig';
import { creatureSvgMarkup } from './svg-markup';
import '../instrument/tokens.css';

export type CreatureSvgProps = Omit<React.ComponentProps<'span'>, 'children' | 'dangerouslySetInnerHTML'> & {
  creature: Pick<CreatureRef, 'hue_family' | 'seed' | 'swatch'>;
  state: AgentState;
  /** Width and height in CSS px. */
  size: number;
};

/**
 * `<CreatureSvg>` (B-49): the creature as static SVG, the no-GPU and test
 * fallback. Each K7 state keeps its own eyes and ring (the shader's rig
 * table), the body is the family token in OKLCH, and nothing moves: this is
 * every state's still pose. Decorative; the caller names the agent.
 */
export function CreatureSvg({ creature, state, size, style, ...rest }: CreatureSvgProps) {
  const html = React.useMemo(() => creatureSvgMarkup({ ref: creature, state, size }), [creature.hue_family, creature.seed, creature.swatch, state, size]); // eslint-disable-line react-hooks/exhaustive-deps
  return <span aria-hidden="true" data-creature-fallback="" style={{ display: 'inline-flex', lineHeight: 0, ...style }} dangerouslySetInnerHTML={{ __html: html }} {...rest} />;
}
