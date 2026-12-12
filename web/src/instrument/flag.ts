/**
 * Whether the Instrument Brain draws (SPEC CR83): P3 builds on main behind
 * `FOS_INSTRUMENT`, off until Brody approves the look-dev sheet (B-06, D58).
 * With it off, the 2.1 Brain and avatars stay.
 *
 * Sources, first match wins:
 * 1. Test builds only (VITE_FOS_TEST_HOOKS=1): `?instrument=on|off`, so the
 *    specs can run both stages against the same build.
 * 2. The build: `VITE_FOS_INSTRUMENT=on|off` (a preview build without Go).
 * 3. The server: `FOS_INSTRUMENT`, answered on the prefs route (api/prefs.ts).
 */
import { HOOKS } from '../graph/scene/hooks';

export type FlagSource = 'test' | 'build' | 'server';

/** The flag before the server answers: true or false when settled locally, null to ask the server. */
export function instrumentFlagLocal(): boolean | null {
  if (HOOKS) {
    const q = new URLSearchParams(location.search).get('instrument');
    if (q === 'on') return true;
    if (q === 'off') return false;
  }
  const b = import.meta.env.VITE_FOS_INSTRUMENT as string | undefined;
  if (b === 'on') return true;
  if (b === 'off') return false;
  return null;
}
