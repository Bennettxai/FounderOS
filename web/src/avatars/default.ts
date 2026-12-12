import { CATALOG, CATALOG_VERSION, CHARACTERS, PALETTES, character, fits, palette, type AccessoryKey, type CharacterKey } from './catalog';

/**
 * What an agent looks like (W05 §3.1, §6): the stored choice, or a stable
 * default from its id. The same mapping runs in Go
 * (internal/founderos/agents/avatar_default.go), checked against the shared
 * vectors in vectors.json. An agent is never shown as initials.
 */
export type AvatarChoice = { character: CharacterKey; palette: string; accessory: AccessoryKey | null; chosen: boolean; catalog_version: number };

/** FNV-1a, 32 bit, over the UTF-8 bytes of the string. */
export function fnv1a32(s: string): number {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(s)) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** The default for an agent nobody has chosen for. Built-ins have fixed defaults. */
export function defaultAvatar(agentId: string, builtinKey?: string | null): AvatarChoice {
  const fixed = builtinKey ? CATALOG.builtins[builtinKey] : undefined;
  if (fixed) return { character: fixed.character, palette: fixed.palette, accessory: null, chosen: false, catalog_version: CATALOG_VERSION };
  const h = fnv1a32(agentId.toLowerCase());
  return {
    character: CHARACTERS[h % CHARACTERS.length]!.key,
    palette: PALETTES[Math.floor(h / CHARACTERS.length) % PALETTES.length]!.key,
    accessory: null,
    chosen: false,
    catalog_version: CATALOG_VERSION,
  };
}

type Incoming = { character?: string | null; palette?: string | null; accessory?: string | null; chosen?: boolean; catalog_version?: number } | null | undefined;

/**
 * The avatar to draw: the server's, when it names a character and palette
 * this build knows (a newer catalog falls back to the default rather than
 * drawing nothing); otherwise the default.
 */
export function resolveAvatar(agent: { id: string; avatar?: Incoming; builtin_key?: string | null }): AvatarChoice {
  const a = agent.avatar;
  if (a?.character && a.palette && character(a.character) && palette(a.palette)) {
    return {
      character: a.character as CharacterKey,
      palette: a.palette,
      accessory: a.accessory && fits(a.character, a.accessory) ? (a.accessory as AccessoryKey) : null,
      chosen: !!a.chosen,
      catalog_version: a.catalog_version ?? CATALOG_VERSION,
    };
  }
  return defaultAvatar(agent.id, agent.builtin_key);
}

/**
 * Per-agent motion offsets, so a roster doesn't blink in unison (§3.2): a
 * phase in [0, 1) and a blink period multiplier on --loop-breathe that puts
 * the blink every 3 to 6 s (2.4 s × 1.25 to 2.5).
 */
export function motionSeed(agentId: string): { phase: number; blink: number } {
  const h = fnv1a32(`blink:${agentId}`);
  return { phase: (h % 1000) / 1000, blink: 1.25 + ((h >>> 10) % 126) / 100 };
}
