import raw from './catalog.json' with { type: 'json' };

/**
 * The avatar catalog (spec/v2/workstreams/W05-agents.md §3.1, §5). catalog.json
 * is the one source: scripts/fos/avatars/sync-catalog.mjs writes the Go copy,
 * and TestAvatarCatalogInSync fails on drift. Adding a character needs no
 * migration: the server validates against this list, not the database.
 */
export type CharacterKey = 'pip' | 'juno' | 'bolt' | 'fern' | 'moss' | 'nova' | 'kit' | 'drift' | 'orbit' | 'quill' | 'ember' | 'tock';
export type AccessoryKey = 'headset' | 'glasses' | 'cap' | 'scarf' | 'badge';

export type CatalogCharacter = { key: CharacterKey; name: string; silhouette: string; accessories: AccessoryKey[] };
export type CatalogPalette = { key: string; name: string; token: string };
export type Catalog = {
  version: number;
  palettes: CatalogPalette[];
  accessories: { key: AccessoryKey; name: string }[];
  characters: CatalogCharacter[];
  builtins: Record<string, { character: CharacterKey; palette: string }>;
};

export const CATALOG = raw as Catalog;
export const CATALOG_VERSION = CATALOG.version;
export const CHARACTERS = CATALOG.characters;
export const PALETTES = CATALOG.palettes;
export const ACCESSORIES = CATALOG.accessories;

const byKey = new Map(CHARACTERS.map((c) => [c.key as string, c]));
const paletteByKey = new Map(PALETTES.map((p) => [p.key, p]));

export function character(key: string): CatalogCharacter | undefined {
  return byKey.get(key);
}

export function palette(key: string): CatalogPalette | undefined {
  return paletteByKey.get(key);
}

/** The accessory fits the character (the server's accessory_not_for_character rule). */
export function fits(characterKey: string, accessory: string | null | undefined): boolean {
  if (!accessory) return true;
  return !!character(characterKey)?.accessories.includes(accessory as AccessoryKey);
}
