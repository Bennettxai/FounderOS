import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Test helper: the kit's token values per mode, parsed from glass-base.css (dark is the default Grey ground). */
const css = readFileSync(resolve(__dirname, '../styles/glass-base.css'), 'utf8');

function block(selectorStart: string): string {
  const i = css.indexOf(selectorStart);
  if (i < 0) throw new Error(`no block ${selectorStart}`);
  const open = css.indexOf('{', i);
  const close = css.indexOf('\n}', open);
  return css.slice(open + 1, close);
}

function vars(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of text.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

export const TOKENS = {
  dark: vars(block(':root,\n:root[data-ground] {')),
  light: { ...vars(block(':root,\n:root[data-ground] {')), ...vars(block(":root[data-ground='white'] {")) },
};
