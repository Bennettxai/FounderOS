/**
 * Creatures (spec/v3/workstreams/B-brain.md §6; SPEC CR44: B's end to end).
 * What other workstreams use:
 *
 * - The page layer (A drives it from K7; B draws):
 *   `getCreatureLayer()` -> `mount`, `upsertAgent`, `setState`, `setGaze`,
 *   `fly`, `perch`, `release`, `setCalm`, `configure`, `stats`.
 *   `useCreatureMount` / `<CreatureHost>` mount one into a React host.
 *   Test builds: `window.__creatureLayer.stats() -> {flights, perches, ...}`.
 * - States: K7 `AgentState`, `StateReason`, `deriveCreatureState`, `stateWords`.
 * - Looks: `resolveCreature(agent)` (the server's creature, else the default
 *   rule shared with Go), families, swatches, `creatureColours`.
 * - Gaze rules: `resolveGaze`, `pointerFollowers`, `gazeToward`.
 * - `instrumentOn()`: the FOS_INSTRUMENT flag (CR83).
 */
export {
  getCreatureLayer,
  flightMs,
  flightPoint,
  perchPoint,
  PERCH_PX,
  PERCH_GAP_PX,
  FLIGHT_MAX,
  FLIGHT_STAGGER_MS,
  type CreatureLayer,
  type CreatureAgent,
  type LayerRect,
  type GazeTarget,
  type MountOptions,
  type MountHandle,
  type FlyOptions,
  type FlightResult,
  type PerchOptions,
  type LayerStats,
  type LayerConfig,
} from './layer';
export { useCreatureMount, CreatureHost, type CreatureHostProps } from './host';
export {
  AGENT_STATES,
  STATE_REASONS,
  isAgentState,
  isStateReason,
  normaliseState,
  stateWords,
  deriveCreatureState,
  fromAvatarState,
  type AgentState,
  type StateReason,
  type CreatureState,
  type DeriveInput,
  type DerivedStatus,
} from './state';
export { resolveCreature, creatureSeed, familyForAgent, familyForDepartment, swatchFromPalette, fnv1a32, type CreatureRef, type CreatureSource, type CreatureAgentInput } from './defaults';
export { HUE_FAMILIES, SWATCHES, SWATCH_COUNT, VARIANTS, familyToken, creatureColours, bodyCss, lookKey, isHueFamily, type HueFamily } from './palette';
export { resolveGaze, pointerFollowers, gazeToward, gazeAlongBearing, easeGaze, clampGaze, type Gaze, type GazeContext } from './gaze';
export { instrumentOn } from './flag';
