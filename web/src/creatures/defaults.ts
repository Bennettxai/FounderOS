/**
 * An agent's creature (B-52, §6.7, §12, §13): the stored row, or the
 * default rule. The same rule runs in Go
 * (internal/founderos/agents/creature.go); both check `vectors.json`.
 *
 *   seed      = fnv1a32(utf8(lowercase(agent_id)))
 *   swatch    = the stored choice (0..5), else null
 *   hue_family:
 *     builtin_key "conductor"           -> "conductor"
 *     any other builtin_key, or no dept -> "builtin"
 *     department colour_token "chart-N" -> "dept-N"  (N in 1..8)
 *     else                              -> "dept-" + (slot mod 8 + 1), slot = the department's
 *                                           index in the workspace ordered by (position, id)
 *   source    = "chosen" (a picked swatch), "migrated" (carried from a 2.1
 *               avatar, migration 330), else "default"
 *   migrated swatch = (the 2.1 palette's number, "cat-7" -> 7) mod 6
 */
import { isHueFamily, type HueFamily } from './palette';

/** FNV-1a, 32 bit, over the UTF-8 bytes (Go's hash/fnv New32a). */
export function fnv1a32(s: string): number {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(s)) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export type CreatureSource = 'default' | 'chosen' | 'migrated';

/** The creature as the creature route and the agent read shapes carry it. */
export type CreatureRef = { hue_family: HueFamily; seed: number; swatch: number | null; source?: CreatureSource };

/** The default seed for an agent id. */
export const creatureSeed = (agentId: string): number => fnv1a32(agentId.toLowerCase());

/** A department's family from its dial slot and colour token (Q-B-15). */
export function familyForDepartment(slot: number | null | undefined, colourToken?: string | null): HueFamily {
  const m = /^chart-([1-8])$/.exec((colourToken ?? '').trim());
  if (m) return `dept-${m[1]}` as HueFamily;
  if (slot === null || slot === undefined || !Number.isFinite(slot) || slot < 0) return 'builtin';
  return `dept-${(Math.floor(slot) % 8) + 1}` as HueFamily;
}

/** The family for an agent: the Conductor is pearl; other built-ins and agents with no department are `builtin`. */
export function familyForAgent(a: { builtin_key?: string | null; department_slot?: number | null; department_colour_token?: string | null }): HueFamily {
  if (a.builtin_key === 'conductor') return 'conductor';
  if (a.builtin_key) return 'builtin';
  return familyForDepartment(a.department_slot, a.department_colour_token);
}

/** The 2.1 palette ("cat-7") to a swatch, as migration 330 carries it over. */
export function swatchFromPalette(palette: string | null | undefined): number | null {
  const m = /[0-9]+/.exec(palette ?? '');
  return m ? Number(m[0]) % 6 : null;
}

/** What a surface knows about an agent; `creature` wins when the server sent it. */
export type CreatureAgentInput = {
  id: string;
  creature?: Partial<CreatureRef> | null;
  builtin_key?: string | null;
  department_slot?: number | null;
  department_colour_token?: string | null;
};

/** The creature to draw: the server's, checked, else the default rule. Never throws. */
export function resolveCreature(a: CreatureAgentInput): CreatureRef {
  const c = a.creature;
  const family = c && isHueFamily(c.hue_family) ? c.hue_family : familyForAgent(a);
  const seed = c && typeof c.seed === 'number' && Number.isInteger(c.seed) && c.seed >= 0 && c.seed <= 0xffffffff ? c.seed : creatureSeed(a.id);
  const sw = c?.swatch;
  const swatch = typeof sw === 'number' && Number.isInteger(sw) && sw >= 0 && sw <= 5 && family !== 'conductor' ? sw : null;
  const source: CreatureSource = c?.source === 'chosen' || c?.source === 'migrated' ? c.source : 'default';
  return { hue_family: family, seed, swatch, source };
}
