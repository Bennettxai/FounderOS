/**
 * W05 agent avatars (spec/v2/workstreams/W05-agents.md). What other screens use:
 *
 * - `<AgentAvatar agent={{id, name, avatar}} size state|derive showStatus decorative />`:
 *   the agent's character in the kit avatar frame; never initials.
 * - `deriveState({status, streaming, toolRunning, pendingApproval})`: the §3.2 table.
 * - `resolveAvatar(agent)` / `defaultAvatar(id, builtinKey)`: the look to draw.
 * - `buildAvatarAtlas(agents, {px, frames})`: a sprite atlas for graph engines.
 */
export { AgentAvatar, type AgentAvatarProps, type AgentAvatarSize, type AvatarAgent } from './agent-avatar';
export { deriveState, AVATAR_STATES, STATE_LABEL, type AvatarState, type DeriveInput, type DerivedStatus } from './state';
export { resolveAvatar, defaultAvatar, type AvatarChoice } from './default';
export { CATALOG, CATALOG_VERSION, CHARACTERS, PALETTES, ACCESSORIES, fits, type CharacterKey, type AccessoryKey } from './catalog';
export { buildAvatarAtlas, planAtlas, MAX_ANIMATED_SPRITES, type Atlas, type AtlasEntry, type AtlasCell, type AtlasState } from './atlas';
export { AvatarPicker, type AvatarPick, type AvatarPickerProps } from './picker';
