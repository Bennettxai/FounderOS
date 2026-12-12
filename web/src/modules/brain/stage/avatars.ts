import { buildAvatarAtlas, resolveAvatar, type AvatarAgent } from '@/avatars';
import type { AtlasState } from '@/avatars/atlas';
import type { SpriteSet } from '@/graph/scene/sprites';
import type { GraphNode } from '@/graph/types';

/**
 * The Brain's agent avatars (W05 §3.6, W05-16, W06 §5 seats): agents on the
 * graph are W05's characters drawn from the atlas, the seats hold the lead
 * agent's `<AgentAvatar>`, and the screen-reader table's agent rows name the
 * character. Avatars join by agent id from the agents query (W05 §6); an
 * agent the query doesn't hold yet draws its default, the same in Go and TS.
 */

/** An agent node's agent id: `agent:<uuid>` → `<uuid>`. */
export const agentIdOf = (nodeId: string) => nodeId.replace(/^agent:/, '');

export type KnownAgent = { id: string; name: string; avatar?: AvatarAgent['avatar']; status?: string };

/** The avatar agent for a graph agent node, joined to the agents query. */
export function avatarAgentOf(node: Pick<GraphNode, 'id' | 'label'>, known: ReadonlyMap<string, KnownAgent> | null): AvatarAgent {
  const id = agentIdOf(node.id);
  const k = known?.get(id);
  return { id, name: k?.name ?? node.label, avatar: k?.avatar ?? null };
}

/** The character an agent node draws (data-agent-avatar). */
export function characterOf(node: Pick<GraphNode, 'id' | 'label'>, known: ReadonlyMap<string, KnownAgent> | null): string {
  return resolveAvatar(avatarAgentOf(node, known)).character;
}

/** Sprite radius on the graph, CSS px at node scale 1 (the agent glyph is 4). */
export const AVATAR_SPRITE_R = 7;
/** Frames per second of an animated sprite (the DOM avatar's mouth cycles at about 8 Hz, idle slower). */
export const AVATAR_SPRITE_FPS = 4;

/**
 * Build the atlas for these agent nodes and the sprite set the engine draws:
 * idle and working with 4 frames, talking with 1 (the graph never talks),
 * one frame each under reduced motion.
 */
export async function buildStageSprites(agentNodes: Pick<GraphNode, 'id' | 'label' | 'status'>[], known: ReadonlyMap<string, KnownAgent> | null, reducedMotion: boolean): Promise<SpriteSet | null> {
  if (!agentNodes.length) return null;
  const agents = agentNodes.map((n) => avatarAgentOf(n, known));
  const atlas = await buildAvatarAtlas(agents, { px: 48, frames: { idle: 4, talking: 1, working: 4 }, reducedMotion });
  const frames = new Map<string, { u: number; v: number }[]>();
  for (const n of agentNodes) {
    const e = atlas.uv.get(agentIdOf(n.id));
    if (!e) continue;
    const state: AtlasState = n.status === 'running' ? 'working' : 'idle';
    frames.set(n.id, e.frames[state].map((c) => ({ u: c.u0, v: c.v0 })));
  }
  return {
    image: atlas.bitmap,
    width: atlas.width,
    height: atlas.height,
    du: atlas.px / atlas.width,
    dv: atlas.px / atlas.height,
    frames,
    r: AVATAR_SPRITE_R,
    fps: reducedMotion ? 0 : AVATAR_SPRITE_FPS,
    maxAnimated: 64,
  };
}
