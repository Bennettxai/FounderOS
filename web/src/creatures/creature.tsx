import * as React from 'react';
import { Avatar } from '@/components/ui/avatar';
import { cn } from '@/lib/utils';
import { atlasStore } from './atlas-store';
import type { AtlasPx } from './bake';
import { track, stateChanged } from './budget';
import { CreatureSvg } from './creature-svg';
import { resolveCreature, type CreatureAgentInput } from './defaults';
import { lookKey } from './palette';
import { hash01, type AgentState } from './rig';
import { deriveCreatureState, normaliseState, stateWords, type DeriveInput, type StateReason } from './state';
import './creatures.css';

/** The kit avatar frame's sizes (24, 32, 40, 48, 64), plus the 128 px picker preview. */
export type CreatureSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'preview';
type KitSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl';
const KIT: Record<CreatureSize, KitSize> = { xs: 'xs', sm: 'sm', md: 'md', lg: 'lg', xl: 'xl', preview: '2xl' };
export const CREATURE_PX: Record<CreatureSize, number> = { xs: 24, sm: 32, md: 40, lg: 48, xl: 64, preview: 128 };

export type CreatureProps = Omit<React.ComponentProps<'span'>, 'children' | 'role'> & {
  agent: CreatureAgentInput & { name: string };
  size?: CreatureSize;
  /** K7 state (and its reason, only with `disabled`), or derive it from M05's status and the thread. */
  state?: AgentState;
  reason?: StateReason | null;
  derive?: DeriveInput;
  /** The name is printed beside it, so the creature is aria-hidden. */
  decorative?: boolean;
  /** Draw this swatch instead of the agent's own (the picker's live preview); null is the default variant. */
  swatch?: number | null;
};

/**
 * `<Creature>` (B-48, §6.9): an agent's creature for DOM surfaces, in the
 * kit avatar frame. It draws the baked atlas frame for its look and state
 * and steps the state's frames with CSS (at most 40 at once on a page; the
 * rest, reduced motion and off-screen ones hold the still pose). Until the
 * atlas is baked, or with no GPU, it draws `<CreatureSvg>`. Never initials,
 * never a 2.1 character. `data-agent-avatar` marks it for the flicker
 * harness's avatar exclusion (2.1 CR12).
 */
export function Creature({ agent, size = 'md', state, reason, derive, decorative, swatch, className, style, ref, ...rest }: CreatureProps) {
  const base = resolveCreature(agent);
  const look = swatch !== undefined ? { ...base, swatch: base.hue_family === 'conductor' ? null : swatch } : base;
  const st = state ? normaliseState(state, reason) : derive ? deriveCreatureState(derive) : { state: 'idle' as AgentState };
  const px = CREATURE_PX[size];
  const atlasPx: AtlasPx = px > 64 ? 128 : 64;
  React.useEffect(() => atlasStore.require({ family: look.hue_family, seed: look.seed, swatch: look.swatch }, atlasPx), [look.hue_family, look.seed, look.swatch, atlasPx]);
  React.useSyncExternalStore(atlasStore.subscribe, atlasStore.snapshot, atlasStore.snapshot);
  const atlas = atlasStore.get(atlasPx);
  const key = lookKey(look.hue_family, look.seed, look.swatch);
  const cell = atlas?.url ? atlas.plan.cells[key]?.[st.state] : undefined;

  const local = React.useRef<HTMLSpanElement | null>(null);
  const setRef = React.useCallback(
    (el: HTMLSpanElement | null) => {
      local.current = el;
      if (typeof ref === 'function') ref(el);
      else if (ref) (ref as React.RefObject<HTMLSpanElement | null>).current = el;
    },
    [ref],
  );
  React.useEffect(() => {
    const el = local.current;
    return el ? track(el) : undefined;
  }, []);
  React.useEffect(() => stateChanged(), [st.state]);

  const label = `${agent.name || 'Agent'}, ${stateWords(st)}`;
  let body: React.ReactNode;
  if (cell && atlas?.url) {
    const s = px / atlas.plan.px;
    body = (
      <span
        className="crt-sprite"
        data-crt-sprite=""
        style={{
          backgroundImage: `url(${atlas.url})`,
          backgroundSize: `${atlas.plan.width * s}px ${atlas.plan.height * s}px`,
          backgroundPositionY: `${-cell.y * s}px`,
          ['--crt-x0' as string]: `${-cell.x * s}px`,
          ['--crt-cell' as string]: `${px}px`,
          ['--crt-delay' as string]: `${-Math.round(hash01(look.seed >>> 0, 3) * 4000)}ms`,
        }}
      />
    );
  } else body = <CreatureSvg creature={look} state={st.state} size={px} />;

  return (
    <Avatar
      ref={setRef}
      size={KIT[size]}
      className={cn('crt bg-transparent shadow-none', className)}
      data-agent-avatar={look.hue_family}
      data-creature=""
      data-agent-id={agent.id}
      data-state={st.state}
      data-state-reason={st.reason ?? undefined}
      data-swatch={look.swatch ?? undefined}
      data-creature-source={look.source}
      data-avatar-size={size}
      style={style}
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
      {...rest}
    >
      {body}
    </Avatar>
  );
}
