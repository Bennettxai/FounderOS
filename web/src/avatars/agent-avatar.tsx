import * as React from 'react';
import { Avatar, AvatarStatus } from '@/components/ui/avatar';
import { cn } from '@/lib/utils';
import { resolveAvatar, motionSeed, type AvatarChoice } from './default';
import { CharacterSvg } from './rig';
import { deriveState, STATE_LABEL, STILL_POSE, statusDot, type AvatarState, type DeriveInput } from './state';
import { stateChanged, track } from './budget';
import { Creature } from '@/creatures/creature';
import { instrumentOn } from '@/creatures/flag';
import { fromAvatarState, deriveCreatureState } from '@/creatures/state';
import { useServerCreature } from '@/creatures/use-creature';
import type { CreatureRef } from '@/creatures/defaults';
import './avatars.css';

/** The kit avatar sizes, plus the picker preview (§3.1). */
export type AgentAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'preview';
type KitSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl';

/** The picker preview is the kit's 2xl, 128 px (W05-13, L-W05-1 in kit v1.1.0). */
const KIT_SIZE: Record<AgentAvatarSize, KitSize> = { xs: 'xs', sm: 'sm', md: 'md', lg: 'lg', xl: 'xl', preview: '2xl' };

/** What an avatar needs to know about its agent: the id, the name, and the server's avatar when there is one. */
export type AvatarAgent = {
  id: string;
  name: string;
  avatar?: { character?: string | null; palette?: string | null; accessory?: string | null; chosen?: boolean; catalog_version?: number } | null;
  builtin_key?: string | null;
  /** 2.2 B: the creature, when the agent read shape carries it (A-38); else the default rule or the creature route. */
  creature?: Partial<CreatureRef> | null;
  department_slot?: number | null;
  department_colour_token?: string | null;
};

export type AgentAvatarProps = Omit<React.ComponentProps<'span'>, 'children' | 'role'> & {
  agent: AvatarAgent;
  size?: AgentAvatarSize;
  /** The state, or derive it from M05's status and the thread (§3.2). */
  state?: AvatarState;
  derive?: DeriveInput;
  /** The kit's AvatarStatus dot, from the same state. */
  showStatus?: boolean;
  /** The agent's name is printed beside it, so the avatar is aria-hidden (§3.2 Accessibility). */
  decorative?: boolean;
  /** Draw this choice instead of the agent's own (the picker's live preview). */
  choice?: Pick<AvatarChoice, 'character' | 'palette' | 'accessory'>;
};

/**
 * The shim (B-48, CR83): with FOS_INSTRUMENT on, every `<AgentAvatar>` is
 * the agent's creature (`<Creature>`), with the 2.1 API kept; with it off,
 * the 2.1 character below. 2.1 states map to K7 (`fromAvatarState`).
 */
export function AgentAvatar(props: AgentAvatarProps) {
  return instrumentOn() ? <CreatureAvatar {...props} /> : <CharacterAvatar {...props} />;
}

function CreatureAvatar({ agent, size = 'md', state, derive, decorative, choice: _choice, showStatus: _showStatus, ...rest }: AgentAvatarProps) {
  const server = useServerCreature(agent.id, !!agent.creature);
  const st = state ? fromAvatarState(state) : derive ? deriveCreatureState(derive) : { state: 'idle' as const };
  return <Creature agent={{ ...agent, creature: agent.creature ?? server }} size={size} state={st.state} reason={st.reason} decorative={decorative} {...rest} />;
}

/**
 * `<AgentAvatar>` (W05 §3.3): the kit Avatar frame with the agent's character
 * as its content and the kit AvatarStatus as its dot. Never initials.
 * data-agent-avatar names the character and data-agent-id the agent;
 * data-state and data-pose carry the state for CSS and tests.
 */
function CharacterAvatar({ agent, size = 'md', state, derive, showStatus, decorative, choice, className, style, ref, ...rest }: AgentAvatarProps) {
  const resolved = resolveAvatar(agent);
  const look = choice ?? resolved;
  const s: AvatarState = state ?? (derive ? deriveState(derive) : 'idle');
  const kitSize = KIT_SIZE[size];
  const seed = React.useMemo(() => motionSeed(agent.id), [agent.id]);
  const dot = statusDot(s);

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
  React.useEffect(() => {
    stateChanged();
  }, [s]);

  const label = `${agent.name || 'Agent'}, ${STATE_LABEL[s]}`;
  return (
    <Avatar
      ref={setRef}
      size={kitSize}
      className={cn('fav', className)}
      data-agent-avatar={look.character}
      data-agent-id={agent.id}
      data-palette={look.palette}
      data-accessory={look.accessory ?? undefined}
      data-state={s}
      data-pose={STILL_POSE[s]}
      data-chosen={resolved.chosen ? '' : undefined}
      data-avatar-size={size}
      style={{ ...style, ['--av-phase' as string]: seed.phase, ['--av-blink' as string]: seed.blink }}
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
      {...rest}
    >
      <CharacterSvg character={look.character} accessory={look.accessory} small={kitSize === 'xs'} />
      {showStatus ? <AvatarStatus tone={dot.tone} live={dot.live} aria-hidden /> : null}
    </Avatar>
  );
}
